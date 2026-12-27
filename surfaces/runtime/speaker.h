#pragma once
#include <QObject>
#include <QFile>
#include <QJsonObject>
#include <QProcess>
#include <QRegularExpression>
#include <QStringList>
#include <QTimer>
#include <cmath>

// The tablet's own loudness, for the settings sheet of every surface. One level for everything the
// tablet plays: the doorbell's chime and call, and later voice messages. It is this session's sound
// service's speaker level (`pactl`, as the chime uses `paplay`); the service remembers it across
// restarts. Nothing here is sent to the gateway, and the gateway cannot reach it.
//
// `percent` is 0 to 100 of the most this model's loudspeaker may be given, which is not the sound
// service's 100: the SM-T380's amplifier runs without Samsung's speaker protection under Linux, and
// nothing above 70 % was ever tried on it. The SM-T385 plays
// through its codec, not that amplifier, and keeps its whole range. An unknown model gets the lower.
//
// Read only when asked (`refresh`, the sheet opening) and after a change; no timer. A change is
// "applied" when the service reads back as asked, and then a short soft tone says how loud it is.
class SpeakerVolume : public QObject {
    Q_OBJECT
    Q_PROPERTY(int percent READ percent NOTIFY changed)
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(QString writeState READ writeState NOTIFY changed)      // idle | pending | applied | failed
public:
    static constexpr int full = 65536;                                 // the sound service's 100 %
    explicit SpeakerVolume(QObject *parent = nullptr) : QObject(parent) {
        QFile model(QStringLiteral("/proc/device-tree/model"));
        setModel(model.open(QIODevice::ReadOnly) ? model.read(256) : QByteArray());
        limit.setSingleShot(true); limit.setInterval(3000);
        connect(&limit, &QTimer::timeout, this, [this] { if (tool.state() != QProcess::NotRunning) tool.kill(); });
        connect(&tool, &QProcess::finished, this, [this](int code, QProcess::ExitStatus status) {
            finished(status == QProcess::NormalExit && code == 0);
        });
        connect(&tool, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) finished(false);
        });
        sampleLimit.setSingleShot(true); sampleLimit.setInterval(2000);
        connect(&sampleLimit, &QTimer::timeout, this, [this] { if (sample.state() != QProcess::NotRunning) sample.kill(); });
    }
    ~SpeakerVolume() override {
        for (auto *p : {&tool, &sample}) {
            QObject::disconnect(p, nullptr, this, nullptr);
            if (p->state() != QProcess::NotRunning) { p->kill(); p->waitForFinished(1000); }
        }
    }
    int percent() const { return level; }
    bool available() const { return ready; }
    QString writeState() const { return state; }
    Q_INVOKABLE void refresh() { reading = true; next(); }
    Q_INVOKABLE void setPercent(int value) {
        if (!ready || value < 0 || value > 100) return;
        wanted = value; state = QStringLiteral("pending");             // the newest wish; an older one not yet sent is dropped
        emit changed(); next();
    }
signals:
    void changed();
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    enum Step { Idle, Setting, Reading };
    void setModel(const QByteArray &name) { most = name.contains("SM-T385") ? full : full * 7 / 10; }
    int raw(int value) const { return int(std::lround(double(value) * most / 100)); }
    void next() {
        if (step != Idle) return;
        if (wanted >= 0) {
            asked = wanted; wanted = -1; step = Setting;
            run({QStringLiteral("set-sink-volume"), sink, QString::number(raw(asked))});
        } else if (reading) {
            reading = false; step = Reading;
            run({QStringLiteral("get-sink-volume"), sink});
        }
    }
    void run(const QStringList &arguments) { limit.start(); tool.start(program, arguments); }
    void finished(bool ok) {
        limit.stop();
        const Step was = step; step = Idle;
        const auto said = tool.readAllStandardOutput();
        if (was == Setting) {
            if (ok) reading = true; else settle(false);                // read it back before saying so
        } else if (was == Reading) {
            static const QRegularExpression number(QStringLiteral(":\\s*(\\d{1,6})\\s*/"));
            const auto found = number.match(QString::fromLatin1(said.left(512)));
            ready = ok && found.hasMatch();
            if (ready) {
                const int now = found.captured(1).toInt();
                level = qBound(0, int(std::lround(double(now) * 100 / most)), 100);
                if (asked >= 0) settle(std::abs(now - raw(asked)) <= 1);
            } else if (asked >= 0) settle(false);
        }
        emit changed(); next();
    }
    void settle(bool applied) {
        const int value = asked; asked = -1;
        if (wanted < 0) state = applied ? QStringLiteral("applied") : QStringLiteral("failed");
        emit diagnostic({{"event","speaker_volume"},{"percent",value},{"result",applied ? "applied" : "failed"}});
        if (applied && value > 0 && wanted < 0) playSample();
    }
    // A quarter of a second of a soft tone, about as loud as a voice in a message.
    static QByteArray tone() {
        const int rate = 48000, count = rate / 4;
        QByteArray out(count * 2, '\0');
        auto *to = reinterpret_cast<uchar *>(out.data());
        for (int i = 0; i < count; ++i) {
            const double t = double(i) / rate, in = qMin(1.0, t / 0.008), off = qMin(1.0, (count - i) / (rate * 0.03));
            const double wave = std::sin(2 * M_PI * 587.33 * t) + 0.35 * std::sin(2 * M_PI * 1174.66 * t);
            const auto s = qint16(std::lround(32767 * 0.32 * in * off * std::exp(-t * 9) * wave));
            to[2 * i] = uchar(s & 0xff); to[2 * i + 1] = uchar((s >> 8) & 0xff);
        }
        return out;
    }
    void playSample() {
        if (sample.state() != QProcess::NotRunning) return;
        sampleLimit.start();
        sample.start(player, {QStringLiteral("--raw"), QStringLiteral("--format=s16le"), QStringLiteral("--rate=48000"), QStringLiteral("--channels=1")});
        sample.write(tone()); sample.closeWriteChannel();
    }
    int most = full * 7 / 10;
    int level = 0, wanted = -1, asked = -1;
    bool ready = false, reading = false;
    Step step = Idle;
    QString state = QStringLiteral("idle");
    QProcess tool, sample;
    QTimer limit, sampleLimit;
    // Fixed. Private, and only the unit tests (a friend) point them elsewhere.
    QString program = QStringLiteral("pactl");
    QString player = QStringLiteral("paplay");
    QString sink = QStringLiteral("alsa_output.platform-c051000.sound-card.HiFi__Speaker__sink");
};
