#pragma once
#include <QElapsedTimer>
#include <QJsonObject>
#include <QObject>
#include <QProcess>
#include <QStringList>
#include <QTimer>
#include <QUrl>
#include <QtEndian>
#include <cmath>
#include <functional>

// A spoken message on this tablet: recording one, hearing it before it goes, and playing the ones
// that came. Only a person's tap starts the microphone, it stops by itself after a minute, and the
// recording is in memory only, until it is handed over (send) or thrown away (cancel).
//
//   state      idle | starting | recording | recorded | failed
//   seconds    how much is recorded; level 0 to 1, for the drawing
//   playing    "" | "preview" | the id of the message being played; position in seconds
//
// Recording is one `sh`: it loads the sound service's voice processing (the recipe chosen by ear),
// records through it, and unloads it when the recording ends, also when this runtime is gone (its
// pipe closes). It is loaded only then because the service keeps the microphone open for as long as
// it is loaded. If it cannot be loaded the recording is made from the microphone as it is.
class VoiceNote : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString state READ state NOTIFY changed)
    Q_PROPERTY(int seconds READ seconds NOTIFY heard)
    Q_PROPERTY(qreal level READ level NOTIFY heard)
    Q_PROPERTY(QString playing READ playing NOTIFY playingChanged)
    Q_PROPERTY(qreal position READ position NOTIFY moved)
public:
    static constexpr int rate = 16000, secondsMost = 60, bytesMost = rate * 2 * secondsMost;
    explicit VoiceNote(QObject *parent = nullptr) : QObject(parent) {
        recorder.setProcessChannelMode(QProcess::SeparateChannels);
        recorder.setStandardErrorFile(QProcess::nullDevice());
        connect(&recorder, &QProcess::readyReadStandardOutput, this, &VoiceNote::take);
        connect(&recorder, &QProcess::finished, this, [this] { take(); ended(); });
        connect(&recorder, &QProcess::errorOccurred, this, [this](QProcess::ProcessError e) { if (e == QProcess::FailedToStart) ended(); });
        // No sound in six seconds: the microphone did not open. Sixty-one after that: enough.
        limit.setSingleShot(true);
        connect(&limit, &QTimer::timeout, this, [this] { halt(); });
        reaper.setSingleShot(true); reaper.setInterval(3000);
        connect(&reaper, &QTimer::timeout, this, [this] { if (recorder.state() != QProcess::NotRunning) recorder.kill(); });
        connect(&player, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) { played(status == QProcess::NormalExit && code == 0); });
        connect(&player, &QProcess::errorOccurred, this, [this](QProcess::ProcessError e) { if (e == QProcess::FailedToStart) played(false); });
        moving.setInterval(100);
        connect(&moving, &QTimer::timeout, this, &VoiceNote::moved);
    }
    ~VoiceNote() override {
        for (auto *p : {&recorder, &player}) {
            QObject::disconnect(p, nullptr, this, nullptr);
            if (p->state() != QProcess::NotRunning) { p->terminate(); if (!p->waitForFinished(1500)) { p->kill(); p->waitForFinished(500); } }
        }
    }
    QString state() const { return at; }
    int seconds() const { return int(sound.size() / (rate * 2)); }
    qreal level() const { return loud; }
    QString playing() const { return what; }
    qreal position() const { return what.isEmpty() ? 0 : since.elapsed() / 1000.0; }
    const QByteArray &recording() const { return sound; }
    // What takes the finished recording (comms.h): returns the new message's id, or "".
    void setSender(const std::function<QString(const QString &thread, const QByteArray &pcm)> &f) { sender = f; }

    Q_INVOKABLE bool record() {
        if (at == QLatin1String("starting") || at == QLatin1String("recording") || recorder.state() != QProcess::NotRunning) return false;
        stopPlaying(); sound.clear(); loud = 0; keep = true;
        set(QStringLiteral("starting")); emit heard();
        limit.start(6000); recorder.start(program, arguments);
        return true;
    }
    Q_INVOKABLE void stop() { if (at == QLatin1String("starting") || at == QLatin1String("recording")) halt(); }
    // Throw it away, at any moment.
    Q_INVOKABLE void cancel() {
        keep = false; stopPlaying();
        if (recorder.state() != QProcess::NotRunning) halt();
        sound.clear(); loud = 0; set(QStringLiteral("idle")); emit heard();
    }
    Q_INVOKABLE QString send(const QString &thread) {
        if (at != QLatin1String("recorded") || !sender) return {};
        stopPlaying();
        const auto id = sender(thread, sound);
        if (!id.isEmpty()) { sound.clear(); set(QStringLiteral("idle")); emit heard(); }
        return id;
    }
    Q_INVOKABLE bool hear() {
        if (at != QLatin1String("recorded")) return false;
        if (!begin(QStringLiteral("preview"), {QStringLiteral("--raw"), QStringLiteral("--format=s16le"), QStringLiteral("--rate=16000"), QStringLiteral("--channels=1")})) return false;
        player.write(sound); player.closeWriteChannel();
        return true;
    }
    Q_INVOKABLE bool play(const QString &id, const QString &url) {
        const QUrl file(url);
        if (id.isEmpty() || !file.isLocalFile() || at == QLatin1String("starting") || at == QLatin1String("recording")) return false;
        return begin(id, {file.toLocalFile()});
    }
    Q_INVOKABLE void stopPlaying() {
        if (what.isEmpty()) return;
        what.clear(); moving.stop();
        if (player.state() != QProcess::NotRunning) { player.kill(); player.waitForFinished(500); }
        emit playingChanged();
    }
