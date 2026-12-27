#include "comms.h"
#include "protocol_limits.h"
#include "transport.h"
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QStandardPaths>
#include <QUrl>
#include <QUuid>
#include <algorithm>

namespace P = rupert_protocol;
namespace {
bool is(const char *pattern, const QJsonValue &v) {
    static QHash<const char *, QRegularExpression> made;
    auto it = made.find(pattern);
    if (it == made.end()) it = made.insert(pattern, QRegularExpression(QString::fromLatin1(pattern)));
    return v.isString() && it->match(v.toString()).hasMatch();
}
template <int N> bool oneOf(const char *const (&items)[N], const QJsonValue &v) {
    if (!v.isString()) return false;
    const auto text = v.toString();
    return std::any_of(std::begin(items), std::end(items), [&](const char *item) { return text == QLatin1String(item); });
}
bool whole(const QJsonValue &v, qint64 least, qint64 most) {
    return v.isDouble() && v.toDouble() == double(v.toInteger()) && v.toInteger() >= least && v.toInteger() <= most;
}
bool shortName(const QJsonValue &v) {
    static const QRegularExpression control("[\\x00-\\x1f]");
    const auto t = v.toString();
    return v.isString() && !t.isEmpty() && t.size() <= P::comms_name_units_most && !control.match(t).hasMatch();
}
const char *const audioStart = "OggS";
}

CommsCapability::CommsCapability(SurfaceTransport *transport, const Switch &s) : Capability("comms", {"comms-v1"}, s, transport) {
    pumping.setInterval(25);
    connect(&pumping, &QTimer::timeout, this, &CommsCapability::pump);
    ticking.setInterval(1000);
    connect(&ticking, &QTimer::timeout, this, &CommsCapability::tick);
}
CommsCapability::~CommsCapability() {
    for (const auto &url : std::as_const(files)) if (!url.toString().isEmpty()) QFile::remove(QUrl(url.toString()).toLocalFile());
}

// ---- what is shown ----------------------------------------------------------------------------
QVariantMap CommsCapability::show(const Out &o) const {
    return {{"id", o.id}, {"thread", o.thread}, {"from", state.value("me")}, {"at", o.at}, {"kind", o.kind},
            {"state", o.sending ? "sending" : "failed"}, {"text", o.text}, {"seconds", o.kind == "voice" ? int(qRound(o.data.size() / 2.0 / P::comms_voice_rate)) : 0},
            {"reason", o.reason}, {"seen", true}, {"seq", 0}, {"waiting", true}};
}
QVariantMap CommsCapability::chats() const {
    QVariantMap out;
    const auto threads = state.value("threads").toList();
    for (const auto &entry : threads) {
        const auto thread = entry.toMap().value("id").toString();
        const auto chat = held.value(thread);
        auto list = chat.messages;
        for (const auto &o : waiting) if (o.thread == thread) list.append(show(o));
        out.insert(thread, QVariantMap{{"messages", list}, {"more", chat.more}, {"loaded", chat.fresh}});
    }
    return out;
}
void CommsCapability::put(const QVariantMap &m) {
    auto &list = held[m.value("thread").toString()].messages;
    const auto seq = m.value("seq").toInt();
    for (auto &old : list) if (old.toMap().value("id") == m.value("id")) { old = m; return; }
    auto at = list.size();
    while (at > 0 && list.at(at - 1).toMap().value("seq").toInt() > seq) --at;
    list.insert(at, m);
}

