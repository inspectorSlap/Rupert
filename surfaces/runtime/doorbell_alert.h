#pragma once
#include <QObject>
#include <QProcess>
#include <QSaveFile>
#include <QFile>
#include <QDir>
#include <QStandardPaths>
#include <QStringList>
#include <QTimer>
#include <QJsonObject>
#include <functional>

// What the tablet does by itself on a new ring (protocol/doorbell-v1.md, "Tablet binding"):
// asks the power service to wake the screen, and plays the bundled chime once on its speaker.
// A person seen does neither. Nothing here is ever sent to the gateway.
//
// Wake: one fixed local mailbox, /run/rupert-surface/wake-request, holding exactly "ring". The
// power service (appliance/power.py, root) reads it from this session's user only, removes it
// and wakes the screen as a tap would. It selects nothing and carries nothing else.
//
// Chime: the bundled WAV (sounds/generate.py) is written once to the session's runtime
// directory, then played with `paplay` as the session user: once per ring id, never for an
// update, never for a person, never twice for one id, and not while a chime is still playing.
class DoorbellAlert : public QObject {
    Q_OBJECT
public:
    explicit DoorbellAlert(QObject *parent = nullptr) : QObject(parent) {
        limit.setSingleShot(true); limit.setInterval(5000);
        connect(&limit, &QTimer::timeout, this, [this] { if (player.state() != QProcess::NotRunning) player.kill(); });
        connect(&player, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
            limit.stop();
            emit diagnostic({{"event","doorbell_chime"},{"result",status == QProcess::NormalExit && code == 0 ? "played" : "failed"}});
        });
        connect(&player, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) { limit.stop(); emit diagnostic({{"event","doorbell_chime"},{"result","not-started"}}); }
        });
    }
    ~DoorbellAlert() override {
        QObject::disconnect(&player, nullptr, this, nullptr);
        if (player.state() != QProcess::NotRunning) { player.kill(); player.waitForFinished(1000); }
        if (!chimePath.isEmpty()) QFile::remove(chimePath);
    }
    // Writes the chime to the runtime directory. False: this session has no chime (a ring
    // still wakes the screen).
    bool prepare(const QString &source = QStringLiteral(":/sounds/doorbell-chime.wav"), const QString &name = QStringLiteral("rupert-doorbell-chime.wav")) {
        QFile in(source);
        if (!in.open(QIODevice::ReadOnly) || in.size() > 1024 * 1024) return false;
        const auto bytes = in.readAll();
        if (!bytes.startsWith("RIFF")) return false;
        const auto dir = directory.isEmpty() ? QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation) : directory;
        if (dir.isEmpty()) return false;
        const auto path = QDir(dir).filePath(name);
        QSaveFile out(path);
        if (!out.open(QIODevice::WriteOnly) || out.write(bytes) != bytes.size() || !out.commit()) return false;
        QFile::setPermissions(path, QFile::ReadOwner | QFile::WriteOwner);
        chimePath = path;
        return true;
    }
    // Connected to SurfaceTransport::doorbellEvent, which fires once per new event id.
    void event(const QString &id, const QString &kind) { if (kind == QLatin1String("ring")) ring(id); }
    void ring(const QString &id) {
        if (id.isEmpty() || rung.contains(id)) return;
        rung.append(id); while (rung.size() > 32) rung.removeFirst();
        emit diagnostic({{"event","doorbell_wake"},{"result",requestWake() ? "requested" : "failed"}});
        chime();
    }
signals:
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    bool requestWake() {
        QSaveFile f(wakePath);
        return f.open(QIODevice::WriteOnly) && f.write("ring", 4) == 4 && f.commit();
    }
    void chime() {
        if (chimePath.isEmpty()) { emit diagnostic({{"event","doorbell_chime"},{"result","no-chime"}}); return; }
        if (player.state() != QProcess::NotRunning) { emit diagnostic({{"event","doorbell_chime"},{"result","already-playing"}}); return; }
        player.start(program, {chimePath});
        limit.start();
    }
    QStringList rung;                // ring ids already acted on, newest last
    QProcess player;
    QTimer limit;                    // a chime still playing after 5 s is stopped
    QString chimePath;               // the written WAV, or "" (no chime this session)
    // Fixed. Private, and only the unit tests (a friend) point them elsewhere.
    QString program = QStringLiteral("paplay");
    QString wakePath = QStringLiteral("/run/rupert-surface/wake-request");
    QString directory;               // "" = the session's runtime directory
};