signals:
    void changed();
    void heard();
    void playingChanged();
    void moved();
    // A message (never the preview) was played to its end.
    void finished(const QString &id);
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    void set(const QString &next) { if (at != next) { at = next; emit changed(); } }
    void halt() {
        limit.stop();
        if (recorder.state() != QProcess::NotRunning) { recorder.terminate(); reaper.start(); }
    }
    void take() {
        const auto some = recorder.readAllStandardOutput();
        if (!keep || some.isEmpty()) return;
        if (at == QLatin1String("starting")) { set(QStringLiteral("recording")); limit.start((secondsMost + 1) * 1000); }
        sound += some.left(bytesMost - sound.size());
        // How loud the last tenth of a second was, between a quiet room and a voice up close.
        const auto tail = sound.right(rate / 5 & ~1);
        double sum = 0; const int n = int(tail.size() / 2);
        for (int i = 0; i < n; ++i) { const double s = qFromLittleEndian<qint16>(tail.constData() + 2 * i) / 32768.0; sum += s * s; }
        loud = n ? qBound(0.0, (10 * std::log10(sum / n + 1e-9) + 50) / 38, 1.0) : 0;
        emit heard();
        if (sound.size() >= bytesMost) halt();
    }
    void ended() {
        limit.stop(); reaper.stop(); loud = 0;
        if (sound.size() & 1) sound.chop(1);
        if (!keep) return;
        // Under half a second is a slip of the finger, not a message.
        const bool ok = sound.size() >= rate;
        emit diagnostic({{"event","voice_note"},{"stage","recorded"},{"ms",int(sound.size() / 32)},{"kept",ok}});
        const bool opened = at == QLatin1String("recording");
        if (!ok) sound.clear();
        set(ok ? QStringLiteral("recorded") : opened ? QStringLiteral("idle") : QStringLiteral("failed")); emit heard();
    }
    bool begin(const QString &id, const QStringList &arguments) {
        stopPlaying();
        what = id; since.start(); moving.start();
        player.start(playerProgram, arguments);
        emit playingChanged(); emit moved();
        return true;
    }
    void played(bool ok) {
        moving.stop();
        if (what.isEmpty()) return;
        const auto id = what; what.clear();
        emit diagnostic({{"event","voice_note"},{"stage","played"},{"ok",ok}});
        emit playingChanged();
        if (ok && id != QLatin1String("preview")) emit finished(id);
    }
    QString at = QStringLiteral("idle"), what;
    QByteArray sound;
    qreal loud = 0;
    bool keep = true;
    QProcess recorder, player;
    QTimer limit, reaper, moving;
    QElapsedTimer since;
    std::function<QString(const QString &, const QByteArray &)> sender;
    // Fixed. Private, and only the unit tests (a friend) point them elsewhere.
    QString program = QStringLiteral("sh");
    QString playerProgram = QStringLiteral("paplay");
    QStringList arguments{QStringLiteral("-c"), QStringLiteral(R"SH(
export LC_ALL=C
clear() { pactl list short modules | awk '$2 == "module-echo-cancel" && /source_name=rupert_voice/ {print $1}' | while read -r m; do pactl unload-module "$m"; done; }
clear
mic=$(pactl info | sed -n 's/^Default Source: //p'); out=$(pactl info | sed -n 's/^Default Sink: //p')
from=$mic
mod=$(pactl load-module module-echo-cancel source_name=rupert_voice sink_name=rupert_voice_out source_master="$mic" sink_master="$out" \
  rate=48000 channels=1 use_master_format=0 aec_method=webrtc \
  'aec_args="analog_gain_control=0 digital_gain_control=1 noise_suppression=1 high_pass_filter=1"') && from=rupert_voice
pactl set-default-sink "$out"; pactl set-default-source "$mic"
timeout 63 parecord -d "$from" --raw --format=s16le --rate=16000 --channels=1 --latency-msec=60 &
rec=$!
trap 'kill "$rec"' TERM INT HUP
wait "$rec"; wait "$rec"
clear
)SH")};
};
