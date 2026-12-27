#include "model.h"
#include "brightness.h"
#include "transport.h"
#include "window_state.h"
#include "tv_hold.h"
#include "screen_wake.h"
#include "battery.h"
#include "doorbell_alert.h"
#include "doorbell_call_sound.h"
#include "speaker.h"
#include "comms.h"
#include "voice_note.h"
#include "message_alert.h"
#include "photo_camera.h"
#include "appearance.h"
#include <QFileInfo>
#include "title_thumbs.h"
#include "unit_manifest.h"
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QCommandLineParser>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QTextStream>
#include <QTimer>
#include <QFile>
#include <QSaveFile>
#include <QQuickWindow>
#include <QElapsedTimer>
#include <QDir>
#include <QPointer>
#include <cstdio>
#include <cstring>
namespace {
// Every feature this runtime can advertise to its gateway, in the order the session passes
// them (unit_manifest.h; runtime/appliance/unit.py keeps the same table).
using unit_manifest::features;
// The option name in one argument ("--name", "-name", "--name=value"), or empty.
QString optionName(const QString &argument) {
    if (!argument.startsWith('-') || argument == "-" || argument == "--") return {};
    const auto bare = argument.mid(argument.startsWith("--") ? 2 : 1);
    return bare.left(bare.indexOf('='));
}
}
int main(int argc, char **argv) {
    // Installers ask the binary what it can advertise and which surface packs it carries before
    // writing a unit manifest. Answered before anything else, so it needs no display and
    // changes nothing.
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--features") == 0) {
            for (const auto &feature : features) std::printf("%s\n", feature.name);
            return 0;
        }
        // The unit manifest as this runtime reads it with --unit: three lines (surface, render,
        // features), as unit.py's `session` prints the first three; what was left out goes to
        // stderr. Exit 1 when the manifest is refused (the runtime would then use its flags).
        if (std::strcmp(argv[i], "--read-unit") == 0) {
            if (i + 1 >= argc) { std::fprintf(stderr, "--read-unit needs a file\n"); return 2; }
            UnitManifest unit;
            QString error;
            const bool ok = unit_manifest::read(QFile::decodeName(argv[i + 1]), unit_manifest::known(), unit, error);
            for (const auto &warning : std::as_const(unit.warnings)) std::fprintf(stderr, "unit.json: %s\n", qPrintable(warning));
            if (!ok) { std::fprintf(stderr, "unit: %s\n", qPrintable(error)); return 1; }
            std::printf("%s\n%s\n%s\n", qPrintable(unit.surface), qPrintable(unit.render), qPrintable(unit.features.join(' ')));
            return 0;
        }
        if (std::strcmp(argv[i], "--surfaces") == 0) {
            const QDir packs(":/surfaces");
            for (const auto &name : packs.entryList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name))
                if (QFile::exists(packs.filePath(name + "/Surface.qml")) && QFile::exists(packs.filePath(name + "/manifest.json")))
                    std::printf("%s\n", qPrintable(name));
            return 0;
        }
        // A pack is a folder with a Surface.qml and the manifest.json that registers it (the
        // same rule CMakeLists.txt uses for Main.qml's surfaces/packs.js).
        // "pack orientation", one per line: which way up each pack's screen is, from its
        // manifest.json (portrait when it names none). The unit manifest carries its pack's,
        // and the appliance session holds the panel there (runtime/appliance/unit.py).
        if (std::strcmp(argv[i], "--orientations") == 0) {
            const QDir packs(":/surfaces");
            for (const auto &name : packs.entryList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name)) {
                if (!QFile::exists(packs.filePath(name + "/Surface.qml"))) continue;
                QFile manifest(packs.filePath(name + "/manifest.json"));
                if (!manifest.exists()) continue;
                QString orientation = "portrait";
                if (manifest.open(QIODevice::ReadOnly)) {
                    const auto named = QJsonDocument::fromJson(manifest.readAll()).object().value("orientation");
                    if (named.isString()) orientation = named.toString();
                }
                std::printf("%s %s\n", qPrintable(name), qPrintable(orientation));
            }
            return 0;
        }
    }
    QGuiApplication app(argc, argv);
    app.setApplicationName("rupert-surface");
    QCommandLineParser args;
    args.setApplicationDescription("Bounded local Rupert Surface prototype");
    args.setSingleDashWordOptionMode(QCommandLineParser::ParseAsLongOptions);
    args.addHelpOption();
    args.addOption({"features", "Print the features this runtime can advertise, one per line, and exit"});
    args.addOption({"surfaces", "Print the surface packs bundled in this runtime, one per line, and exit"});
    args.addOption({"orientations", "Print each bundled pack and its screen orientation, one per line, and exit"});
    args.addOption({"transport-config", "Owner-only TLS gateway settings", "path"});
    args.addOption({"heartbeat", "Private runtime liveness file for appliance supervision", "path"});
    args.addOption({"interface", "Validated JSON definition", "path"});
    args.addOption({"prefer-cache", "Restore validated saved display before the startup definition"});
    args.addOption({"cache", "Atomic saved interface; used as fallback", "path"});
    args.addOption({"mock-gateway", "Local simulated response: accept, reject or drop", "mode"});
    args.addOption({"mock-update", "Apply a local demonstration label update after two seconds"});
    args.addOption({"patch", "Apply one bounded patch at startup", "path"});
    args.addOption({"windowed", "Desktop simulator window"});
    args.addOption({"surface", "Bundled surface pack to show; anything else shows the default", "id"});
    args.addOption({"unit", "The unit manifest (unit.json): surface, render and features from it instead of the flags; the flags are used if it is refused", "path"});
    args.addOption({"read-unit", "Print the unit manifest as --unit reads it (surface, render, features) and exit", "path"});
    for (const auto &feature : features) args.addOption({feature.name, feature.description});
    args.addOption({"quit-after-ms", "Bounded smoke test duration (1–300000)", "milliseconds"});
    // An option this runtime does not know (a feature named by a newer session or manifest) is
    // logged and ignored, so the surface still shows and advertises only what it knows. It
    // used to end the process, and the watchdog's restarts then fell back to the login.
    // Any other command-line error still ends it, as before.
    auto arguments = app.arguments();
    if (!args.parse(arguments)) {
        const auto unknown = args.unknownOptionNames();
        if (unknown.isEmpty()) {
            std::fprintf(stderr, "%s\n", qPrintable(args.errorText()));
            return 1;
        }
        for (const auto &name : unknown) qWarning("Ignoring unknown option --%s: this runtime does not know it", qPrintable(name));
        QStringList known{arguments.first()};
        for (qsizetype i = 1; i < arguments.size(); ++i) {
            if (arguments[i] == "--") { known += arguments.mid(i); break; }
            if (!unknown.contains(optionName(arguments[i]))) known.append(arguments[i]);
        }
        if (!args.parse(known)) {
            std::fprintf(stderr, "%s\n", qPrintable(args.errorText()));
            return 1;
        }
    }
    if (args.isSet("help")) args.showHelp(0);
    // Which pack and which features: the unit manifest when given and readable, else the flags.
    // session.sh passes both (the manifest it accepted, and the flags it made from it), so an
    // older runtime that does not know --unit still shows the same room.
    QString assignment = args.value("surface");
    QStringList wanted;
    for (const auto &feature : features) if (args.isSet(feature.name)) wanted.append(QString::fromLatin1(feature.name));
    QString unitSource = "flags";
    if (args.isSet("unit")) {
        UnitManifest unit;
        QString problem;
        const bool read = unit_manifest::read(args.value("unit"), unit_manifest::known(), unit, problem);
        for (const auto &warning : std::as_const(unit.warnings)) qWarning("unit.json: %s", qPrintable(warning));
        if (!read) {
            qWarning("unit.json refused (%s); using the flags", qPrintable(problem));
            unitSource = "flags-unit-refused";
        } else {
            // Flags that say something else are named and set aside: the manifest governs.
            if ((args.isSet("surface") && args.value("surface") != unit.surface) || (!wanted.isEmpty() && wanted != unit.features))
                qWarning("unit.json and the flags differ; the manifest governs");
            assignment = unit.surface;
            wanted = unit.features;
            unitSource = "manifest";
            // Software drawing, unless the session already chose a backend for Qt Quick.
            if (unit.render == "software" && qEnvironmentVariableIsEmpty("QT_QUICK_BACKEND"))
                QQuickWindow::setGraphicsApi(QSGRendererInterface::Software);
        }
    }
    QTextStream(stdout) << QJsonDocument(QJsonObject{{"event", "unit"}, {"from", unitSource}, {"surface", assignment},
        {"features", QJsonArray::fromStringList(wanted)}}).toJson(QJsonDocument::Compact) << Qt::endl;
    SurfaceModel surface(args.value("cache"));
    QString error;
    bool loaded = false;
    QString source = "interface";
    if (args.isSet("prefer-cache") && !args.value("cache").isEmpty()) {
        loaded = surface.load(args.value("cache"), error);
        if (loaded) source = "cache";
    }
    if (!loaded) loaded = !args.value("interface").isEmpty() && surface.load(args.value("interface"), error);
    if (!loaded && !args.value("cache").isEmpty()) {
        qWarning("Primary interface unavailable; trying validated cache");
        loaded = surface.load(args.value("cache"), error); source = "cache";
    }
    if (!loaded) { qCritical("No usable interface: %s", qPrintable(error)); return 2; }
    QObject::connect(&surface, &SurfaceModel::eventEmitted, [](const QJsonObject &event) {
        QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
    });
    if (args.isSet("mock-gateway")) {
        const auto mode = args.value("mock-gateway");
        if (mode != "accept" && mode != "reject" && mode != "drop") { qCritical("Invalid mock mode"); return 4; }
        surface.setMockGateway(mode);
    }
    if (args.isSet("patch")) {
        QFile patch(args.value("patch"));
        if (!patch.open(QIODevice::ReadOnly) || !surface.applyPatch(patch.read(16385), error)) {
            qCritical("Patch rejected: %s", qPrintable(error)); return 5;
        }
    }
    if (args.isSet("mock-update")) {
        QTimer::singleShot(2000, &surface, [&surface] {
            const auto id = surface.controls().first().toMap().value("id").toString();
            const QJsonObject patch{{"version", 1}, {"base", surface.fingerprint()},
                {"changes", QJsonArray{QJsonObject{{"id", id}, {"label", "Live update received from local mock. Try the controls below."}}}}};
            QString error;
            if (!surface.applyPatch(QJsonDocument(patch).toJson(), error)) qWarning("Mock update rejected: %s", qPrintable(error));
        });
    }
    SurfaceTransport transport(&surface);
    DoorbellAlert doorbellAlert;
    DoorbellCallSound doorbellCallSound;
    VoiceNote voice;
    MessageAlert messageAlert;
    PhotoCamera camera;
    if (args.isSet("transport-config")) {
        if (args.isSet("mock-gateway") || !transport.configure(args.value("transport-config"), error)) {
            qCritical("Transport configuration rejected"); return 6;
        }
        if (args.isSet("cache")) transport.setAddressMemory(QFileInfo(args.value("cache")).absolutePath() + "/gateway-address.json");
        QObject::connect(&transport, &SurfaceTransport::diagnostic, [](const QJsonObject &event) {
            QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
        });
        // Each feature is the capability of the same name (capabilities.h); the registry says
        // which are advertised, and in what order. doorbell-call is advertised only with the
        // doorbell.
        for (const auto &feature : features)
            if (!transport.capabilities()->enable(QString::fromLatin1(feature.name), wanted.contains(QString::fromLatin1(feature.name))))
                qWarning("Feature %s has no capability in this runtime", feature.name);
        if (wanted.contains("doorbell")) {
            // A ring wakes the screen and chimes even if the pack shows nothing for it.
            if (!doorbellAlert.prepare()) qWarning("Doorbell chime unavailable");
            QObject::connect(&doorbellAlert, &DoorbellAlert::diagnostic, [](const QJsonObject &event) {
                QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
            });
            QObject::connect(&transport, &SurfaceTransport::doorbellEvent, &doorbellAlert, &DoorbellAlert::event);
            // The call's sound and keeping the screen up are the runtime's, as the chime is.
            QObject::connect(&doorbellCallSound, &DoorbellCallSound::diagnostic, [](const QJsonObject &event) {
                QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
            });
            QObject::connect(&transport, &SurfaceTransport::doorbellCallLive, &doorbellCallSound, &DoorbellCallSound::setLive);
            QObject::connect(&transport, &SurfaceTransport::doorbellCallAudio, &doorbellCallSound, &DoorbellCallSound::play);
        }
        if (wanted.contains("comms")) {
            const auto say = [](const QJsonObject &event) { QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl; };
            if (!messageAlert.prepare()) qWarning("Message chime unavailable");
            messageAlert.setBusy([&voice] { return voice.state() == "starting" || voice.state() == "recording" || !voice.playing().isEmpty(); });
            QObject::connect(&messageAlert, &MessageAlert::diagnostic, say);
            QObject::connect(&voice, &VoiceNote::diagnostic, say);
            QObject::connect(transport.messages(), &CommsCapability::arrived, &messageAlert, &MessageAlert::arrived);
            QObject::connect(&camera, &PhotoCamera::diagnostic, say);
            camera.setSender([&transport](const QString &thread, const QByteArray &jpeg) { return transport.messages()->sendPhoto(thread, jpeg); });
            voice.setSender([&transport](const QString &thread, const QByteArray &pcm) { return transport.messages()->sendVoice(thread, pcm); });
        }
        transport.start();
    }
    ScreenBrightness screenBrightness;
    QQmlApplicationEngine engine;
    engine.rootContext()->setContextProperty("screenBrightness", &screenBrightness);
    engine.rootContext()->setContextProperty("surface", &surface);
    engine.rootContext()->setContextProperty("transport", &transport);
    // Every capability by name: capabilities.capability("tv") and so on (capabilities.h). The
    // registry owns its models; QML never takes them over.
    auto *registry = transport.capabilities();
    for (auto *capability : registry->all()) QQmlEngine::setObjectOwnership(capability, QQmlEngine::CppOwnership);
    engine.rootContext()->setContextProperty("capabilities", registry);
    // The pictures of the TV's titles (tv-titles-v1), `image://tv-title/<handle>`: checked bytes
    // from the transport, decoded as JPEG and held in memory only (title_thumbs.h). The engine
    // owns the provider; nothing is fetched, and without the feature it stays empty.
    {
        QPointer<TitleThumbs> thumbs = new TitleThumbs;
        engine.addImageProvider("tv-title", thumbs);
        transport.setTvTitleThumbStore({[thumbs](const QString &handle, const QByteArray &jpeg) { return thumbs && thumbs->put(handle, jpeg); },
                                        [thumbs](const QString &handle) { if (thumbs) thumbs->drop(handle); }});
        if (wanted.contains("tv-titles") && !QImageReader::supportedImageFormats().contains("jpeg"))
            qWarning("No JPEG reader in this Qt: the TV's titles show no pictures");
    }
    engine.rootContext()->setContextProperty("networkMode", args.isSet("transport-config"));
    engine.rootContext()->setContextProperty("restoredCache", source == "cache");
    engine.rootContext()->setContextProperty("windowed", args.isSet("windowed"));
    engine.rootContext()->setContextProperty("surfaceAssignment", assignment);
    WindowState panelWindow;
    engine.rootContext()->setContextProperty("panelWindow", &panelWindow);
    TvHold powerHold;
    QObject::connect(&powerHold, &TvHold::diagnostic, [](const QJsonObject &event) {
        QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
    });
    engine.rootContext()->setContextProperty("powerHold", &powerHold);
    ScreenWake screenWake;
    engine.rootContext()->setContextProperty("screenWake", &screenWake);
    SpeakerVolume speaker;
    QObject::connect(&speaker, &SpeakerVolume::diagnostic, [](const QJsonObject &event) {
        QTextStream(stdout) << QJsonDocument(event).toJson(QJsonDocument::Compact) << Qt::endl;
    });
    engine.rootContext()->setContextProperty("speaker", &speaker);
    // Light or dark, kept beside the saved interface.
    Appearance appearance(args.value("cache").isEmpty() ? QString() : QFileInfo(args.value("cache")).absoluteDir().filePath("appearance"));
    engine.rootContext()->setContextProperty("appearance", &appearance);
    engine.rootContext()->setContextProperty("voice", &voice);
    auto *pictures = new CameraPictures;                        // the engine owns it
    engine.addImageProvider("camera", pictures);
    camera.setPictures(pictures);
    engine.rootContext()->setContextProperty("camera", &camera);
    BatteryLevel battery;
    engine.rootContext()->setContextProperty("battery", &battery);
    if (auto *system = qobject_cast<SystemCapability *>(registry->find("system"))) system->attach(&screenBrightness, &battery, &panelWindow);
    engine.load(QUrl("qrc:/Main.qml"));
    if (engine.rootObjects().isEmpty()) return 3;
    if (auto *shown = qobject_cast<QWindow *>(engine.rootObjects().first())) panelWindow.attach(shown);
    // A GUI-thread heartbeat plus render progress distinguishes an event-loop hang
    // from a compositor/render stall. Never include display content or credentials.
    QTimer heartbeat;
    QTimer redraw;
    QElapsedTimer monotonic;
    monotonic.start();
    qint64 frames = 0;
    auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
    if (args.isSet("heartbeat")) {
        if (!window) return 7;
        QObject::connect(window, &QQuickWindow::frameSwapped, &app, [&frames] { ++frames; }, Qt::QueuedConnection);
        redraw.setInterval(2000);
        QObject::connect(&redraw, &QTimer::timeout, window, [window] { window->update(); });
        heartbeat.setInterval(2000);
        QObject::connect(&heartbeat, &QTimer::timeout, &app, [&] {
            QSaveFile file(args.value("heartbeat"));
            const auto bytes = QJsonDocument(QJsonObject{{"version", 1},
                {"pid", QCoreApplication::applicationPid()},
                {"monotonic_ms", monotonic.msecsSinceReference() + monotonic.elapsed()},
                {"frames", frames}, {"exposed", window->isExposed()}}).toJson(QJsonDocument::Compact);
            if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit())
                qWarning("Runtime heartbeat write failed");
        });
        redraw.start(); heartbeat.start();
    }
    QTextStream(stdout) << QJsonDocument(QJsonObject{{"event", "runtime_loaded"}, {"source", source}, {"transport", args.isSet("transport-config") ? "tls-gateway" : "local-only"}}).toJson(QJsonDocument::Compact) << Qt::endl;
    if (args.isSet("quit-after-ms")) {
        bool ok; int ms = args.value("quit-after-ms").toInt(&ok);
        if (!ok || ms < 1 || ms > 300000) return 4;
        QTimer::singleShot(ms, &app, &QCoreApplication::quit);
    }
    return app.exec();
}
