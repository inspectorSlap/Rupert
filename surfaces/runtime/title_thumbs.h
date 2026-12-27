#pragma once
#include <QBuffer>
#include <QHash>
#include <QImage>
#include <QImageReader>
#include <QMutex>
#include <QMutexLocker>
#include <QQuickImageProvider>

// The pictures of the TV's titles (tv-titles-v1): `image://tv-title/<handle>`.
//
// A picture reaches the tablet as one bounded frame from its own gateway (tv_title_thumb: a JPEG
// of at most 24 KiB that the gateway fetched, checked and rewrote). The transport checks the
// frame and hands the bytes here (SurfaceTransport::setTvTitleThumbStore); they are decoded
// once, as a JPEG and nothing else, and kept in memory only, at most as many as the transport
// holds (SurfaceTransport::titleThumbsHeldMost: one search's results and the recents). Nothing is fetched: this provider knows no address, and a handle it does not hold
// is an empty picture. Never written to disk: a saved picture would be a record of what was
// searched.
class TitleThumbs : public QQuickImageProvider {
public:
    // The gateway takes a poster of at most 640 px a side; anything larger is not a thumbnail.
    static constexpr int sideMost = 640, sideLeast = 16;
    TitleThumbs() : QQuickImageProvider(QQuickImageProvider::Image) {}
    // False: not a JPEG that decodes to a picture within the bounds. Nothing is kept then.
    bool put(const QString &handle, const QByteArray &jpeg) {
        QBuffer buffer;
        buffer.setData(jpeg);
        if (!buffer.open(QIODevice::ReadOnly)) return false;
        QImageReader reader(&buffer, "jpeg");            // the format is named: nothing else is tried
        const QSize size = reader.size();
        if (!size.isValid() || size.width() < sideLeast || size.height() < sideLeast || size.width() > sideMost || size.height() > sideMost) return false;
        const QImage picture = reader.read();
        if (picture.isNull()) return false;
        QMutexLocker lock(&mutex);
        pictures.insert(handle, picture);
        return true;
    }
    void drop(const QString &handle) { QMutexLocker lock(&mutex); pictures.remove(handle); }
    int held() const { QMutexLocker lock(&mutex); return int(pictures.size()); }
    QImage requestImage(const QString &id, QSize *size, const QSize &requested) override {
        QImage picture;
        { QMutexLocker lock(&mutex); picture = pictures.value(id); }
        if (size) *size = picture.size();
        if (!picture.isNull() && requested.isValid() && requested.width() > 0 && requested.height() > 0)
            picture = picture.scaled(requested, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
        return picture;
    }
private:
    mutable QMutex mutex;
    QHash<QString, QImage> pictures;
};
