#pragma once
#include <QObject>
#include <QProcess>
#include <QSaveFile>
#include <QStringList>
#include <QTimer>
#include <QJsonObject>

// What the tablet does by itself during a doorbell call (protocol/doorbell-call-v1.md, "Tablet
// binding"): plays the door's sound on its speaker and keeps the screen awake. Nothing here is
// ever sent to the gateway; a pack cannot change either.
//
// Sound: one `paplay` as the session user, raw 16 kHz 16-bit mono on its standard input, started
// with the first chunk of a live call and stopped when the call stops being live. A player that
// falls behind (more than 300 ms not yet taken) loses the newest chunks instead of building up
// delay; a player that is still there 1 s after its input closed is killed. A player that stops
// by itself while the call is live is started once more; if that one stops too, the rest of the
// call is silent (it used to be started again for every 100 ms chunk).
//
// Wake: the same fixed mailbox as a ring (/run/rupert-surface/wake-request, "ring"), written when
// the call goes live and every 60 s while it is, so the power service (which dims after 120 s
// untouched) keeps the screen up for the whole call. It selects nothing else.
class DoorbellCallSound : public QObject {
    Q_OBJECT
public:
    explicit DoorbellCallSound(QObject *parent = nullptr) : QObject(parent) {
        keepAwake.setInterval(60000);
        connect(&keepAwake, &QTimer::timeout, this, [this] { wake(); });
        reaper.setSingleShot(true); reaper.setInterval(1000);
        connect(&reaper, &QTimer::timeout, this, [this] { if (player.state() != QProcess::NotRunning) player.kill(); });
        connect(&player, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
            reaper.stop();
            emit diagnostic({{"event","doorbell_call_sound"},{"result",live ? "stopped-early" : "stopped"},{"clean",status == QProcess::NormalExit && code == 0},{"dropped_chunks",dropped}});
            if (live && starts >= startsMost) emit diagnostic({{"event","doorbell_call_sound"},{"result","gave-up"},{"starts",starts}});
        });
        connect(&player, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) { failedStart = true; emit diagnostic({{"event","doorbell_call_sound"},{"result","not-started"}}); }
        });
    }
    ~DoorbellCallSound() override {
        QObject::disconnect(&player, nullptr, this, nullptr);
        if (player.state() != QProcess::NotRunning) { player.kill(); player.waitForFinished(1000); }
    }
    // Connected to SurfaceTransport::doorbellCallLive.
    void setLive(bool on) {
        if (on == live) return;
        live = on;
        if (on) { dropped = 0; starts = 0; failedStart = false; wake(); keepAwake.start(); return; }
        keepAwake.stop();
        if (player.state() != QProcess::NotRunning) { player.closeWriteChannel(); reaper.start(); }
    }
    // Connected to SurfaceTransport::doorbellCallAudio.
    void play(const QByteArray &pcm) {
        if (!live || pcm.isEmpty() || failedStart) return;
        if (player.state() == QProcess::NotRunning) {
            if (reaper.isActive()) return;                         // the last call's player is still going
            if (starts >= startsMost) return;                      // stopped by itself twice: silent now
            ++starts;
            player.start(program, arguments);              // what is written before it runs waits for it
            emit diagnostic({{"event","doorbell_call_sound"},{"result","started"}});
        }
        if (player.bytesToWrite() > behindMost) { ++dropped; return; }
        player.write(pcm);
    }
signals:
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    bool wake() {
        QSaveFile f(wakePath);
        const bool ok = f.open(QIODevice::WriteOnly) && f.write("ring", 4) == 4 && f.commit();
        emit diagnostic({{"event","doorbell_call_wake"},{"result",ok ? "requested" : "failed"}});
        return ok;
    }
    bool live = false, failedStart = false;
    int dropped = 0, starts = 0;                                    // starts: players begun for this call
    static constexpr int startsMost = 2;                            // the first, and one more
    QProcess player;
    QTimer keepAwake, reaper;
    // Fixed. Private, and only the unit tests (a friend) point them elsewhere.
    QString program = QStringLiteral("paplay");
    QStringList arguments{QStringLiteral("--raw"), QStringLiteral("--format=s16le"), QStringLiteral("--rate=16000"),
                          QStringLiteral("--channels=1"), QStringLiteral("--latency-msec=200")};
    QString wakePath = QStringLiteral("/run/rupert-surface/wake-request");
    qint64 behindMost = 9600;                                       // 300 ms of 16 kHz 16-bit mono
};