// ---- from the gateway ---------------------------------------------------------------------------
bool CommsCapability::message(const QJsonValue &v, QVariantMap &out) {
    if (!v.isObject()) return false;
    const auto m = v.toObject();
    const bool failed = m.value("state") == QJsonValue("failed");
    if (m.size() != 11 || !is(P::uuid_pattern, m.value("id")) || !is(P::control_id_pattern, m.value("thread")) || !is(P::control_id_pattern, m.value("from")) ||
        !whole(m.value("at"), 0, 4294967295LL) || !oneOf(P::comms_kinds, m.value("kind")) || !oneOf(P::comms_states, m.value("state")) ||
        !m.value("text").isString() || m.value("text").toString().size() > P::comms_text_units_most || !whole(m.value("seconds"), 0, P::comms_seconds_most) ||
        !(failed ? oneOf(P::comms_reasons, m.value("reason")) : m.value("reason") == QJsonValue("")) || !m.value("seen").isBool() || !whole(m.value("seq"), 1, 2147483647)) return false;
    out = m.toVariantMap();
    out.insert("at", m.value("at").toInteger()); out.insert("seconds", m.value("seconds").toInt()); out.insert("seq", m.value("seq").toInt());
    out.insert("waiting", false);
    return true;
}
void CommsCapability::frame(const QString &type, const QJsonObject &m) {
    if (!enabled()) { t->retry(); return; }
    if (type == "comms" && m.size() == 6 && m.value("online").isBool() && m.value("quiet").isBool() && is(P::control_id_pattern, m.value("me")) && m.value("threads").isArray()) {
        const auto rows = m.value("threads").toArray();
        if (rows.size() > P::comms_threads_most) { t->retry(); return; }
        QVariantList threads;
        for (const auto &row : rows) {
            const auto r = row.toObject();
            const auto people = r.value("people").toArray(), can = r.value("can").toArray();
            QSet<QString> kinds;
            if (!row.isObject() || r.size() != 5 || !is(P::control_id_pattern, r.value("id")) || !shortName(r.value("title")) || !r.value("people").isArray() || people.size() < 2 ||
                people.size() > P::comms_people_most || !r.value("can").isArray() || !whole(r.value("unseen"), 0, P::comms_unseen_most)) { t->retry(); return; }
            for (const auto &p : people) if (!p.isObject() || p.toObject().size() != 2 || !is(P::control_id_pattern, p.toObject().value("id")) || !shortName(p.toObject().value("name"))) { t->retry(); return; }
            for (const auto &k : can) { if (!oneOf(P::comms_sendable, k) || kinds.contains(k.toString())) { t->retry(); return; } kinds.insert(k.toString()); }
            threads.append(QVariantMap{{"id", r.value("id").toString()}, {"title", r.value("title").toString()}, {"people", people.toVariantList()},
                                       {"can", can.toVariantList()}, {"unseen", r.value("unseen").toInt()}});
        }
        // The service away says nothing of the threads: what is here stays on the screen.
        const bool online = m.value("online").toBool();
        if (!online && rows.isEmpty() && !state.value("threads").toList().isEmpty()) threads = state.value("threads").toList();
        state = {{"online", online}, {"me", m.value("me").toString()}, {"quiet", m.value("quiet").toBool()}, {"threads", threads}};
        known = true; t->lastReceive.restart(); ticking.start();
        emit changed(); emit chatsChanged();
        if (online) for (const auto &entry : std::as_const(threads)) {
            auto &chat = held[entry.toMap().value("id").toString()];
            if (chat.fresh || chat.asking) continue;
            chat.asking = true;
            if (!t->send({{"v", 1}, {"type", "comms_page"}, {"thread", entry.toMap().value("id").toString()}})) return;
        } else for (auto &chat : held) chat.fresh = chat.asking = false;
        return;
    }
    if (type == "comms_messages" && m.size() == 5 && is(P::control_id_pattern, m.value("thread")) && m.value("messages").isArray() && m.value("more").isBool()) {
        const auto rows = m.value("messages").toArray();
        const auto thread = m.value("thread").toString();
        if (rows.size() > P::comms_page_most) { t->retry(); return; }
        QVariantList page;
        for (const auto &row : rows) {
            QVariantMap one;
            if (!message(row, one) || one.value("thread") != thread) { t->retry(); return; }
            page.append(one);
        }
        t->lastReceive.restart();
        auto &chat = held[thread];
        // The newest page is the thread as it is now; what a session before this one held is gone.
        if (!chat.fresh) chat.messages.clear();
        chat.fresh = true; chat.asking = false; chat.more = m.value("more").toBool();
        for (const auto &one : std::as_const(page)) {
            put(one.toMap());
            const int at = waitingAt(one.toMap().value("id").toString());
            if (at >= 0) waiting.removeAt(at);
        }
        emit chatsChanged(); return;
    }
    QVariantMap one;
    if (type == "comms_message" && m.size() == 3 && message(m.value("message"), one)) {
        t->lastReceive.restart();
        const auto id = one.value("id").toString(), thread = one.value("thread").toString();
        const int at = waitingAt(id);
        if (at >= 0) { if (uploading == id) uploading.clear(); waiting.removeAt(at); }
        const auto &list = held.value(thread).messages;
        const bool isNew = one.value("state") == "received" && !one.value("seen").toBool() &&
            std::none_of(list.begin(), list.end(), [&](const QVariant &v) { return v.toMap().value("id") == id; });
        put(one);
        auto &messages = held[thread].messages;
        while (messages.size() > heldMost) { messages.removeFirst(); held[thread].more = true; }
        emit chatsChanged();
        if (isNew) emit arrived(thread, id, state.value("quiet").toBool());
        return;
    }
    if (type == "comms_refused" && m.size() == 4 && is(P::uuid_pattern, m.value("id")) && (m.value("reason") == QJsonValue("offline") || m.value("reason") == QJsonValue("refused"))) {
        t->lastReceive.restart();
        const int at = waitingAt(m.value("id").toString());
        if (at >= 0) { fail(waiting[at], m.value("reason").toString()); emit chatsChanged(); }
        return;
    }
    if (type == "comms_media" && m.size() == 7 && is(P::uuid_pattern, m.value("id")) && oneOf(P::comms_variants, m.value("variant")) &&
        whole(m.value("part"), 0, P::comms_media_parts_most) && whole(m.value("parts"), 0, P::comms_media_parts_most) && m.value("data").isString()) {
        const int part = m.value("part").toInt(), parts = m.value("parts").toInt();
        const auto text = m.value("data").toString().toLatin1();
        const auto decoded = QByteArray::fromBase64Encoding(text, QByteArray::AbortOnBase64DecodingErrors);
        const bool none = parts == 0;
        if (none ? (part != 0 || !text.isEmpty()) : (part >= parts || !decoded || decoded.decoded.isEmpty() || decoded.decoded.size() > P::comms_part_bytes_most)) { t->retry(); return; }
        t->lastReceive.restart();
        // A late part of something given up on changes nothing.
        if (!asked || wanted.isEmpty() || wanted.first() != m.value("id").toString() + "/" + m.value("variant").toString()) return;
        if (none) { fileDone({}); return; }
        if (part != incomingPart) { if (part == 0) { incoming.clear(); incomingPart = 0; } else return; }
        incoming += decoded.decoded; ++incomingPart; wantedAt = t->uptime.elapsed();
        if (incomingPart == parts) { const auto all = incoming; fileDone(all); }
        return;
    }
    t->retry();
}

