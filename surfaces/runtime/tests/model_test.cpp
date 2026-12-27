#include "model.h"
#include <QTest>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QFile>
#include <QJsonDocument>
class ModelTest : public QObject {
    Q_OBJECT
    const QByteArray valid = R"({"version":1,"title":"Room","controls":[{"id":"lamp","type":"toggle","label":"Lamp","value":false},{"id":"dim","type":"slider","label":"Dim","value":40},{"id":"go","type":"button","label":"Go"}]})";
private slots:
    void rejectInvalid_data() {
        QTest::addColumn<QByteArray>("input");
        QTest::newRow("malformed") << QByteArray("{");
        QTest::newRow("oversize") << QByteArray(65537, ' ');
        QTest::newRow("version") << QByteArray(valid).replace("\"version\":1", "\"version\":2");
        QTest::newRow("code") << QByteArray(valid).replace("\"title\":", "\"qml\":\"evil\",\"title\":");
        QTest::newRow("duplicate") << QByteArray(valid).replace("\"id\":\"dim\"", "\"id\":\"lamp\"");
        QTest::newRow("range") << QByteArray(valid).replace("\"value\":40", "\"value\":101");
        QTest::newRow("type") << QByteArray(valid).replace("\"value\":false", "\"value\":\"false\"");
        QTest::newRow("unknown-widget") << QByteArray(valid).replace("\"button\"", "\"webview\"");
    }
    void rejectInvalid() {
        QFETCH(QByteArray, input);
        SurfaceModel m; QString error;
        QVERIFY(m.accept(valid, error));
        QVERIFY(!m.accept(input, error)); QVERIFY(!error.isEmpty()); QCOMPARE(m.title(), QString("Room"));
    }
    void anUnchangedSnapshotDoesNotRewriteTheCache() {
        // The gateway resends the interface every 60 s; each used to rewrite and sync it.
        QTemporaryDir dir; QString error; const auto path = dir.filePath("cache.json");
        auto contents = [&] { QFile f(path); return f.open(QIODevice::ReadOnly) ? f.readAll() : QByteArray(); };
        auto mark = [&] { QFile f(path); QVERIFY(f.open(QIODevice::WriteOnly)); f.write("marker"); };
        SurfaceModel m(path); QSignalSpy changes(&m, &SurfaceModel::changed);
        QVERIFY(m.accept(valid, error)); QVERIFY(contents().startsWith("{"));
        mark();
        QVERIFY(m.accept(valid, error)); QCOMPARE(contents(), QByteArray("marker"));     // not written
        QCOMPARE(changes.count(), 2);                                                     // still announced
        QVERIFY(m.accept(QByteArray(valid).replace("\"Room\"", "\"Den\""), error));
        QVERIFY(contents().contains("Den")); QCOMPARE(m.title(), QString("Den"));         // a change is
        QFile::remove(path);
        QVERIFY(m.accept(QByteArray(valid).replace("\"Room\"", "\"Den\""), error));
        QVERIFY(contents().contains("Den"));                                              // a lost file is
    }
    void savedInteraction() {
        QTemporaryDir dir; QString error; const auto path = dir.filePath("cache.json");
        SurfaceModel m(path); QVERIFY(m.accept(valid, error));
        QSignalSpy events(&m, &SurfaceModel::eventEmitted);
        m.interact("lamp", true); m.interact("dim", 75.0); m.interact("go", true);
        QCOMPARE(events.count(), 3);
        m.interact("dim", 101.0); m.interact("dim", "50"); m.interact("missing", true); m.interact("lamp", 1);
        QCOMPARE(events.count(), 3);
        SurfaceModel restored; QVERIFY(restored.load(path, error));
        QCOMPARE(restored.controls()[0].toMap()["value"].toBool(), true);
        QCOMPARE(restored.controls()[1].toMap()["value"].toDouble(), 75.0);
        QVERIFY(!m.accept("{}", error));
        QVERIFY(restored.load(path, error)); QCOMPARE(restored.title(), QString("Room"));
    }
    void interactionSaveFailure() {
        QTemporaryDir dir; QString error;
        const auto path = dir.filePath("state/cache.json");
        QVERIFY(QDir().mkpath(dir.filePath("state")));
        SurfaceModel m(path); QVERIFY(m.accept(valid, error));
        QVERIFY(QDir(dir.filePath("state")).removeRecursively());
        QSignalSpy events(&m, &SurfaceModel::eventEmitted);
        m.interact("lamp", true);
        QCOMPARE(events.count(), 0);
        QCOMPARE(m.controls()[0].toMap()["value"].toBool(), false);
        QVERIFY(m.feedback().startsWith("Cannot commit"));
    }
    void patchesAreAtomic() {
        QTemporaryDir dir; QString error;
        SurfaceModel m(dir.filePath("cache.json")); QVERIFY(m.accept(valid, error));
        const auto base = m.fingerprint();
        auto patch = QJsonObject{{"version", 1}, {"base", base}, {"changes", QJsonArray{
            QJsonObject{{"id", "lamp"}, {"label", "Desk lamp"}},
            QJsonObject{{"id", "dim"}, {"value", 67}}}}};
        QVERIFY(m.applyPatch(QJsonDocument(patch).toJson(), error));
        QCOMPARE(m.controls()[0].toMap()["label"].toString(), QString("Desk lamp"));
        QCOMPARE(m.controls()[1].toMap()["value"].toInt(), 67);
        const auto committed = m.fingerprint();
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error)); // stale/replay
        patch["base"] = committed;
        patch["changes"] = QJsonArray{QJsonObject{{"id", "lamp"}, {"label", "Must not apply"}}, QJsonObject{{"id", "dim"}, {"value", 999}}};
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
        QCOMPARE(m.fingerprint(), committed);
        SurfaceModel disk; QVERIFY(disk.load(dir.filePath("cache.json"), error)); QCOMPARE(disk.fingerprint(), committed);
        patch["changes"] = QJsonArray{QJsonObject{{"id", "go"}, {"qml", "bad"}}};
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
        patch["changes"] = QJsonArray{QJsonObject{{"id", "absent"}, {"label", "bad"}}};
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
        patch["changes"] = QJsonArray{QJsonObject{{"id", "go"}, {"label", "A"}}, QJsonObject{{"id", "go"}, {"label", "B"}}};
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
        QVERIFY(!m.applyPatch(QByteArray(16385, ' '), error));
        QCOMPARE(m.fingerprint(), committed);
    }
    void mockResults_data() {
        QTest::addColumn<QString>("mode"); QTest::addColumn<QString>("result");
        QTest::newRow("accept") << QString("accept") << QString("accepted");
        QTest::newRow("reject") << QString("reject") << QString("rejected");
        QTest::newRow("drop") << QString("drop") << QString("timed-out");
    }
    void mockResults() {
        QFETCH(QString, mode); QFETCH(QString, result);
        SurfaceModel m; QString error; QVERIFY(m.accept(valid, error));
        QSignalSpy events(&m, &SurfaceModel::eventEmitted);
        m.setMockGateway(mode, 5, 20); m.interact("go", true);
        QVERIFY(m.delivery().contains("pending"));
        QTRY_COMPARE(events.count(), 2);
        QCOMPARE(events[1][0].value<QJsonObject>().value("outcome").toString(), result);
        QTest::qWait(30); QCOMPARE(events.count(), 2);
        QVERIFY(m.delivery().contains("Mock " + result));
    }
    void lateMockResponse() {
        SurfaceModel m; QString error; QVERIFY(m.accept(valid, error));
        QSignalSpy events(&m, &SurfaceModel::eventEmitted);
        m.setMockGateway("accept", 60, 5); m.interact("go", true);
        QTRY_COMPARE(events.count(), 2);
        QCOMPARE(events[1][0].value<QJsonObject>().value("outcome").toString(), QString("timed-out"));
        QTest::qWait(80); QCOMPARE(events.count(), 2);
        QVERIFY(m.delivery().contains("timed-out"));
    }
    void pendingBoundAndStaleBase() {
        SurfaceModel m; QString error; QVERIFY(m.accept(valid, error));
        const auto base = m.fingerprint();
        m.setMockGateway("drop", 10, 10);
        QSignalSpy events(&m, &SurfaceModel::eventEmitted);
        for (int i = 0; i < 33; ++i) m.interact("go", true);
        QCOMPARE(events.count(), 32);
        QVERIFY(m.feedback().contains("busy"));
        auto patch = QJsonObject{{"version", 1}, {"base", base}, {"changes", QJsonArray{QJsonObject{{"id", "go"}, {"label", "Updated"}}}}};
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
        QTRY_COMPARE(events.count(), 64);
        QVERIFY(m.delivery().contains("event 32"));
        QVERIFY(m.applyPatch(QJsonDocument(patch).toJson(), error));
        m.setMockGateway("");
        patch["base"] = m.fingerprint(); m.interact("lamp", true);
        QVERIFY(!m.applyPatch(QJsonDocument(patch).toJson(), error));
    }
    void failedSaveDoesNotAccept() {
        QTemporaryDir dir; SurfaceModel m(dir.filePath("absent/cache.json")); QString error;
        QVERIFY(!m.accept(valid, error)); QVERIFY(m.controls().isEmpty());
    }
};
QTEST_GUILESS_MAIN(ModelTest)
#include "model_test.moc"
