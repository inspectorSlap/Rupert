// Desktop simulator for surface packs. It loads the same Main.qml and packs as the device
// binary, but every backend object is a QML fixture: no gateway, no TLS, no device files.
// Built only with -DSURFACE_SIMULATOR=ON. Never deploy this binary.
#include <algorithm>
#include <QCommandLineParser>
#include <QDateTime>
#include <QDir>
#include <QGuiApplication>
#include <QImage>
#include <QMap>
#include <QQmlApplicationEngine>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQuickItem>
#include <QQuickWindow>
#include <QTimer>
#include <cstdio>
#include "bridge.h"

// An item by its objectName anywhere under `item` on screen: a Repeater's delegates are visual
// children only, so QObject::findChild does not reach them.
static QQuickItem *shown(QQuickItem *item, const QString &name) {
    if (!item) return nullptr;
    if (item->objectName() == name) return item;
    const auto children = item->childItems();
    for (auto *child : children) if (auto *found = shown(child, name)) return found;
    return nullptr;
}

static QObject *make(QQmlEngine &engine, const char *url, const QVariantMap &props = {}) {
    QQmlComponent component(&engine, QUrl(QString::fromLatin1(url)));
    QObject *object = component.createWithInitialProperties(props);
    if (!object) qCritical().noquote() << component.errorString();
    return object;
}

