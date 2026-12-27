#pragma once
#include <QObject>
#include <QFile>
#include <QSaveFile>
#include <QTimer>
#include <QElapsedTimer>
#include <QJsonDocument>
#include <QJsonObject>
#include <QDateTime>
#include <QVariant>

// Fixed local-only mailbox; gateway definitions cannot select paths or commands.
//
// Read side: /run/rupert-power/brightness.json, published every second by the power daemon.
// Write side: /run/rupert-surface/brightness-request, read and removed by the power daemon.
// A request carries a serial number and the daemon reports the last serial it handled, so
// `writeState` reflects the daemon's answer to this request and not a coincidental reading.
class ScreenBrightness : public QObject {
    Q_OBJECT
    Q_PROPERTY(int percent READ percent NOTIFY changed)
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(QString message READ message NOTIFY changed)
    Q_PROPERTY(QString phase READ phase NOTIFY changed)
    // Configured idle durations in whole seconds; 0 means that step is switched off. Undefined
    // when the daemon does not publish them or the mailbox is stale. Read-only: what is
    // configured, not what the current power source allows.
    Q_PROPERTY(QVariant dimSeconds READ dimSeconds NOTIFY changed)
    Q_PROPERTY(QVariant offSeconds READ offSeconds NOTIFY changed)
    Q_PROPERTY(QVariant batterySleepSeconds READ batterySleepSeconds NOTIFY changed)
    // idle | pending | applied | failed | unavailable (signal 0002 Q2).
    Q_PROPERTY(QString writeState READ writeState NOTIFY changed)
    // "" | mailbox-write | timeout | not-applied | no-acknowledgement | status-unavailable
    Q_PROPERTY(QString writeReason READ writeReason NOTIFY changed)
public:
    explicit ScreenBrightness(QObject *parent=nullptr) : QObject(parent) {
        connect(&timer, &QTimer::timeout, this, &ScreenBrightness::refresh);
        timer.start(1000); refresh();
    }
    int percent() const { return level; }
    bool available() const { return ready; }
    QString message() const { return note; }
    QString phase() const { return powerPhase; }
    QVariant dimSeconds() const { return dim; }
    QVariant offSeconds() const { return off; }
    QVariant batterySleepSeconds() const { return sleep; }
    QString writeState() const {
        if (state=="pending" || state=="failed") return state;      // the answer to a request stands
        return ready && acknowledges ? state : QStringLiteral("unavailable");
    }
    QString writeReason() const {
        if (state=="pending" || state=="failed") return reason;
        return !ready ? QStringLiteral("status-unavailable") : !acknowledges ? QStringLiteral("no-acknowledgement") : QString();
    }
    Q_INVOKABLE void setPercent(int value) {
        if (!ready || value<1 || value>100) return;
        // An older daemon takes a bare integer and cannot acknowledge it.
        QByteArray bytes=QByteArray::number(value);
        if (acknowledges) {
            serial=qMax(serial,handled)+1;
            if (serial>999999999) serial=1;
            bytes+=' '+QByteArray::number(serial);
        }
        QSaveFile f(requestPath);
        if (!f.open(QIODevice::WriteOnly) || f.write(bytes)!=bytes.size() || !f.commit()) {
            note="Brightness change unavailable"; settle("failed","mailbox-write");
        } else {
            note="Applying brightness…";
            if (acknowledges) { state="pending"; reason.clear(); waiting.start(); timer.setInterval(250); }
            else settle("idle",QString());
        }
        emit changed();
    }
signals:
    void changed();
private:
    friend class SurfaceBindingTests;
    void settle(const QString &s, const QString &r) { state=s; reason=r; timer.setInterval(1000); }
    void refresh() {
        QFile f(statePath);
        bool ok=f.open(QIODevice::ReadOnly);
        applyState(ok ? f.read(1025) : QByteArray(), QDateTime::currentSecsSinceEpoch());
        if (ready && !QFile::exists(requestPath)) note.clear();
        if (state=="pending" && waiting.elapsed()>writeTimeoutMs) settle("failed","timeout");
        emit changed();
    }
    static QVariant seconds(const QJsonObject &d, const char *key, bool ready) {
        const auto v=d.value(QLatin1String(key));
        if (!ready || !v.isDouble()) return {};
        const double n=v.toDouble();
        return n>=0 && n<=7200 && n==double(int(n)) ? QVariant(int(n)) : QVariant();
    }
    void applyState(const QByteArray &bytes, qint64 now) {
        auto d=QJsonDocument::fromJson(bytes.size()<=1024 ? bytes : QByteArray()).object();
        const auto age=now-d.value("updated").toInteger();
        ready=!d.isEmpty() && d.value("version").toInt()==1 && age>=0 && age<5;
        if (ready) { level=d.value("percent").toInt(); ready=level>=1 && level<=100; }
        const auto candidate=d.value("phase").toString();
        powerPhase=ready && (candidate=="awake" || candidate=="dim" || candidate=="off") ? candidate : "unknown";
        dim=seconds(d,"dim_seconds",ready); off=seconds(d,"off_seconds",ready); sleep=seconds(d,"battery_suspend_seconds",ready);
        // Acknowledgement: the serial of the last request the daemon handled, and its result.
        const auto ack=d.value("request_serial");
        const double n=ack.toDouble(-1);
        acknowledges=ready && ack.isDouble() && n>=0 && n<=999999999 && n==double(int(n));
        if (!acknowledges) return;
        handled=int(n);
        if (state=="pending" && handled==serial) {
            const auto result=d.value("request_result").toString();
            if (result=="applied") settle("applied",QString());
            else settle("failed","not-applied");
        }
    }
    QTimer timer;
    QElapsedTimer waiting;
    int level=1;
    bool ready=false;
    bool acknowledges=false;
    int serial=0, handled=0;
    int writeTimeoutMs=5000;
    QString note;
    QString powerPhase="unknown";
    QString state="idle", reason;
    QVariant dim, off, sleep;
    // Fixed paths. Private, and only the unit tests (a friend) point them elsewhere.
    QString statePath="/run/rupert-power/brightness.json";
    QString requestPath="/run/rupert-surface/brightness-request";
};
