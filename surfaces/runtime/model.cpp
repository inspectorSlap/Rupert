#include "model.h"
#include <QFile>
#include <QJsonDocument>
#include <QJsonParseError>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QCryptographicHash>
#include <QTimer>
#include <cmath>
#include "protocol_limits.h"
namespace P = rupert_protocol;

SurfaceModel::SurfaceModel(QString cache, QObject *parent) : QObject(parent), cachePath(std::move(cache)) {}
static bool keys(const QJsonObject &obj, const QSet<QString> &allowed) {
    for (auto it = obj.begin(); it != obj.end(); ++it) if (!allowed.contains(it.key())) return false;
    return true;
}
bool SurfaceModel::validate(const QByteArray &bytes, QJsonObject &out, QString &error) {
    auto fail = [&](const QString &why) { error = why; return false; };
    if (bytes.size() > P::runtime_interface_bytes_most) return fail("Definition exceeds 64 KiB");
    QJsonParseError parse;
    const auto doc = QJsonDocument::fromJson(bytes, &parse);
    if (parse.error != QJsonParseError::NoError || !doc.isObject()) return fail("Expected a JSON object");
    const auto obj = doc.object();
    if (!keys(obj, {"version", "title", "controls"}) || obj.value("version") != QJsonValue(1)) return fail("Unsupported version or root field");
    // Lengths count UTF-16 units (QString::size()), as the tablet always has (DISAGREEMENTS.md R3).
    if (!obj.value("title").isString() || obj.value("title").toString().isEmpty() || obj.value("title").toString().size() > P::interface_title_most) return fail("Title must contain 1–80 characters");
    if (!obj.value("controls").isArray()) return fail("Controls must be an array");
    const auto items = obj.value("controls").toArray();
    if (items.isEmpty() || items.size() > P::interface_controls_most) return fail("Expected 1–24 controls");
    QSet<QString> ids;
    static const QRegularExpression idPattern(QString::fromLatin1(P::control_id_pattern));
    for (const auto &item : items) {
        if (!item.isObject()) return fail("Control must be an object");
        const auto c = item.toObject();
        const auto id = c.value("id").toString(), type = c.value("type").toString();
        if (!idPattern.match(id).hasMatch() || ids.contains(id)) return fail("Invalid or duplicate control ID");
        ids.insert(id);
        if (!c.value("label").isString() || c.value("label").toString().isEmpty() || c.value("label").toString().size() > P::interface_label_most) return fail("Label must contain 1–160 characters");
        if (type == "text" || type == "button") {
            if (!keys(c, {"id", "type", "label"})) return fail("Unexpected text/button field");
        } else if (type == "toggle") {
            if (!keys(c, {"id", "type", "label", "value"}) || !c.value("value").isBool()) return fail("Toggle needs a boolean value");
        } else if (type == "slider") {
            if (!keys(c, {"id", "type", "label", "value"}) || !c.value("value").isDouble() || c.value("value").toDouble() < 0 || c.value("value").toDouble() > P::slider_most) return fail("Slider value must be 0–100");
        } else return fail("Unsupported control type");
    }
    out = obj; error.clear(); return true;
}
bool SurfaceModel::persist(const QJsonObject &next, QString &error) {
    if (cachePath.isEmpty()) return true;
    QSaveFile file(cachePath);
    file.setDirectWriteFallback(false);
    const auto bytes = QJsonDocument(next).toJson(QJsonDocument::Compact);
    if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit()) {
        error = "Cannot commit saved interface: " + file.errorString(); return false;
    }
    return true;
}
bool SurfaceModel::accept(const QByteArray &bytes, QString &error) {
    if (!pending.isEmpty()) { error = "Wait for pending mock interactions before replacing interface"; return false; }
    QJsonObject next;
    if (!validate(bytes, next, error)) return false;
    // The gateway resends the same interface every 60 s: the cache is written (and synced) only
    // when it changes, or when the file is gone.
    const bool same = next == state && !cachePath.isEmpty() && QFile::exists(cachePath);
    if (!same && !persist(next, error)) return false;
    state = next; emit changed(); return true;
}
bool SurfaceModel::load(const QString &path, QString &error) {
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) { error = "Cannot read interface"; return false; }
    return accept(file.read(65537), error);
}
void SurfaceModel::interact(const QString &id, const QVariant &value) {
    if (!mockMode.isEmpty() && pending.size() >= 32) {
        message = "Mock gateway busy · try again"; emit feedbackChanged(); emit changed(); return;
    }
    auto items = state.value("controls").toArray();
    for (int i = 0; i < items.size(); ++i) {
        auto c = items[i].toObject();
        if (c.value("id").toString() != id) continue;
        const QString type = c.value("type").toString();
        QJsonValue accepted;
        if (type == "button") accepted = true;
        else if (type == "toggle" && value.metaType().id() == QMetaType::Bool) accepted = value.toBool();
        else if (type == "slider" && (value.metaType().id() == QMetaType::Double || value.metaType().id() == QMetaType::Int) && std::isfinite(value.toDouble()) && value.toDouble() >= 0 && value.toDouble() <= 100) accepted = value.toDouble();
        else return;
        auto next = state;
        if (type != "button") { c["value"] = accepted; items[i] = c; next["controls"] = items; }
        QString error;
        if (!persist(next, error)) { message = error; emit feedbackChanged(); emit changed(); return; }
        state = next;
        // No model reset during a drag/click: each control owns its immediate feedback.
        message = QString("Local event %1 · %2").arg(++sequence).arg(id);
        emit feedbackChanged();
        const auto eventSequence = sequence;
        if (!mockMode.isEmpty()) {
            pending.insert(eventSequence, id);
            deliveryMessage = QString("Mock pending · event %1").arg(eventSequence);
            emit deliveryChanged();
            QTimer::singleShot(mockTimeoutMs, this, [this, eventSequence] { finishDelivery(eventSequence, "timed-out"); });
            if (mockMode != "drop") {
                const auto outcome = mockMode == "accept" ? QString("accepted") : QString("rejected");
                QTimer::singleShot(mockDelayMs, this, [this, eventSequence, outcome] { finishDelivery(eventSequence, outcome); });
            }
        }
        emit eventEmitted({{"version", 1}, {"event", "interaction"}, {"sequence", double(sequence)}, {"id", id}, {"value", accepted}, {"delivery", mockMode.isEmpty() ? "local-only" : "mock-pending"}});
        return;
    }
}

