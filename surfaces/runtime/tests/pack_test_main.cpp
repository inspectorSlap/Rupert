// Qt Quick Test host for surface-pack tests. It provides the same fixture objects as the
// simulator, so a pack is exercised through its real QML with a scripted transport.
#include <QQmlComponent>
#include <QQmlContext>
#include <QQmlEngine>
#include <QtQuickTest>
#include "../simulator/bridge.h"

class Setup : public QObject {
    Q_OBJECT
public slots:
    void qmlEngineAvailable(QQmlEngine *engine) {
        auto make = [engine](const char *url) {
            QQmlComponent component(engine, QUrl(QString::fromLatin1(url)));
            QObject *object = component.create();
            if (!object) qFatal("%s", qPrintable(component.errorString()));
            object->setParent(engine);
            return object;
        };
        QObject *model = make("qrc:/simulator/FakeTransport.qml");
        auto *context = engine->rootContext();
        context->setContextProperty("transportModel", model);
        auto *transport = new TransportBridge(model);
        context->setContextProperty("transport", transport);
        auto *registry = new CapabilitiesBridge(transport);
        QObject *comms = make("qrc:/simulator/FakeComms.qml"), *voice = make("qrc:/simulator/FakeVoice.qml"), *camera = make("qrc:/simulator/FakeCamera.qml");
        for (auto *one : {voice, camera}) one->setProperty("comms", QVariant::fromValue(comms));
        registry->setComms(comms);
        QObject *shop = make("qrc:/simulator/FakeGroceries.qml"), *house = make("qrc:/simulator/FakeHouse.qml");
        registry->setHousehold(shop, house);
        QObject *saving = make("qrc:/simulator/FakeSceneSave.qml");
        saving->setProperty("transport", QVariant::fromValue(model)); saving->setProperty("house", QVariant::fromValue(house));
        registry->setSceneSave(saving);
        context->setContextProperty("sceneSave", saving);
        QObject *recipes = make("qrc:/simulator/FakeRecipes.qml");
        registry->setRecipes(recipes);
        context->setContextProperty("recipeModel", recipes);
        context->setContextProperty("screenWake", make("qrc:/simulator/FakeWake.qml"));
        context->setContextProperty("shopModel", shop);
        context->setContextProperty("houseModel", house);
        context->setContextProperty("appearance", make("qrc:/simulator/FakeAppearance.qml"));
        context->setContextProperty("capabilities", registry);
        context->setContextProperty("family", comms);
        context->setContextProperty("voice", voice);
        context->setContextProperty("camera", camera);
        context->setContextProperty("screenBrightness", make("qrc:/simulator/FakeBrightness.qml"));
        context->setContextProperty("speaker", make("qrc:/simulator/FakeSpeaker.qml"));
        context->setContextProperty("surface", make("qrc:/simulator/FakeSurface.qml"));
        context->setContextProperty("panelWindow", make("qrc:/simulator/FakeWindow.qml"));
        context->setContextProperty("battery", make("qrc:/simulator/FakeBattery.qml"));
        context->setContextProperty("fixtures", make("qrc:/simulator/Fixtures.qml"));
        context->setContextProperty("networkMode", true);
        context->setContextProperty("restoredCache", false);
        context->setContextProperty("windowed", true);
    }
};

QUICK_TEST_MAIN_WITH_SETUP(surface_packs, Setup)
#include "pack_test_main.moc"
