// The pictures of the TV's titles (title_thumbs.h): what the image provider takes, keeps and
// hands to QML. Software only: nothing here is evidence about a tablet's GPU.
#include <QtTest>
#include <QBuffer>
#include <QImage>
#include "title_thumbs.h"

class TitleThumbsTests : public QObject {
    Q_OBJECT
    static QByteArray encoded(int width, int height, const char *format = "JPEG") {
        QImage picture(width, height, QImage::Format_RGB32);
        picture.fill(QColor(40, 90, 140));
        QByteArray bytes;
        QBuffer buffer(&bytes);
        buffer.open(QIODevice::WriteOnly);
        picture.save(&buffer, format, 70);
        return bytes;
    }
private slots:
    void aJpegWithinTheBoundsIsKeptAndServed() {
        TitleThumbs thumbs;
        const auto poster = encoded(166, 250);
        QVERIFY(poster.startsWith(QByteArray::fromHex("ffd8ff")));
        QVERIFY(thumbs.put("Thumb0aaaaaaaaaaaa", poster));
        QCOMPARE(thumbs.held(), 1);
        QSize size;
        const auto whole = thumbs.requestImage("Thumb0aaaaaaaaaaaa", &size, QSize());
        QCOMPARE(whole.size(), QSize(166, 250)); QCOMPARE(size, QSize(166, 250));
        // Drawn at the size the page asks for; the size reported is still the picture's own.
        const auto row = thumbs.requestImage("Thumb0aaaaaaaaaaaa", &size, QSize(40, 60));
        QCOMPARE(row.size(), QSize(40, 60)); QCOMPARE(size, QSize(166, 250));
        // The bounds themselves: 16 and 640 a side.
        QVERIFY(thumbs.put("least", encoded(16, 16)));
        QVERIFY(thumbs.put("most", encoded(640, 360)));
        QCOMPARE(thumbs.held(), 3);
    }
    void anythingElseIsNoPicture() {
        TitleThumbs thumbs;
        // The contract's smallest "JPEG" (its first bytes and nothing to decode), cut-off bytes,
        // another format under a JPEG's name, another format, too small, too large, nothing.
        const auto poster = encoded(166, 250);
        const QList<QByteArray> refused{
            QByteArray::fromHex("ffd8ffdb0043") + QByteArray(64, '\x01') + QByteArray::fromHex("ffd9"),
            poster.left(poster.size() / 8), encoded(166, 250, "PNG"), QByteArray::fromHex("ffd8ff") + encoded(166, 250, "PNG"),
            encoded(15, 40), encoded(641, 100), encoded(100, 641), QByteArray(), QByteArray("https://images.example/p.jpg")};
        for (const auto &bytes : refused) QVERIFY2(!thumbs.put("Thumb0aaaaaaaaaaaa", bytes), bytes.left(12).toHex().constData());
        QCOMPARE(thumbs.held(), 0);
        QSize size(7, 7);
        QVERIFY(thumbs.requestImage("Thumb0aaaaaaaaaaaa", &size, QSize(40, 60)).isNull());
        QVERIFY(!size.isValid() || size.isEmpty());
    }
    void aDroppedPictureIsGoneAndAHandleIsOnlyAName() {
        TitleThumbs thumbs;
        QVERIFY(thumbs.put("one", encoded(166, 250)));
        QVERIFY(thumbs.put("two", encoded(256, 144)));
        thumbs.drop("one"); thumbs.drop("never-held");
        QCOMPARE(thumbs.held(), 1);
        QVERIFY(thumbs.requestImage("one", nullptr, QSize()).isNull());
        QCOMPARE(thumbs.requestImage("two", nullptr, QSize()).size(), QSize(256, 144));
        // A handle is looked up, never opened: a path or an address is just a name not held.
        for (const auto *id : {"/etc/hostname", "file:///etc/hostname", "https://images.example/p.jpg", "../two", ""})
            QVERIFY(thumbs.requestImage(id, nullptr, QSize()).isNull());
        // The same handle again replaces its picture.
        QVERIFY(thumbs.put("two", encoded(166, 250)));
        QCOMPARE(thumbs.held(), 1);
        QCOMPARE(thumbs.requestImage("two", nullptr, QSize()).size(), QSize(166, 250));
    }
};
QTEST_MAIN(TitleThumbsTests)
#include "title_thumbs_test.moc"