// ---- out --------------------------------------------------------------------------------------------
int CommsCapability::waitingAt(const QString &id) const {
    for (int i = 0; i < waiting.size(); ++i) if (waiting.at(i).id == id) return i;
    return -1;
}
bool CommsCapability::offered(const QString &thread, const QString &kind) const {
    if (!known) return false;
    const auto threads = state.value("threads").toList();
    return std::any_of(threads.begin(), threads.end(), [&](const QVariant &v) { return v.toMap().value("id") == thread && v.toMap().value("can").toList().contains(kind); });
}
QString CommsCapability::sendText(const QString &thread, const QString &text) {
    const auto words = text.trimmed();
    return words.isEmpty() || words.size() > P::comms_text_units_most ? QString() : begin(thread, "text", words, {});
}
QString CommsCapability::sendVoice(const QString &thread, const QByteArray &pcm) {
    const auto most = qMin(P::comms_upload_bytes_most, P::comms_voice_seconds_most * P::comms_voice_rate * 2);
    return pcm.size() < P::comms_voice_rate / 2 ? QString() : begin(thread, "voice", {}, pcm.left(qMin<qsizetype>(most, pcm.size() & ~qsizetype(1))));
}
QString CommsCapability::sendPhoto(const QString &thread, const QByteArray &jpeg) {
    return !jpeg.startsWith("\xff\xd8\xff") || jpeg.size() > P::comms_upload_bytes_most ? QString() : begin(thread, "photo", {}, jpeg);
}
// With the link down the message is still taken here, and said to be not sent: it is the person's, and one
// tap sends it when the link is back.
QString CommsCapability::begin(const QString &thread, const QString &kind, const QString &text, const QByteArray &data) {
    if (!offered(thread, kind) || waiting.size() >= waitingMost) return {};
    Out o;
    o.id = QUuid::createUuid().toString(QUuid::WithoutBraces); o.thread = thread; o.kind = kind; o.text = text; o.data = data;
    o.at = QDateTime::currentSecsSinceEpoch();
    waiting.append(o);
    const auto id = o.id;
    post(waiting.last());
    emit chatsChanged();
    return id;
}
void CommsCapability::post(Out &o) {
    o.since = t->uptime.elapsed(); o.sending = true; o.reason.clear();
    if (!t->ready || !state.value("online").toBool()) { fail(o, "offline"); return; }
    if (o.data.isEmpty()) {
        const auto id = o.id;                                  // a send that fails ends the session: lost() has then run
        if (!t->send({{"v", 1}, {"type", "comms_send"}, {"id", o.id}, {"thread", o.thread}, {"kind", o.kind}, {"text", o.text}})) return;
        emit diagnostic({{"event", "comms"}, {"stage", "sent"}, {"kind", "text"}, {"id", id}});
        return;
    }
    pumping.start();                                           // one with parts waits for its turn
}
void CommsCapability::fail(Out &o, const QString &reason) {
    o.sending = false; o.reason = reason;
    if (uploading == o.id) uploading.clear();
    emit diagnostic({{"event", "comms"}, {"stage", "not-sent"}, {"kind", o.kind}, {"reason", reason}, {"id", o.id}});
}
// One message's parts at a time, as fast as the link takes them: never more than a part or two in
// the socket, so a touch on a light goes in between.
void CommsCapability::pump() {
    if (!t->ready) { pumping.stop(); return; }
    if (uploading.isEmpty()) {
        const auto next = std::find_if(waiting.begin(), waiting.end(), [](const Out &o) { return o.sending && !o.data.isEmpty(); });
        // The last one went out whole: the next begins once its answer is here.
        if (next == waiting.end()) { pumping.stop(); return; }
        uploading = next->id; uploadPart = -1; next->since = t->uptime.elapsed();
    }
    const int at = waitingAt(uploading);
    if (at < 0) { uploading.clear(); return; }
    while (t->backlog() < 49152) {
        const auto &o = waiting.at(at);
        if (uploadPart < 0) {
            if (!t->send({{"v", 1}, {"type", "comms_send"}, {"id", o.id}, {"thread", o.thread}, {"kind", o.kind}, {"bytes", int(o.data.size())}})) return;
            uploadPart = 0;
        }
        const qsizetype from = qsizetype(uploadPart) * P::comms_part_bytes_most;
        if (from >= o.data.size()) return;                     // all of it is on its way; the answer ends it
        const auto piece = QString::fromLatin1(o.data.mid(from, P::comms_part_bytes_most).toBase64());
        if (!t->send({{"v", 1}, {"type", "comms_part"}, {"id", o.id}, {"part", uploadPart}, {"data", piece}})) return;
        waiting[at].since = t->uptime.elapsed();
        if (qsizetype(++uploadPart) * P::comms_part_bytes_most >= o.data.size())
            emit diagnostic({{"event", "comms"}, {"stage", "sent"}, {"kind", o.kind}, {"bytes", int(o.data.size())}, {"id", o.id}});
        if (t->sendProbe) return;                              // tests: one part a turn
    }
}
bool CommsCapability::again(const QString &id) {
    const int at = waitingAt(id);
    if (at >= 0) {
        if (waiting.at(at).sending) return false;
        post(waiting[at]); emit chatsChanged(); return true;
    }
    for (const auto &chat : std::as_const(held)) for (const auto &v : chat.messages)
        if (v.toMap().value("id") == id) return v.toMap().value("state") == "failed" && t->ready && t->send({{"v", 1}, {"type", "comms_again"}, {"id", id}});
    return false;
}
bool CommsCapability::drop(const QString &id) {
    const int at = waitingAt(id);
    if (at < 0 || waiting.at(at).sending) return false;
    waiting.removeAt(at); emit chatsChanged(); return true;
}
bool CommsCapability::older(const QString &thread) {
    auto it = held.find(thread);
    if (it == held.end() || !it->fresh || !it->more || it->asking || it->messages.isEmpty() || it->messages.size() >= heldMost || !t->ready) return false;
    it->asking = true;
    return t->send({{"v", 1}, {"type", "comms_page"}, {"thread", thread}, {"before", it->messages.first().toMap().value("seq").toInt()}});
}
bool CommsCapability::seen(const QString &thread, const QString &id) {
    auto it = held.find(thread);
    if (it == held.end() || !t->ready || !state.value("online").toBool()) return false;
    for (auto &v : it->messages) {
        auto m = v.toMap();
        if (m.value("id") != id || m.value("seen").toBool()) continue;
        m.insert("seen", true); v = m;
        emit chatsChanged();
        return t->send({{"v", 1}, {"type", "comms_seen"}, {"thread", thread}, {"id", id}});
    }
    return false;
}

