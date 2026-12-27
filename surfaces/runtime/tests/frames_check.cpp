// Feeds shared frames to the runtime's own checks and prints, one JSON line a frame, whether the
// runtime took it: {"name": ..., "accepted": true|false}.
//
// Input (a file named on the command line): [{"name", "message", "frame" | "raw", "features"}].
// A gateway-to-tablet frame goes to SurfaceTransport::message() on a synchronized transport with
// the context's features enabled and the session state that frame needs (an outstanding request
// for a result, a call for a call's frames, a clip being fetched for its parts, a search, an open
// or a picture asked for by tv-titles-v1). The runtime took
// it when it did not end the session (retry() starts the reconnect timer). An interface goes to
// SurfaceModel::validate(). A raw line is parsed as receive() parses one.
//
// Built by runtime/CMakeLists.txt from the same surface-core library as the tablet binary, and
// run by tools/codegen/tests/test_runtime_equivalence.py. SurfaceTransport names
// `SurfaceBindingTests` as a friend for its tests (binding_test.cpp); this separate program
// defines its own class of that name to reach the same private state.
#include <QCoreApplication>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QUuid>
#include <cstdio>
#include "model.h"
#include "transport.h"
#include "comms.h"

class SurfaceBindingTests {
public:
    // The ids the tablet waits on are its own QUuid strings. A frame whose id has another shape
    // can match nothing it sent, so the outstanding request is seeded under another id then.
    static QString tabletId(const QJsonObject &m, const char *key) {
        const auto id = m.value(key).toString();
        const auto uuid = QUuid::fromString(id);
        return !uuid.isNull() && uuid.toString(QUuid::WithoutBraces) == id ? id : QString("00000000-0000-4000-8000-000000000000");
    }
    static void seed(SurfaceTransport &t, const QString &message, const QJsonObject &m) {
        const auto text = [&](const char *key) { return m.value(key).isString() ? m.value(key).toString() : QString(); };
        if (message == "ack" && m.value("execution") == QJsonValue("pending")) {
            const auto id = tabletId(m, "event_id");
            t.pending[id] = 0; t.lightRequests[id] = true; t.activeLightControl = "left";
        } else if (message.startsWith("action_result")) {
            const auto id = tabletId(m, "event_id");
            t.pending[id] = 0; t.executing.insert(id); t.activeLightControl = "left";
            t.lightRequests[id] = m.value("observed").isBool() ? m.value("observed").toBool() : true;
        } else if (message == "light_set_result") {
            const auto id = tabletId(m, "event_id");
            t.pending[id] = 0; t.executing.insert(id);
            t.groupEvent = id; t.groupKind = "level"; t.groupKey = "level:room"; t.groupTarget = "room"; t.groupValue = 40;
        } else if (message == "room_light_result") {
            const auto id = tabletId(m, "event_id");
            t.pending[id] = 0; t.executing.insert(id);
            t.roomEvent = id; t.roomTarget = "room"; t.roomKind = "power"; t.roomValue = true;
        } else if (message == "tv_result") {
            const auto id = tabletId(m, "action_id");
            const auto outcome = text("outcome");
            if (outcome == "confirmed" || outcome == "unconfirmed") t.tvFollowUp.insert(id, {"room_tv", "power_on", 0});
            else t.tvPending.insert(id, {"room_tv", "power_on", 0});
        } else if (message == "recipe" || message == "recipe_none") {
            t.message({{"v", 1}, {"type", "recipes"}, {"recipes", QJsonArray{}}});       // a list comes first
        } else if (message == "tv_text_result") {
            t.tvTextAction = tabletId(m, "action_id"); t.tvTextKind = "send"; t.tvTextAt = t.uptime.elapsed();
        } else if (message == "tv_title_results") {
            t.titleSearch = tabletId(m, "search_id"); t.titleSearchAt = t.uptime.elapsed();
        } else if (message == "tv_title_result") {
            t.titleAction = tabletId(m, "action_id"); t.titleActionAt = t.uptime.elapsed();
        } else if (message == "tv_title_thumb") {
            t.titleThumbAsked = text("thumb"); t.titleThumbAt = t.uptime.elapsed();
        } else if (message == "doorbell_event" || message == "doorbell_call_ready") {
            t.doorbellKnown = true;
        } else if (message.startsWith("doorbell_call")) {
            t.doorbellKnown = true; t.callKnown = true;
            t.callId = tabletId(m, "call");
            t.callState = message == "doorbell_call" ? "connecting" : "live";
        } else if (message == "doorbell_clip") {
            t.doorbellKnown = true;
            t.clipId = text("id");
            t.clipNext = m.value("part").isDouble() ? m.value("part").toInt() : 0;
            t.clipParts = -1; t.clipSince = t.uptime.elapsed();
        }
    }
    static bool accepts(const QJsonObject &entry, const QString &directory) {
        const auto message = entry.value("message").toString();
        QJsonObject frame;
        if (entry.contains("raw")) {
            // As receive() reads a line.
            QJsonParseError parse;
            const auto doc = QJsonDocument::fromJson(entry.value("raw").toString().toUtf8(), &parse);
            if (parse.error != QJsonParseError::NoError || !doc.isObject()) return false;
            frame = doc.object();
        } else {
            if (!entry.value("frame").isObject()) return false;      // receive() takes objects only
            frame = entry.value("frame").toObject();
        }
        if (message == "interface") {
            QJsonObject out; QString error;
            return SurfaceModel::validate(QJsonDocument(frame).toJson(QJsonDocument::Compact), out, error);
        }
        SurfaceModel model;
        SurfaceTransport t(&model);
        t.sendProbe = [](const QJsonObject &) { return true; };
        t.setClipDirectory(directory);
        for (const auto &feature : entry.value("features").toArray()) {
            const auto name = feature.toString();
            if (name == "groups") t.setLightGroupsEnabled(true);
            else if (name == "tv") t.setTvEnabled(true);
            else if (name == "room") t.setRoomLightsEnabled(true);
            else if (name == "doorbell") t.setDoorbellEnabled(true);
            else if (name == "call") t.setDoorbellCallEnabled(true);
            else if (name == "tv-text") t.setTvTextEnabled(true);
            else if (name == "tv-titles") t.setTvTitlesEnabled(true);
            else if (name == "comms") t.capabilities()->enable("comms", true);
            else if (name == "home-data") t.setHomeDataEnabled(true);
            else if (name == "groceries" || name == "house" || name == "room-names") t.capabilities()->enable(name, true);
        }
        t.ready = true; t.phase = "synchronized"; t.lastReceive.start();
        seed(t, message, frame);
        t.message(frame);
        return !t.reconnect.isActive();
    }
};

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    if (argc != 2) { std::fprintf(stderr, "usage: protocol-frames-check frames.json\n"); return 2; }
    QFile file(QString::fromLocal8Bit(argv[1]));
    if (!file.open(QIODevice::ReadOnly)) { std::fprintf(stderr, "cannot read %s\n", argv[1]); return 2; }
    const auto entries = QJsonDocument::fromJson(file.readAll()).array();
    QTemporaryDir directory;
    for (const auto &value : entries) {
        const auto entry = value.toObject();
        const bool accepted = SurfaceBindingTests::accepts(entry, directory.path());
        const QJsonObject line{{"name", entry.value("name")}, {"accepted", accepted}};
        std::fputs(QJsonDocument(line).toJson(QJsonDocument::Compact).constData(), stdout);
        std::fputc('\n', stdout);
    }
    return 0;
}
