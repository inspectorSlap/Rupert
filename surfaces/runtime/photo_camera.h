#pragma once
#include <QBuffer>
#include <QDir>
#include <QFile>
#include <QImage>
#include <QJsonObject>
#include <QMutex>
#include <QObject>
#include <QPointer>
#include <QProcess>
#include <QQuickImageProvider>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QTimer>
#include <functional>

// The tablet's cameras, for a picture in a message. On only between a person's tap on PHOTO and the
// picture, Cancel, or two minutes; nothing is kept on the disk, and nothing leaves this class but the
// one picture a person has seen and sent.
//
//   available  the tablet has the tool and its cameras were tried on it (`marker` exists)
//   state      off | starting | live | taking | taken | failed
//   frame      image://camera/view/<n>: the newest view, small; the front one mirrored, as in a mirror
//   taken      image://camera/taken/<n>: the picture as it will be sent, not mirrored
//
// The view and the picture are the same thing: libcamera's own tool (`cam`) writes full-size frames
// into memory (the session's runtime directory), the newest one is shown small, and the shutter
// keeps it. `sh` runs it and keeps only the newest frames (12 MB each); it stops the camera by itself
// when this runtime is gone or stuck.
class CameraPictures : public QQuickImageProvider {
public:
    CameraPictures() : QQuickImageProvider(QQuickImageProvider::Image) {}
    void set(bool taken, const QImage &p) { QMutexLocker lock(&mutex); (taken ? kept : view) = p; }
    QImage requestImage(const QString &id, QSize *size, const QSize &) override {
        QMutexLocker lock(&mutex);
        const auto &p = id.startsWith(QLatin1String("taken/")) ? kept : view;
        if (size) *size = p.size();
        return p;
    }
private:
    QMutex mutex;
    QImage view, kept;
};
class PhotoCamera : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool available READ available CONSTANT)
    Q_PROPERTY(QString state READ state NOTIFY changed)
    Q_PROPERTY(QString side READ side NOTIFY changed)
    Q_PROPERTY(QString frame READ frame NOTIFY frameChanged)
    Q_PROPERTY(QString taken READ taken NOTIFY changed)
public:
    static constexpr int wide = 2048, high = 1536, step = 4, longest = 1600, onMostMs = 120000, openMostMs = 12000;
    explicit PhotoCamera(QObject *parent = nullptr) : QObject(parent) {
        tool.setStandardOutputFile(QProcess::nullDevice()); tool.setStandardErrorFile(QProcess::nullDevice());
        looking.setInterval(90);
        connect(&looking, &QTimer::timeout, this, &PhotoCamera::look);
        limit.setSingleShot(true);
        connect(&limit, &QTimer::timeout, this, [this] { const bool opened = at != QLatin1String("starting"); close(); set(opened ? QStringLiteral("off") : QStringLiteral("failed")); });
        connect(&tool, &QProcess::finished, this, [this] { if (looking.isActive()) { close(); set(QStringLiteral("failed")); } });
        connect(&tool, &QProcess::errorOccurred, this, [this](QProcess::ProcessError e) { if (e == QProcess::FailedToStart) { close(); set(QStringLiteral("failed")); } });
    }
    ~PhotoCamera() override { QObject::disconnect(&tool, nullptr, this, nullptr); close(); tool.waitForFinished(1500); }
    bool available() const { return !QStandardPaths::findExecutable(QStringLiteral("cam")).isEmpty() && QFile::exists(marker); }
    QString state() const { return at; }
    QString side() const { return front ? QStringLiteral("front") : QStringLiteral("back"); }
    QString frame() const { return number ? QStringLiteral("image://camera/view/%1").arg(number) : QString(); }
    QString taken() const { return at == QLatin1String("taken") ? QStringLiteral("image://camera/taken/%1").arg(number) : QString(); }
    // Owned by the QML engine once it is given to it.
    void setPictures(CameraPictures *p) { pictures = p; }
    void setSender(const std::function<QString(const QString &thread, const QByteArray &jpeg)> &f) { sender = f; }

    Q_INVOKABLE bool start() {
        close(); jpeg.clear();
        if (tool.state() != QProcess::NotRunning && !tool.waitForFinished(1500)) { tool.kill(); tool.waitForFinished(500); }
        const auto base = directory.isEmpty() ? QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation) : directory;
        dir.reset(new QTemporaryDir((base.isEmpty() ? QDir::tempPath() : base) + "/rupert-camera-XXXXXX"));
        if (!dir->isValid()) { set(QStringLiteral("failed")); return false; }
        set(QStringLiteral("starting")); limit.start(openMostMs); looking.start();
        tool.start(program, arguments + QStringList{QStringLiteral("camera"), dir->path(), front ? QStringLiteral("2") : QStringLiteral("1"), QString::number(wide), QString::number(high), QStringLiteral("f-#.bin")});
        return true;
    }
    Q_INVOKABLE void flip() { if (at != QLatin1String("live")) return; front = !front; start(); }
    Q_INVOKABLE void take() {
        if (at != QLatin1String("live")) return;
        const auto file = newest();
        const QImage whole = file.isEmpty() ? QImage() : read(file, 1);
        if (whole.isNull()) return;
        set(QStringLiteral("taking"));
        close();
        const QImage picture = upright(whole, false).scaled(longest, longest, Qt::KeepAspectRatio, Qt::SmoothTransformation);
        QBuffer out(&jpeg); out.open(QIODevice::WriteOnly);
        if (!picture.save(&out, "JPG", 86)) { jpeg.clear(); set(QStringLiteral("failed")); return; }
        if (pictures) pictures->set(true, picture);
        ++number;
        emit diagnostic({{"event","camera"},{"stage","taken"},{"side",side()},{"bytes",int(jpeg.size())}});
        set(QStringLiteral("taken"));
    }
    Q_INVOKABLE void cancel() { close(); forget(); set(QStringLiteral("off")); }
    Q_INVOKABLE QString send(const QString &thread) {
        if (at != QLatin1String("taken") || !sender) return {};
        const auto id = sender(thread, jpeg);
        if (!id.isEmpty()) cancel();
        return id;
    }