int main(int argc, char **argv) {
    QGuiApplication app(argc, argv);
    app.setApplicationName("surface-simulator");
    QCommandLineParser args;
    args.setApplicationDescription("Rupert Surface pack simulator (fixtures only)");
    args.addHelpOption();
    args.addOption({"surface", "Bundled pack id (required): twolamps, seasonal, manylights, household, bedroom, familyroom, kitchen, legacy, or another pack of the build", "id"});
    args.addOption({"room", "The room whose names the simulated home reports (default: the --surface id, or the invented house's den, studio or greatroom for twolamps, seasonal or manylights; needed with legacy)", "id"});
    args.addOption({"no-room-names", "A room of the invented house on a gateway that does not tell the room's names (room-names-v1)"});
    args.addOption({"state", "normal, pending, unconfirmed, connecting, offline or unavailable; for the kitchen also notsent", "name", "normal"});
    args.addOption({"caps", "real = what the tablet has today; all = every agreed binding and mock too", "set", "all"});
    args.addOption({"phase", "Panel phase: awake, dim, off or unknown", "phase", "awake"});
    args.addOption({"tab", "Open on this tab", "name"});
    args.addOption({"tone-open", "Open the Lights tab with the tone swatches showing"});
    args.addOption({"mode-open", "Kitchen: open the Lights tab with the ceiling's mode choice showing"});
    args.addOption({"lamps", "Which lamps start on: left (default), both or none; the kitchen: none, adjusted (Dinner, then the Counter raised) or anything else (Cooking)", "set", "left"});
    args.addOption({"level", "Level the lamps report, 1 to 100", "percent", "70"});
    args.addOption({"command", "The command the pending and unconfirmed states open with: light (default), room, or for the kitchen scene", "kind", "light"});
    args.addOption({"time", "Fixed clock, ISO 8601 local time; 'unset' simulates an unset clock", "iso"});
    args.addOption({"no-brightness", "Simulate unavailable screen brightness"});
    args.addOption({"no-speaker", "Simulate a sound service that does not answer"});
    args.addOption({"battery", "Battery level 0-100, or 'none' for a tablet that reports no level", "percent", "82"});
    args.addOption({"charging", "The battery reports current flowing in"});
    args.addOption({"no-wake-cover", "Show the state as it is once the wake screen has given way"});
    args.addOption({"wake-limit-ms", "How long the wake screen may cover a link that stays down (default: the device's ten seconds)", "milliseconds", "0"});
    args.addOption({"drop-after-ms", "The gateway session is lost after this long, as on a dropped link", "milliseconds"});
    args.addOption({"connect-after-ms", "With --state connecting or offline: the gateway session arrives after this long", "milliseconds"});
    args.addOption({"tv", "TV as: first (the first keys to be qualified, power and mute state as this TV reports them) or extra (adds playback, channel and input)", "set"});
    args.addOption({"doorbell", "A doorbell event shortly after start: ring or person (needs --caps all)", "kind"});
    args.addOption({"doorbell-clip", "Its clip: waiting (none yet, the default), loading, ready (the fixture GIF) or none", "state", "waiting"});
    args.addOption({"doorbell-ago-s", "How many seconds before now the event happened", "seconds", "0"});
    args.addOption({"doorbell-call", "With --doorbell ring: Answer, then the call as: connecting, live (with the fixture picture), sound (live, no picture yet) or failed", "state"});
    args.addOption({"doorbell-call-seconds", "The call's m:ss, fixed (renders)", "seconds", "0"});
    args.addOption({"doorbell-call-reason", "With --doorbell-call failed: busy, unavailable, refused, timeout or error", "reason", "timeout"});
    args.addOption({"tv-text", "With --caps all: the tablet advertises typing into the TV (tv-text-v1), and the gateway reports this when the keyboard opens: open, ready (the TV says its text box is up), nobox (it says it closed it), connecting, pairing, refused or unavailable", "link"});
    args.addOption({"tv-text-outcome", "With --tv-text: every text request's answer: sent (default), unknown, not-sent, refused, or none (never answered)", "outcome", "sent"});
    args.addOption({"tv-keyboard", "With --tv-text: raise the keyboard at start as the KEYBOARD key does (open), or raise it and lower it again (hidden)", "how"});
    args.addOption({"tv-type", "With --tv-keyboard: type this, a key at a time", "text"});
    args.addOption({"tv-send", "With --tv-keyboard: then press SEND"});
    args.addOption({"tv-titles", "With --caps all: the tablet advertises the TV's titles (tv-titles-v1) to a gateway whose room has them: the SEARCH page, with the simulator's invented titles"});
    args.addOption({"titles-tab", "With --tv-titles: the Search page's tab at start: search (default) or recents", "tab", "search"});
    args.addOption({"titles-type", "With --tv-titles: type this into the search line, a key at a time", "text"});
    args.addOption({"titles-find", "With --titles-type: then press FIND"});
    args.addOption({"titles-answer", "With --tv-titles: the catalogue's answer to a search: found (default), none, unavailable, refused, or never", "state", "found"});
    args.addOption({"titles-art", "With --tv-titles: thumbnails: all arrive (default), never arrive, or the gateway has none", "which", "all"});
    args.addOption({"titles-keyboard", "With --tv-titles: lower the keyboard at the end (down), or raise it (up)", "how"});
    args.addOption({"titles-sheet", "With --titles-find: open the title sheet of this result (0 is the first)", "row"});
    args.addOption({"titles-open", "With --titles-sheet: tap this service row of the sheet (0 is the first)", "row"});
    args.addOption({"titles-reopen", "With --tv-titles: tap this recent (0 is the newest)", "tile"});
    args.addOption({"titles-outcome", "With --tv-titles: what becomes of an open: opened (default), opened-app-only, refused:busy|tv-off|ref|held, not-sent:gone|catalogue|id|stop|helper|app, unknown:timeout|no-report|error, or never", "outcome", "opened"});
    args.addOption({"titles-opened", "With --tv-titles: the gateway already reports the newest recent as opened from this room"});
    args.addOption({"titles-hold", "With --titles-tab recents: press and hold this recent (0 is the newest): REMOVE", "tile"});
    args.addOption({"titles-empty", "With --tv-titles: nothing has been opened from this room yet"});
    args.addOption({"titles-scroll", "With --titles-find: flick the results down by this many rows (0 to 29; it stops at the end of the list)", "rows"});
    args.addOption({"titles-more", "With --titles-sheet: MORE, the whole description, seen from its top (top) or flicked to the sheet's end (end)", "where"});
    args.addOption({"titles-held", "With --tv-titles: the gateway holds opens after one it could not confirm (tv_titles held: true): the hold notice"});
    args.addOption({"tv-power", "The TV reports: on (default) or off", "state", "on"});
    args.addOption({"messages", "The messages, as: new (a voice not yet heard), words, picture, none (all seen), failed, quiet (night, one waiting), two (conversations) or nothing (said yet)", "state"});
    args.addOption({"page", "The messages: open this page and go this far in it: chat, talk, talk-check, photo, photo-check, words", "page"});
    args.addOption({"groceries", "Rupert.Home: the groceries as: ready (default with that pack), listed, making, none (no plan), away (two changes waiting), early (a RupertHome without the other shops), bare (no past orders), empty, off, or with the Instacart cart: cart, cart-empty, cart-never, cart-failed, cart-listed", "state", "ready"});
    args.addOption({"photos", "Rupert.Home: pictures of this folder stand in for the products' photos (default: none has one)", "folder"});
    args.addOption({"look", "Rupert.Home: light or dark", "look", "dark"});
    args.addOption({"rooms", "Rupert.Home: how many rooms the house has, 1 to 6 (default 3)", "count", "3"});
    args.addOption({"open", "Rupert.Home: open this page (groceries, add, schedule, orders, order, house, room), or an item's sheet (item), and go this far in it", "page"});
    args.addOption({"type", "With --open add: type this", "text"});
    args.addOption({"scroll", "Rupert.Home: the page's list scrolled down by this many pixels", "pixels"});
    args.addOption({"recipes", "The kitchen's recipes, as: list (kept, none open), sent (one arrives), ticked, steps, step3, or removing (a row held)", "state"});
    args.addOption({"weather", "With --caps all, RupertHome's weather (home-data-v1): fresh (default), stale (two hours old), old (seven hours: no longer shown) or none (a room without it)", "state", "fresh"});
    args.addOption({"kitchen-lights", "The kitchen's lights: 5 or 9 (the two example kitchens)", "count", "5"});
    args.addOption({"offline-light", "The kitchen: this light is switched off at the wall (unavailable)", "id"});
    args.addOption({"no-scene-save", "A gateway that keeps no saved scenes: no hold"});
    args.addOption({"no-ceiling", "The bedroom before its ceiling was set up: lamps only"});
    args.addOption({"save-scene", "With --save-stage: the scene (default dinner, or the room's second)", "id"});
    args.addOption({"save-stage", "Saving a scene, for renders: holding (the ring part-way), confirm (the sheet), saved (the hint with UNDO), undone, notsaved", "stage"});
    args.addOption({"grab", "Save one PNG of the window, then quit", "path"});
    args.addOption({"grab-after-ms", "Delay before --grab (default 900)", "milliseconds", "900"});
    args.process(app);

    const QString state = args.value("state");
    // "real" is what the runtime and gateway provide: two lights, brightness with its write
    // result, panel phase, power timings and the connection phase. "all" adds the bindings
    // that have no backend yet (level, scenes, TV), room power from a gateway that can
    // switch the room as one, RupertHome's weather,
    // and the mock alarm.
    const bool all = args.value("caps") == "all";
    const QStringList caps = all ? QStringList{"alarm", "nowplaying"} : QStringList{};
    QStringList features = all ? QStringList{"level", "scenes", "tv", "room", "apps", "roomlights", "doorbell", "doorbellcall", "weather"} : QStringList{};
    const QString weather = args.value("weather");
    if (!QStringList{"fresh", "stale", "old", "none"}.contains(weather)) return 4;
    if (weather == "none") features.removeAll("weather");
    // Typing into the TV only when asked for: every other state renders as before.
    const QString textLink = args.value("tv-text"), textOutcome = args.value("tv-text-outcome"), keyboard = args.value("tv-keyboard");
    if (args.isSet("tv-text")) {
        if (!all || !QStringList{"open", "ready", "nobox", "connecting", "pairing", "refused", "unavailable"}.contains(textLink) ||
            !QStringList{"sent", "unknown", "not-sent", "refused", "none"}.contains(textOutcome)) return 4;
        features << "tvtext";
    }
    if (args.isSet("tv-keyboard") && (!args.isSet("tv-text") || !QStringList{"open", "hidden"}.contains(keyboard))) return 4;
    // The TV's titles only when asked for too.
    const bool titles = args.isSet("tv-titles");
    const QStringList outcome = args.value("titles-outcome").split(':');
    const auto row = [&args](const char *name) { bool ok = false; const int n = args.value(name).toInt(&ok); return args.isSet(name) && ok && n >= 0 && n < 8 ? n : -1; };
    const auto rowsDown = [&args] { bool ok = false; const int n = args.value("titles-scroll").toInt(&ok); return args.isSet("titles-scroll") && ok && n >= 0 && n < 30 ? n : -1; };
    if (titles) {
        static const QHash<QString, QStringList> reasons{{"opened", {}}, {"opened-app-only", {}}, {"never", {}}, {"refused", {"busy", "tv-off", "ref", "held"}},
            {"not-sent", {"gone", "catalogue", "id", "stop", "helper", "app"}}, {"unknown", {"timeout", "no-report", "error"}}};
        if (!all || !QStringList{"search", "recents"}.contains(args.value("titles-tab")) ||
            !QStringList{"found", "none", "unavailable", "refused", "never"}.contains(args.value("titles-answer")) ||
            !QStringList{"all", "never", "none"}.contains(args.value("titles-art")) ||
            (args.isSet("titles-keyboard") && !QStringList{"down", "up"}.contains(args.value("titles-keyboard"))) ||
            !reasons.contains(outcome.value(0)) || outcome.size() > 2 || (reasons.value(outcome.value(0)).isEmpty() ? outcome.size() != 1 : !reasons.value(outcome.value(0)).contains(outcome.value(1)))) return 4;
        for (const auto *name : {"titles-sheet", "titles-open", "titles-reopen", "titles-hold"}) if (args.isSet(name) && row(name) < 0) return 4;
        if ((args.isSet("titles-scroll") && rowsDown() < 0) || (args.isSet("titles-more") && !QStringList{"top", "end"}.contains(args.value("titles-more")))) return 4;
        features << "tvtitles";
    } else {
        for (const auto *name : {"titles-tab", "titles-type", "titles-find", "titles-answer", "titles-art", "titles-keyboard", "titles-sheet", "titles-open", "titles-reopen",
                                 "titles-outcome", "titles-opened", "titles-hold", "titles-empty", "titles-scroll", "titles-more", "titles-held"}) if (args.isSet(name)) return 4;
    }
    if (!QStringList{"on", "off"}.contains(args.value("tv-power"))) return 4;
    if ((args.isSet("tv-type") || args.isSet("tv-send")) && !args.isSet("tv-keyboard")) return 4;
    QString now = args.value("time");
    if (now == "unset") now = "1970-01-01T00:07:00";

    // The simulated home reports the names of the room chosen: a pack that is one room is that room, and a general
    // layout gets a room of the invented house (gateway/examples), whose gateway tells it every name.
    if (args.value("surface").isEmpty()) { std::fprintf(stderr, "choose a pack: --surface <id>\n"); return 4; }
    const QString room = args.isSet("room") ? args.value("room")
        : QMap<QString, QString>{{"twolamps", "den"}, {"seasonal", "studio"}, {"manylights", "greatroom"}}.value(args.value("surface"), args.value("surface"));
    if (!args.isSet("no-room-names")) features << "names";
    if (room == "legacy") { std::fprintf(stderr, "the legacy pack has no room of its own: add --room <id>\n"); return 4; }
    QQmlApplicationEngine engine;
    if (!QStringList{"5", "9"}.contains(args.value("kitchen-lights"))) return 4;
    if (args.isSet("save-stage") && !QStringList{"holding", "confirm", "saved", "undone", "notsaved"}.contains(args.value("save-stage"))) return 4;
    QObject *model = make(engine, "qrc:/simulator/FakeTransport.qml", {{"room", room}, {"reportedLevel", args.value("level").toInt()}, {"startLamps", args.value("lamps")}, {"openWith", args.value("command")}, {"scenario", state}, {"features", features},
                                                                      {"nine", args.value("kitchen-lights") == "9"}, {"offlineLight", args.value("offline-light")},
                                                                      {"ceiling", !args.isSet("no-ceiling")}});
    if (model && args.isSet("tv")) {
        // "first": power and a mute toggle (a TV that reports power but not mute, so mute is never drawn as on).
        QStringList keys{"power_on", "power_off", "volume_up", "volume_down", "mute_toggle", "up", "down", "left", "right", "ok", "back", "home"};
        if (args.value("tv") == "extra") keys << "play" << "pause" << "channel_down" << "channel_up" << "source";
        model->setProperty("tvKeys", keys);
    }
    if (model && args.isSet("tv-text")) {
        const bool box = textLink == "ready" || textLink == "nobox";
        model->setProperty("tvTextLink", box ? QString("open") : textLink);
        model->setProperty("tvTextField", box ? QVariant(textLink == "ready") : QVariant());
        model->setProperty("tvTextOutcome", textOutcome == "none" ? QString() : textOutcome);
    }
    if (model && (weather == "stale" || weather == "old")) {
        model->setProperty("weatherState", "stale");
        model->setProperty("weatherAgoMin", weather == "stale" ? 130 : 430);
    }
    if (model && args.value("tv-power") == "off") model->setProperty("tvPower", false);
    if (model && titles) {
        // The recents' times are counted back from the fixed clock; the pins are invented too.
        model->setProperty("titleNow", now);
        model->setProperty("tvPins", QVariantList{QVariantMap{{"label", "Morning news"}, {"app", "app_youtube"}}});
        model->setProperty("titleSearchAnswer", args.value("titles-answer") == "never" ? QString() : args.value("titles-answer"));
        model->setProperty("titleArt", args.value("titles-art"));
        model->setProperty("titleOpenOutcome", outcome.value(0) == "never" ? QString() : outcome.value(0));
        model->setProperty("titleOpenReason", outcome.value(1));
        if (args.isSet("titles-empty")) model->setProperty("titleRecent", QVariantList{});
        if (args.isSet("titles-opened")) QMetaObject::invokeMethod(model, "titleAlready");
        if (args.isSet("titles-held")) model->setProperty("titleHeld", true);
    }
    QObject *transport = model ? new TransportBridge(model) : nullptr;
    QObject *brightness = make(engine, "qrc:/simulator/FakeBrightness.qml", {{"available", !args.isSet("no-brightness")}, {"phase", args.value("phase")}});
    QObject *surface = make(engine, "qrc:/simulator/FakeSurface.qml");
    if (const QString title = model ? model->property("made").toMap().value("title").toString() : QString(); surface && !title.isEmpty() && features.contains("names")) surface->setProperty("title", title);
    QObject *window = make(engine, "qrc:/simulator/FakeWindow.qml");
    bool numeric = false;
    const int level = args.value("battery").toInt(&numeric);
    QObject *battery = make(engine, "qrc:/simulator/FakeBattery.qml", {{"percent", numeric ? QVariant(level) : QVariant()}, {"charging", args.isSet("charging")}});
    QObject *fixtures = make(engine, "qrc:/simulator/Fixtures.qml", {
        {"capabilities", caps}, {"tab", args.value("tab")}, {"toneOpen", args.isSet("tone-open")}, {"modeOpen", args.isSet("mode-open")}, {"nowIso", now},
        {"wakeCover", !args.isSet("no-wake-cover")}, {"wakeLimitMs", args.value("wake-limit-ms").toInt()},
        {"doorbellCallSeconds", args.value("doorbell-call-seconds").toInt()},
        {"tvKeyboard", keyboard}, {"tvType", args.value("tv-type")}, {"tvSend", args.isSet("tv-send")},
        {"saveStage", args.value("save-stage")}, {"saveScene", args.value("save-scene")}});
    QObject *speaker = make(engine, "qrc:/simulator/FakeSpeaker.qml", {{"available", !args.isSet("no-speaker")}});
    if (!transport || !brightness || !speaker || !surface || !window || !fixtures || !battery) return 2;

    auto *context = engine.rootContext();
    context->setContextProperty("transport", transport);
    auto *registry = new CapabilitiesBridge(transport);
    QObject *comms = make(engine, "qrc:/simulator/FakeComms.qml"), *voice = make(engine, "qrc:/simulator/FakeVoice.qml"), *camera = make(engine, "qrc:/simulator/FakeCamera.qml");
    if (!comms || !voice || !camera) return 2;
    for (auto *one : {voice, camera}) one->setProperty("comms", QVariant::fromValue(comms));
    registry->setComms(comms);
    QObject *shop = make(engine, "qrc:/simulator/FakeGroceries.qml"), *house = make(engine, "qrc:/simulator/FakeHouse.qml"), *look = make(engine, "qrc:/simulator/FakeAppearance.qml", {{"mode", args.value("look")}});
    if (!shop || !house || !look || !QStringList{"light", "dark"}.contains(args.value("look"))) return 4;
    registry->setHousehold(shop, house);
    QObject *saving = make(engine, "qrc:/simulator/FakeSceneSave.qml", {{"transport", QVariant::fromValue(model)}, {"house", QVariant::fromValue(house)},
                                                                        {"room", args.value("surface") == "household" ? QString("household") : room}, {"on", all && !args.isSet("no-scene-save")},
                                                                        {"outcome", args.value("save-stage") == "notsaved" ? QString("failed") : QString("saved")}});
    if (!saving) return 2;
    registry->setSceneSave(saving);
    context->setContextProperty("appearance", look);
    QObject *recipes = make(engine, "qrc:/simulator/FakeRecipes.qml");
    const QString sentRecipe = args.value("recipes");
    if (!recipes || (args.isSet("recipes") && !QStringList{"list", "sent", "ticked", "steps", "step3", "removing"}.contains(sentRecipe))) return 4;
    registry->setRecipes(recipes);
    if (args.isSet("recipes")) QMetaObject::invokeMethod(recipes, "tell");
    if (args.value("surface") == "household") {
        const QString groceries = args.value("groceries"); const int rooms = args.value("rooms").toInt();
        if (!QStringList{"ready", "listed", "making", "none", "away", "early", "bare", "empty", "off", "cart", "cart-empty", "cart-never", "cart-failed", "cart-listed"}.contains(groceries) || rooms < 1 || rooms > 6) return 4;
        QVariantList photos;
        if (args.isSet("photos")) for (const auto &file : QDir(args.value("photos")).entryInfoList({"*.jpg", "*.png", "*.webp"}, QDir::Files, QDir::Name)) photos.append(QUrl::fromLocalFile(file.absoluteFilePath()).toString());
        shop->setProperty("photos", photos);
        QMetaObject::invokeMethod(shop, "show", Q_ARG(QVariant, groceries), Q_ARG(QVariant, state == "normal" || state == "pending" || state == "unconfirmed"));
        QMetaObject::invokeMethod(house, "show", Q_ARG(QVariant, rooms), Q_ARG(QVariant, state));
        QMetaObject::invokeMethod(saving, "refresh");
    }
    const QString message = args.value("messages");
    if (args.isSet("messages")) {
        if (!QStringList{"new", "none", "words", "picture", "failed", "quiet", "two", "nothing"}.contains(message)) return 4;
        const qint64 at = (now.isEmpty() ? QDateTime::currentDateTime() : QDateTime::fromString(now, Qt::ISODate)).toSecsSinceEpoch();
        comms->setProperty("on", true); comms->setProperty("quiet", message == "quiet"); comms->setProperty("online", state == "normal");
        QMetaObject::invokeMethod(comms, "show", Q_ARG(QVariant, message), Q_ARG(QVariant, double(at)));
    }
    context->setContextProperty("capabilities", registry);
    context->setContextProperty("voice", voice);
    context->setContextProperty("camera", camera);
    context->setContextProperty("screenBrightness", brightness);
    context->setContextProperty("speaker", speaker);
    context->setContextProperty("surface", surface);
    context->setContextProperty("panelWindow", window);
    context->setContextProperty("battery", battery);
    context->setContextProperty("fixtures", fixtures);
    context->setContextProperty("networkMode", true);
    context->setContextProperty("restoredCache", false);
    context->setContextProperty("windowed", true);
    context->setContextProperty("surfaceAssignment", args.value("surface"));
    engine.load(QUrl("qrc:/Main.qml"));
    if (engine.rootObjects().isEmpty()) return 3;

    if (args.isSet("open")) {
        auto *pack = shown(qobject_cast<QQuickWindow *>(engine.rootObjects().first())->contentItem(), "home");
        pack = pack ? pack->parentItem() : nullptr;
        while (pack && pack->metaObject()->indexOfProperty("openedPage") < 0) pack = pack->parentItem();
        const QString page = args.value("open"), typed = args.value("type");
        if (!pack || !QStringList{"groceries", "add", "schedule", "orders", "order", "house", "room", "item"}.contains(page)) return 4;
        const int down = args.value("scroll").toInt();
        QTimer::singleShot(100, pack, [=] {
            if (page == "room") pack->setProperty("roomId", "kitchen");
            if (page == "order") if (auto *s = pack->property("shop").value<QObject *>()) QMetaObject::invokeMethod(s, "openOrder", Q_ARG(QVariant, "o1209"));
            QMetaObject::invokeMethod(pack, "go", Q_ARG(QVariant, page == "item" ? QString("groceries") : page));
            if (page == "item") pack->setProperty("item", "iberries");
            if (page == "add") if (auto *k = shown(pack, "add-keyboard")) for (const QChar ch : typed) QMetaObject::invokeMethod(k, "insert", Q_ARG(QVariant, QString(ch)));
        });
        QTimer::singleShot(500, pack, [=] { for (const char *list : {"next-shop", "schedule", "orders", "order-items", "house-list", "room-lights"}) if (auto *l = shown(pack, list); l && l->isVisible() && down > 0) l->setProperty("contentY", l->property("contentY").toReal() + (QByteArray(list) == "schedule" ? std::clamp(down, 0, qMax(0, int(l->property("contentHeight").toReal() - l->height()))) : down)); });
    }
    if (args.isSet("recipes") && args.value("tab") != "home") {
        auto *pack = shown(qobject_cast<QQuickWindow *>(engine.rootObjects().first())->contentItem(), "recipes-page");
        pack = pack ? pack->parentItem() : nullptr;
        while (pack && pack->metaObject()->indexOfProperty("settingsOpen") < 0) pack = pack->parentItem();
        auto *presenter = pack ? pack->property("recipes").value<QObject *>() : nullptr;
        if (!presenter) return 4;
        const QString id = recipes->property("chicken").toString();
        QTimer::singleShot(100, pack, [=] {
            if (sentRecipe != "list" && sentRecipe != "removing") QMetaObject::invokeMethod(recipes, "send", Q_ARG(QVariant, id), Q_ARG(QVariant, 1));
            pack->setProperty("tab", "recipes");
            if (sentRecipe == "ticked") for (const int i : {1, 2, 7}) QMetaObject::invokeMethod(presenter, "tick", Q_ARG(QVariant, i));
            if (sentRecipe.startsWith("step")) QMetaObject::invokeMethod(presenter, "show", Q_ARG(QVariant, "steps"));
            if (sentRecipe == "step3") QMetaObject::invokeMethod(presenter, "to", Q_ARG(QVariant, 2));
            if (sentRecipe == "removing") QMetaObject::invokeMethod(presenter, "hold", Q_ARG(QVariant, id));
        });
    }
    if (args.isSet("page")) {
        auto *pack = shown(qobject_cast<QQuickWindow *>(engine.rootObjects().first())->contentItem(), "home");
        pack = pack ? pack->parentItem() : nullptr;
        while (pack && pack->metaObject()->indexOfProperty("openedPage") < 0) pack = pack->parentItem();
        const QStringList way = args.value("page").split('-');
        if (!pack || !QStringList{"chat", "talk", "photo", "words"}.contains(way.first())) return 4;
        QTimer::singleShot(100, pack, [=] { QMetaObject::invokeMethod(pack, "go", Q_ARG(QVariant, way.first())); });
        QTimer::singleShot(350, pack, [=] {
            if (way.first() == "talk") QMetaObject::invokeMethod(voice, "speak", Q_ARG(QVariant, way.size() > 1 ? 11 : 7));
            if (way.size() > 1) QMetaObject::invokeMethod(way.first() == "talk" ? voice : camera, way.first() == "talk" ? "stop" : "take");
        });
    }
    if (args.isSet("connect-after-ms")) {
        bool ok = false;
        const int after = args.value("connect-after-ms").toInt(&ok);
        if (!ok || after < 1 || after > 60000) return 4;
        QTimer::singleShot(after, model, [model] { model->setProperty("scenario", "normal"); });
    }
    if (args.isSet("drop-after-ms")) {
        bool ok = false;
        const int after = args.value("drop-after-ms").toInt(&ok);
        if (!ok || after < 1 || after > 60000) return 4;
        QTimer::singleShot(after, model, [model] { QMetaObject::invokeMethod(model, "drop"); });
    }
    if (args.isSet("doorbell")) {
        const QString kind = args.value("doorbell"), clip = args.value("doorbell-clip");
        bool ok = false;
        const int ago = args.value("doorbell-ago-s").toInt(&ok);
        if ((kind != "ring" && kind != "person") || !QStringList{"waiting", "loading", "ready", "none"}.contains(clip) || !ok || ago < 0 || ago > 3600) return 4;
        model->setProperty("doorbellAgoMs", ago * 1000);
        // As from the gateway: the event, then the same id with its clip, then the tablet's
        // assembly finishing.
        QTimer::singleShot(150, model, [model, kind, clip] {
            QVariant id;
            QMetaObject::invokeMethod(model, "doorbellRing", Q_RETURN_ARG(QVariant, id), Q_ARG(QVariant, kind), Q_ARG(QVariant, false));
            if (clip == "waiting") return;
            QMetaObject::invokeMethod(model, "doorbellUpdate", Q_ARG(QVariant, id));
            if (clip == "loading") return;
            QTimer::singleShot(100, model, [model, id, clip] {
                QMetaObject::invokeMethod(model, "doorbellClip", Q_ARG(QVariant, id), Q_ARG(QVariant, clip));
            });
        });
    }
    if (args.isSet("doorbell-call")) {
        // Answer pressed on the ring card, then the gateway's part.
        const QString call = args.value("doorbell-call"), reason = args.value("doorbell-call-reason");
        if (args.value("doorbell") != "ring" || !QStringList{"connecting", "live", "sound", "failed"}.contains(call) ||
            !QStringList{"busy", "unavailable", "refused", "timeout", "error"}.contains(reason)) return 4;
        QTimer::singleShot(300, &engine, [&engine, model, call, reason] {
            QObject *root = engine.rootObjects().isEmpty() ? nullptr : engine.rootObjects().first();
            // The surface pack's root holds its DoorbellPresenter as `doorbell`.
            QObject *bell = root ? root->findChild<QObject *>("doorbell-card") : nullptr;
            QObject *pack = bell ? bell->parent() : nullptr;
            QObject *presenter = pack ? pack->property("doorbell").value<QObject *>() : nullptr;
            if (presenter) QMetaObject::invokeMethod(presenter, "answer");
            if (call == "failed") { QMetaObject::invokeMethod(model, "callFail", Q_ARG(QVariant, reason)); return; }
            if (call == "connecting") return;
            QMetaObject::invokeMethod(model, "callLive");
            QMetaObject::invokeMethod(model, "callLevelTo", Q_ARG(QVariant, 0.8));
            if (call == "live") QMetaObject::invokeMethod(model, "callPicture");
        });
    }
    if (titles) {
        // As a person would: the tab, the keys, FIND; then a result's sheet; then a service of
        // the sheet, a recent, or a press and hold. The frame holds the presenter and the Search
        // page's keyboard; the page is the pack's.
        const QString tab = args.value("titles-tab"), typed = args.value("titles-type"), keyboardEnd = args.value("titles-keyboard");
        const bool find = args.isSet("titles-find");
        const int sheet = row("titles-sheet"), open = row("titles-open"), reopen = row("titles-reopen"), hold = row("titles-hold");
        const int scroll = rowsDown();
        const QString more = args.value("titles-more");
        const auto parts = [&engine](QObject *&presenter, QObject *&slider, QQuickItem *&page) {
            QObject *root = engine.rootObjects().isEmpty() ? nullptr : engine.rootObjects().first();
            slider = root ? root->findChild<QObject *>("tv-find-keyboard") : nullptr;
            // The frame (the pack's root) holds the presenter as `titles`.
            QObject *dock = root ? root->findChild<QObject *>("tv-find-dock") : nullptr;
            QObject *pack = dock ? dock->parent() : nullptr;
            presenter = pack ? pack->property("titles").value<QObject *>() : nullptr;
            QObject *loader = root ? root->findChild<QObject *>("search") : nullptr;
            page = loader ? loader->property("item").value<QQuickItem *>() : nullptr;
            return presenter && slider;
        };
        QTimer::singleShot(300, &engine, [=] {
            QObject *presenter = nullptr, *slider = nullptr; QQuickItem *page = nullptr;
            if (!parts(presenter, slider, page)) return;
            presenter->setProperty("tab", tab);
            for (const QChar ch : typed) QMetaObject::invokeMethod(slider, "insert", Q_ARG(QVariant, QString(ch)));
            if (find) QMetaObject::invokeMethod(slider, "submit");
        });
        QTimer::singleShot(800, &engine, [=] {
            QObject *presenter = nullptr, *slider = nullptr; QQuickItem *page = nullptr;
            if (!parts(presenter, slider, page)) return;
            if (sheet >= 0) QMetaObject::invokeMethod(presenter, "show", Q_ARG(QVariant, sheet));
            const auto recent = presenter->property("recent").toList();
            if (reopen >= 0 && reopen < recent.size()) QMetaObject::invokeMethod(presenter, "reopen", Q_ARG(QVariant, recent.at(reopen).toMap().value("ref")));
            if (hold >= 0 && hold < recent.size() && page) {
                const QString ref = recent.at(hold).toMap().value("ref").toString();
                if (auto *tile = shown(page, "recent-" + ref)) {
                    page->setProperty("askingAt", tile->mapToItem(page, QPointF(0, 0)));
                    page->setProperty("asking", ref);
                }
            }
            if (keyboardEnd == "down") slider->setProperty("open", false);
            if (keyboardEnd == "up") slider->setProperty("open", true);
            // The results, flicked down by whole rows; never past the end of the list.
            if (auto *list = scroll >= 0 && page ? page->findChild<QQuickItem *>("results") : nullptr) {
                const qreal pitch = page->property("rowPitch").toReal(), end = list->property("contentHeight").toReal() - list->height();
                list->setProperty("contentY", qMax<qreal>(0, qMin(scroll * pitch, end)));
            }
        });
        QTimer::singleShot(1000, &engine, [=, &engine] {
            QObject *presenter = nullptr, *slider = nullptr; QQuickItem *page = nullptr;
            if (!parts(presenter, slider, page)) return;
            if (open >= 0) QMetaObject::invokeMethod(presenter, "openOffer", Q_ARG(QVariant, open));
            // MORE on the sheet, and its end if asked for (after the text has been laid out).
            QObject *root = engine.rootObjects().isEmpty() ? nullptr : engine.rootObjects().first();
            QObject *loader = root ? root->findChild<QObject *>("tv-title-sheet") : nullptr;
            QQuickItem *card = loader ? loader->property("item").value<QQuickItem *>() : nullptr;
            if (card && !more.isEmpty()) {
                card->setProperty("expanded", true);
                if (more == "end") QTimer::singleShot(150, card, [card] {
                    if (auto *body = card->findChild<QQuickItem *>("sheet-scroll"))
                        body->setProperty("contentY", qMax<qreal>(0, body->property("contentHeight").toReal() - body->height()));
                });
            }
        });
    }
    if (args.isSet("grab")) {
        auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        bool ok = false;
        const int delay = args.value("grab-after-ms").toInt(&ok);
        if (!window || !ok || delay < 1 || delay > 60000) return 4;
        QTimer::singleShot(delay, &app, [&, window] {
            // Whatever turns or breathes for ever is put at its end, so the same state is the same
            // picture every time.
            for (QObject *object : window->findChildren<QObject *>()) {
                if (object->inherits("QQuickAbstractAnimation") && object->property("running").toBool() && object->property("loops").toInt() < 0)
                    QMetaObject::invokeMethod(object, "complete");
            }
            const bool saved = window->grabWindow().save(args.value("grab"));
            QCoreApplication::exit(saved ? 0 : 5);
        });
    }
    return app.exec();
}
