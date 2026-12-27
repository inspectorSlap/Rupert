#pragma once
#include "doorbell_alert.h"

// What the tablet does by itself when a message arrives (comms.h `arrived`): a short chime, softer
// than the doorbell's, and the screen comes on through the same mailbox. In the quiet hours it does
// neither, and nothing while someone is recording or listening. Several at once are one chime.
class MessageAlert : public QObject {
    Q_OBJECT
public:
    explicit MessageAlert(QObject *parent = nullptr) : QObject(parent) {
        connect(&alert, &DoorbellAlert::diagnostic, this, [this](QJsonObject event) {
            event["event"] = event.value("event").toString().replace("doorbell", "message");
            emit diagnostic(event);
        });
    }
    bool prepare() { return alert.prepare(QStringLiteral(":/sounds/message-chime.wav"), QStringLiteral("rupert-message-chime.wav")); }
    void setBusy(const std::function<bool()> &f) { busy = f; }
    void arrived(const QString &, const QString &id, bool quiet) {
        if (quiet || (busy && busy())) return;
        alert.ring(id);
    }
signals:
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    DoorbellAlert alert;
    std::function<bool()> busy;
};
