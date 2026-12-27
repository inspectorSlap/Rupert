#include <QtTest>
#include "photo_camera.h"
// The camera's view, shutter and sending, with a stand-in for `cam` that writes coloured frames.
class CameraTests : public QObject {
    Q_OBJECT
    QTemporaryDir dir;
    QString script(const char *name, const QByteArray &body) {
        QFile f(dir.filePath(name)); if (!f.open(QIODevice::WriteOnly)) return {};
        f.write("#!/bin/sh\n" + body); f.close(); f.setPermissions(QFile::ReadOwner | QFile::WriteOwner | QFile::ExeOwner); return f.fileName();
    }
    // A frame: left half red, right half green (as the sensor has it, on its side), rows padded by 64 bytes.
    void frameFile() {
        QByteArray row(PhotoCamera::wide * 4 + 64, '\0');
        for (int x = 0; x < PhotoCamera::wide; ++x) { row[4 * x] = char(x < PhotoCamera::wide / 2 ? 200 : 40); row[4 * x + 1] = char(x < PhotoCamera::wide / 2 ? 40 : 200); row[4 * x + 2] = char(120); }
        QFile f(dir.filePath("frame")); QVERIFY(f.open(QIODevice::WriteOnly)); for (int y = 0; y < PhotoCamera::high; ++y) f.write(row);
    }
private slots:
    void initTestCase() { frameFile(); }
    void onlyWhereItWasTried() { PhotoCamera c; QVERIFY(!c.available()); }
    void theViewIsWhatIsTakenAndOnlySendSendsIt() {
        CameraPictures pictures; PhotoCamera c; c.setPictures(&pictures); c.directory = dir.path();
        // "$1" is the word "camera", then the directory, which camera, and the size.
        c.program = script("cam.sh", "d=$2; echo \"$3 $4 $5\" >> " + dir.path().toUtf8() + "/opened; trap 'echo off >> " + dir.path().toUtf8() + "/opened; exit 0' TERM\n"
            "i=100; while [ -d \"$d\" ]; do cp " + dir.path().toUtf8() + "/frame \"$d/f-cam-$i.bin\" 2>/dev/null; i=$((i+1)); ls \"$d\"/f-*.bin 2>/dev/null | sort | head -n 3 | [ $i -gt 108 ] && rm -f \"$d/f-cam-$((i-5)).bin\"; sleep 0.05; done\n");
        c.arguments = {};
        QList<QPair<QString, QByteArray>> handed; QString answer = "id-1"; c.setSender([&](const QString &t, const QByteArray &b) { handed.append({t, b}); return answer; });
        auto opened = [&] { QFile f(dir.filePath("opened")); return f.open(QIODevice::ReadOnly) ? f.readAll() : QByteArray(); };
        c.take(); QCOMPARE(c.state(), QString("off")); QCOMPARE(c.send("family"), QString());
        QVERIFY(c.start()); QCOMPARE(c.state(), QString("starting")); QTRY_COMPARE(c.state(), QString("live")); QCOMPARE(c.side(), QString("front"));
        QTRY_COMPARE(opened().left(12), QByteArray("2 2048 1536\n"));
        // Turned upright (the sensor's left is the top), small, and as in a mirror.
        QSize size; auto view = pictures.requestImage("view/1", &size, {}); QCOMPARE(size, QSize(384, 512)); QVERIFY(qRed(view.pixel(190, 20)) > 120 && qGreen(view.pixel(190, 500)) > 120);
        c.flip(); QCOMPARE(c.side(), QString("back")); QTRY_COMPARE(c.state(), QString("live")); QTRY_VERIFY(opened().contains("1 2048 1536\n"));
        c.take(); QCOMPARE(c.state(), QString("taken")); QCOMPARE(c.taken().left(21), QString("image://camera/taken/")); QTRY_VERIFY(opened().trimmed().endsWith("off"));
        QCOMPARE(QDir(dir.path()).entryList({"rupert-camera-*"}, QDir::Dirs).size(), 0);          // no frame is left
        QVERIFY(handed.isEmpty()); answer = ""; QCOMPARE(c.send("family"), QString()); QCOMPARE(c.state(), QString("taken"));
        answer = "id-1"; QCOMPARE(c.send("family"), QString("id-1")); QCOMPARE(c.state(), QString("off"));
        const auto sent = QImage::fromData(handed.last().second, "JPG"); QCOMPARE(sent.size(), QSize(1200, 1600)); QVERIFY(qRed(sent.pixel(600, 100)) > 120 && qGreen(sent.pixel(600, 1500)) > 120);
        QVERIFY(pictures.requestImage("taken/1", nullptr, {}).isNull()); QCOMPARE(c.send("family"), QString());
        QVERIFY(c.start()); QTRY_COMPARE(c.state(), QString("live")); c.cancel(); QCOMPARE(c.state(), QString("off")); QTRY_COMPARE(c.tool.state(), QProcess::NotRunning);
    }
    void oneThatDoesNotOpenSaysSo() {
        PhotoCamera c; c.directory = dir.path(); c.arguments = {};
        c.program = script("no.sh", "exit 1\n"); QVERIFY(c.start()); QTRY_COMPARE(c.state(), QString("failed"));
        c.program = dir.filePath("none"); QVERIFY(c.start()); QTRY_COMPARE(c.state(), QString("failed"));
        // Something that is not a frame is never shown.
        c.program = script("bad.sh", "for i in 1 2 3; do echo x > \"$2/f-$i.bin\"; done; exec sleep 5\n"); QVERIFY(c.start()); QTest::qWait(400); QCOMPARE(c.state(), QString("starting")); c.cancel();
    }
};
QTEST_MAIN(CameraTests)
#include "photo_camera_test.moc"