signals:
    void changed();
    void frameChanged();
    void diagnostic(const QJsonObject &event);
private:
    friend class CameraTests;
    void set(const QString &next) { if (at != next) { at = next; emit changed(); } }
    void forget() { jpeg.clear(); if (pictures) { pictures->set(true, {}); pictures->set(false, {}); } }
    void close() {
        looking.stop(); limit.stop(); gains[0] = gains[1] = gains[2] = 1;
        if (tool.state() != QProcess::NotRunning) tool.terminate();
        dir.reset();                                           // and every frame with it
    }
    // The newest frame that is whole: the one before the one being written.
    QString newest() const {
        if (!dir) return {};
        const auto files = QDir(dir->path()).entryList({QStringLiteral("*.bin")}, QDir::Files, QDir::Name);
        return files.size() < 2 ? QString() : dir->filePath(files.at(files.size() - 2));
    }
    void look() {
        const auto file = newest();
        if (file.isEmpty() || file == shown) return;
        shown = file;
        const QImage small = read(file, step);
        if (small.isNull()) return;
        if (pictures) pictures->set(false, upright(small, front));
        ++number; emit frameChanged();
        if (at == QLatin1String("starting")) { limit.start(onMostMs); set(QStringLiteral("live")); emit diagnostic({{"event","camera"},{"stage","live"},{"side",side()}}); }
    }
    // Four bytes a pixel, red first; rows may be padded. Every `every`th pixel of every `every`th row.
    // The sensor's picture is cool: each view moves the colours towards even (a grey world), a little at
    // a time and never far, and the picture gets what the view had.
    QImage read(const QString &path, int every) {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly) || f.size() < qint64(wide) * high * 4 || f.size() % high) return {};
        const uchar *from = f.map(0, f.size());
        if (!from) return {};
        const qsizetype stride = f.size() / high;
        QImage out(wide / every, high / every, QImage::Format_RGB32);
        double sum[3] = {0, 0, 0};
        for (int y = 0; y < out.height(); ++y) {
            const uchar *row = from + stride * y * every;
            auto *to = reinterpret_cast<QRgb *>(out.scanLine(y));
            for (int x = 0; x < out.width(); ++x) {
                const uchar *p = row + qsizetype(x) * every * 4;
                if (every > 1) { sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2]; }
                to[x] = qRgb(qMin(255, int(p[0] * gains[0])), qMin(255, int(p[1] * gains[1])), qMin(255, int(p[2] * gains[2])));
            }
        }
        if (every > 1 && sum[0] > 0 && sum[1] > 0 && sum[2] > 0) {
            for (int c : {0, 2}) gains[c] += 0.2 * (qBound(0.75, 1 + 0.7 * (sum[1] / sum[c] - 1), 1.5) - gains[c]);
        }
        return out;
    }
    QImage upright(const QImage &p, bool mirror) const {
        const auto turned = p.transformed(QTransform().rotate(front ? frontTurn : backTurn));
        return mirror ? turned.transformed(QTransform().scale(-1, 1)) : turned;
    }
    QString at = QStringLiteral("off"), shown;
    bool front = true;
    int number = 0;
    // The front one was seen a quarter turn off on 2026-12-13; the back one has not been tried.
    int frontTurn = 90, backTurn = 90;
    double gains[3] = {1, 1, 1};
    QByteArray jpeg;
    CameraPictures *pictures = nullptr;
    std::function<QString(const QString &, const QByteArray &)> sender;
    QScopedPointer<QTemporaryDir> dir;
    QProcess tool;
    QTimer looking, limit;
    // Fixed. Private, and only the tests (a friend) point them elsewhere.
    QString marker = QStringLiteral("/etc/rupert-surface/camera-tried");
    QString directory;
    QString program = QStringLiteral("sh");
    QStringList arguments{QStringLiteral("-c"), QStringLiteral(R"SH(
d=$1; runtime=$PPID; cd "$d" || exit 1
timeout 130 cam -c "$2" -s role=still,width="$3",height="$4" --capture --file="$d/$5" &
cam=$!
trap 'kill "$cam"' TERM INT HUP
while kill -0 "$cam" 2>/dev/null; do
  [ -d "$d" ] && kill -0 "$runtime" 2>/dev/null || { kill "$cam"; break; }
  ls "$d"/f-*.bin 2>/dev/null | sort | head -n -3 | xargs -r rm -f
  sleep 0.1
done
wait "$cam"; rm -rf "$d"
)SH")};
};