// ---- recordings and pictures ---------------------------------------------------------------------------
bool CommsCapability::fetch(const QString &id, const QString &variant) {
    const auto key = id + "/" + variant;
    if (!files.value(key).toString().isEmpty()) return true;
    if (wanted.contains(key)) return true;
    if (wanted.size() >= 16 || !t->ready || (variant != "full" && variant != "thumb")) return false;
    wanted.append(key); nextFile();
    return true;
}
void CommsCapability::nextFile() {
    if (asked || wanted.isEmpty() || !t->ready) return;
    const auto key = wanted.first();
    asked = true; incoming.clear(); incomingPart = 0; wantedAt = t->uptime.elapsed();
    t->send({{"v", 1}, {"type", "comms_media_get"}, {"id", key.section('/', 0, 0)}, {"variant", key.section('/', 1)}});
}
void CommsCapability::fileDone(const QByteArray &data) {
    const auto key = wanted.takeFirst();
    asked = false; incoming.clear(); incomingPart = 0;
    QString url;
    const bool sound = data.startsWith(audioStart);
    if (sound || data.startsWith("\xff\xd8\xff")) {
        if (directory.isEmpty()) directory = QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
        if (directory.isEmpty()) directory = QDir::tempPath();
        QSaveFile file(directory + "/rupert-message-" + QString(key).replace('/', '-') + (sound ? ".ogg" : ".jpg"));
        if (file.open(QIODevice::WriteOnly) && file.setPermissions(QFile::ReadOwner | QFile::WriteOwner) && file.write(data) == data.size() && file.commit())
            url = QUrl::fromLocalFile(file.fileName()).toString();
    }
    files.insert(key, url); fileOrder.removeAll(key); fileOrder.append(key);
    while (fileOrder.size() > filesMost) {
        const auto old = fileOrder.takeFirst();
        QFile::remove(QUrl(files.take(old).toString()).toLocalFile());
    }
    emit diagnostic({{"event", "comms"}, {"stage", "media"}, {"bytes", int(data.size())}, {"held", !url.isEmpty()}});
    emit mediaChanged(); nextFile();
}

// ---- time, and the end of a session ------------------------------------------------------------------------
void CommsCapability::tick() {
    const auto now = t->uptime.elapsed();
    bool any = false;
    for (auto &o : waiting) if (o.sending && now - o.since > answerMostMs && (o.data.isEmpty() || uploading == o.id || uploading.isEmpty())) { fail(o, "unconfirmed"); any = true; }
    if (asked && now - wantedAt > fileMostMs) fileDone({});
    if (any) emit chatsChanged();
}
void CommsCapability::lost() {
    pumping.stop(); ticking.stop();
    uploading.clear(); asked = false; wanted.clear(); incoming.clear();
    // Whether it arrived is not known; the first page of the next session says, under the same id.
    for (auto &o : waiting) if (o.sending) fail(o, "unconfirmed");
    for (auto &chat : held) chat.fresh = chat.asking = false;
    // What was read stays readable; `online` false says that nothing goes out.
    if (known) state.insert("online", false);
    emit changed(); emit chatsChanged();
}