QString SurfaceModel::fingerprint() const {
    return QString::fromLatin1(QCryptographicHash::hash(QJsonDocument(state).toJson(QJsonDocument::Compact), QCryptographicHash::Sha256).toHex());
}
bool SurfaceModel::applyPatch(const QByteArray &bytes, QString &error) {
    auto fail = [&](const QString &why) { error = why; return false; };
    if (bytes.size() > 16384) return fail("Patch exceeds 16 KiB");
    QJsonParseError parse;
    const auto doc = QJsonDocument::fromJson(bytes, &parse);
    if (parse.error != QJsonParseError::NoError || !doc.isObject()) return fail("Expected patch object");
    const auto patch = doc.object();
    if (!keys(patch, {"version", "base", "changes"}) || patch.value("version") != QJsonValue(1)) return fail("Unsupported patch version or field");
    if (patch.value("base") != QJsonValue(fingerprint())) return fail("Stale patch base");
    if (!pending.isEmpty()) return fail("Wait for pending mock interactions before updating");
    if (!patch.value("changes").isArray()) return fail("Expected changes array");
    const auto changes = patch.value("changes").toArray();
    if (changes.isEmpty() || changes.size() > 24) return fail("Expected 1–24 changes");
    auto items = state.value("controls").toArray();
    QSet<QString> seen;
    for (const auto &change : changes) {
        if (!change.isObject()) return fail("Expected change object");
        const auto c = change.toObject();
        const auto id = c.value("id").toString();
        if (!keys(c, {"id", "label", "value"}) || c.size() < 2 || seen.contains(id)) return fail("Invalid or duplicate change");
        seen.insert(id);
        bool found = false;
        for (int i = 0; i < items.size(); ++i) {
            auto control = items[i].toObject();
            if (control.value("id") != QJsonValue(id)) continue;
            found = true;
            if (c.contains("label")) control["label"] = c.value("label");
            if (c.contains("value")) control["value"] = c.value("value");
            items[i] = control; break;
        }
        if (!found) return fail("Unknown control ID");
    }
    auto next = state; next["controls"] = items;
    // Validate the entire candidate and commit once; never apply a partial batch.
    if (!accept(QJsonDocument(next).toJson(QJsonDocument::Compact), error)) return false;
    message = "Interface update saved"; emit feedbackChanged();
    emit eventEmitted({{"version", 1}, {"event", "interface_updated"}, {"fingerprint", fingerprint()}});
    return true;
}
void SurfaceModel::setMockGateway(const QString &mode, int delayMs, int timeoutMs) {
    if (!pending.isEmpty()) return;
    if (mode != "accept" && mode != "reject" && mode != "drop" && !mode.isEmpty()) return;
    mockMode = mode;
    mockDelayMs = qBound(1, delayMs, 10000);
    mockTimeoutMs = qBound(1, timeoutMs, 10000);
    deliveryMessage = mode.isEmpty() ? "No gateway · local changes only" : "Mock gateway · simulated " + mode;
    emit deliveryChanged();
}
void SurfaceModel::finishDelivery(quint64 seq, const QString &outcome) {
    if (!pending.contains(seq)) return; // Late/duplicate callbacks cannot complete twice.
    const auto id = pending.take(seq);
    // An older response must not overwrite feedback for a newer interaction.
    if (seq == sequence) {
        deliveryMessage = QString("Mock %1 · event %2 · no real device action").arg(outcome).arg(seq);
        emit deliveryChanged();
    }
    emit eventEmitted({{"version", 1}, {"event", "mock_result"}, {"sequence", double(seq)}, {"id", id}, {"outcome", outcome}});
}
