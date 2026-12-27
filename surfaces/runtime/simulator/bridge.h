#pragma once
#include <QObject>
#include <QVariant>
#include <QQmlEngine>
#include <QStringList>
// Gives the QML transport model the property and method names the real SurfaceTransport has,
// including bindings that are agreed but not yet in the runtime. A binding the model does not
// provide reads as undefined, exactly as it would on a runtime without it.
class TransportBridge : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariant lights READ lights NOTIFY statusChanged)
    Q_PROPERTY(QVariant lightGroups READ lightGroups NOTIFY statusChanged)
    Q_PROPERTY(QVariant scenes READ scenes NOTIFY statusChanged)
    Q_PROPERTY(QVariant tvs READ tvs NOTIFY statusChanged)
    Q_PROPERTY(QVariant tvApps READ tvApps NOTIFY statusChanged)
    Q_PROPERTY(QVariant roomLights READ roomLights NOTIFY statusChanged)
    Q_PROPERTY(QVariant doorbell READ doorbell NOTIFY statusChanged)
    Q_PROPERTY(QVariant weather READ weather NOTIFY statusChanged)
    Q_PROPERTY(QVariant doorbellCall READ doorbellCall NOTIFY doorbellCallChanged)
    Q_PROPERTY(QString doorbellCallFrame READ doorbellCallFrame NOTIFY doorbellCallFrameChanged)
    Q_PROPERTY(qreal doorbellCallLevel READ doorbellCallLevel NOTIFY doorbellCallLevelChanged)
    Q_PROPERTY(QVariant connectionPhase READ connectionPhase NOTIFY statusChanged)
    Q_PROPERTY(QString lightStatus READ lightStatus NOTIFY statusChanged)
    Q_PROPERTY(QString status READ status NOTIFY statusChanged)
    Q_PROPERTY(bool synchronized READ synchronized NOTIFY statusChanged)
public:
    explicit TransportBridge(QObject *model) : QObject(model), model(model) {
        for (const char *signal : {SIGNAL(lightsChanged()), SIGNAL(lightGroupsChanged()), SIGNAL(scenesChanged()),
                                   SIGNAL(tvsChanged()), SIGNAL(tvAppsChanged()), SIGNAL(roomLightsChanged()), SIGNAL(doorbellChanged()), SIGNAL(weatherChanged()), SIGNAL(connectionPhaseChanged()), SIGNAL(lightStatusChanged()),
                                   SIGNAL(statusChanged()), SIGNAL(readyChanged())})
            connect(model, signal, this, SIGNAL(statusChanged()));
        connect(model, SIGNAL(tvResult(QString,QString,QString)), this, SIGNAL(tvResult(QString,QString,QString)));
        connect(model, SIGNAL(doorbellEvent(QString,QString)), this, SIGNAL(doorbellEvent(QString,QString)));
        // The call's own signals, as on the real transport: a picture never re-evaluates the rest.
        connect(model, SIGNAL(doorbellCallChanged()), this, SIGNAL(doorbellCallChanged()));
        connect(model, SIGNAL(doorbellCallFrameChanged()), this, SIGNAL(doorbellCallFrameChanged()));
        connect(model, SIGNAL(doorbellCallLevelChanged()), this, SIGNAL(doorbellCallLevelChanged()));
    }
    QVariant lights() const { return model->property("lights"); }
    QVariant lightGroups() const { return model->property("lightGroups"); }
    QVariant scenes() const { return model->property("scenes"); }
    QVariant tvs() const { return model->property("tvs"); }
    QVariant tvApps() const { return model->property("tvApps"); }
    QVariant roomLights() const { return model->property("roomLights"); }
    QVariant doorbell() const { return model->property("doorbell"); }
    QVariant weather() const { return model->property("weather"); }
    QVariant doorbellCall() const { return model->property("doorbellCall"); }
    QString doorbellCallFrame() const { return model->property("doorbellCallFrame").toString(); }
    qreal doorbellCallLevel() const { return model->property("doorbellCallLevel").toReal(); }
    Q_INVOKABLE bool doorbellAnswer() {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "doorbellAnswer", Q_RETURN_ARG(QVariant, accepted));
        return accepted.toBool();
    }
    Q_INVOKABLE void doorbellHangUp() { QMetaObject::invokeMethod(model, "doorbellHangUp"); }
    QVariant connectionPhase() const { return model->property("connectionPhase"); }
    QString lightStatus() const { return model->property("lightStatus").toString(); }
    QString status() const { return model->property("status").toString(); }
    bool synchronized() const { return model->property("ready").toBool(); }
    Q_INVOKABLE void setLight(const QString &id, bool value) {
        QMetaObject::invokeMethod(model, "setLight", Q_ARG(QVariant, id), Q_ARG(QVariant, value));
    }
    Q_INVOKABLE void setGroupLevel(const QString &id, int percent) {
        QMetaObject::invokeMethod(model, "setGroupLevel", Q_ARG(QVariant, id), Q_ARG(QVariant, percent));
    }
    Q_INVOKABLE void setGroupTone(const QString &id, const QString &tone) {
        QMetaObject::invokeMethod(model, "setGroupTone", Q_ARG(QVariant, id), Q_ARG(QVariant, tone));
    }
    Q_INVOKABLE void setGroupPower(const QString &id, bool on) {
        QMetaObject::invokeMethod(model, "setGroupPower", Q_ARG(QVariant, id), Q_ARG(QVariant, on));
    }
    Q_INVOKABLE void setScene(const QString &id) {
        QMetaObject::invokeMethod(model, "setScene", Q_ARG(QVariant, id));
    }
    Q_INVOKABLE bool tvKey(const QString &id, const QString &key) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "tvKey", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, id), Q_ARG(QVariant, key));
        return accepted.toBool();
    }
    Q_INVOKABLE bool tvRecentRemove(const QString &id, const QString &app) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "tvRecentRemove", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, id), Q_ARG(QVariant, app));
        return accepted.toBool();
    }
    Q_INVOKABLE bool roomLightSet(const QString &target, const QString &kind, const QVariant &value) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "roomLightSet", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, target), Q_ARG(QVariant, kind), Q_ARG(QVariant, value));
        return accepted.toBool();
    }
signals:
    void statusChanged();
    void tvResult(const QString &action, const QString &key, const QString &outcome);
    void doorbellEvent(const QString &id, const QString &kind);
    void doorbellCallChanged();
    void doorbellCallFrameChanged();
    void doorbellCallLevelChanged();
private:
    QObject *model;
};

// The tv-text capability (runtime/capabilities.h TvTextCapability) for the simulator: its own
// object, as on the device, so `advertised` says whether the simulated tablet advertises it.
class TvTextBridge : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString name READ name CONSTANT)
    Q_PROPERTY(bool advertised READ advertised NOTIFY advertisedChanged)
    Q_PROPERTY(QVariant tvText READ tvText NOTIFY changed)
public:
    TvTextBridge(QObject *model, QObject *parent) : QObject(parent), model(model) {
        connect(model, SIGNAL(tvTextChanged()), this, SIGNAL(changed()));
        connect(model, SIGNAL(tvTextAdvertisedChanged()), this, SIGNAL(advertisedChanged()));
        connect(model, SIGNAL(tvTextResult(QString,QString)), this, SIGNAL(tvTextResult(QString,QString)));
    }
    QString name() const { return "tv-text"; }
    bool advertised() const { return model->property("tvTextAdvertised").toBool(); }
    QVariant tvText() const { return model->property("tvText"); }
    Q_INVOKABLE bool tvKeyboard(const QString &tv, bool open) { return call("tvKeyboard", tv, open); }
    Q_INVOKABLE bool tvTextSend(const QString &tv, const QString &text) { return call("tvTextSend", tv, text); }
    Q_INVOKABLE bool tvTextEnd(const QString &tv) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "tvTextEnd", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, tv));
        return accepted.toBool();
    }
signals:
    void changed();
    void advertisedChanged();
    void tvTextResult(const QString &action, const QString &outcome);
private:
    bool call(const char *method, const QString &tv, const QVariant &value) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, method, Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, tv), Q_ARG(QVariant, value));
        return accepted.toBool();
    }
    QObject *model;
};

// The tv-titles capability (runtime/capabilities.h TvTitlesCapability) for the simulator: its own
// object, as on the device, with a signal of its own for the pictures.
class TvTitlesBridge : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString name READ name CONSTANT)
    Q_PROPERTY(bool advertised READ advertised NOTIFY advertisedChanged)
    Q_PROPERTY(QVariant tvTitles READ tvTitles NOTIFY changed)
    Q_PROPERTY(QVariant tvTitleThumbs READ tvTitleThumbs NOTIFY thumbsChanged)
public:
    TvTitlesBridge(QObject *model, QObject *parent) : QObject(parent), model(model) {
        connect(model, SIGNAL(tvTitlesChanged()), this, SIGNAL(changed()));
        connect(model, SIGNAL(tvTitleThumbsChanged()), this, SIGNAL(thumbsChanged()));
        connect(model, SIGNAL(tvTitlesAdvertisedChanged()), this, SIGNAL(advertisedChanged()));
        connect(model, SIGNAL(tvTitleResults(QString,QString,QVariant)), this, SIGNAL(tvTitleResults(QString,QString,QVariant)));
        connect(model, SIGNAL(tvTitleResult(QString,QString,QString)), this, SIGNAL(tvTitleResult(QString,QString,QString)));
    }
    QString name() const { return "tv-titles"; }
    bool advertised() const { return model->property("tvTitlesAdvertised").toBool(); }
    QVariant tvTitles() const { return model->property("tvTitles"); }
    QVariant tvTitleThumbs() const { return model->property("tvTitleThumbs"); }
    Q_INVOKABLE bool tvTitleSearch(const QString &tv, const QString &text) { return call("tvTitleSearch", tv, text); }
    Q_INVOKABLE bool tvTitleOpen(const QString &tv, const QString &ref) { return call("tvTitleOpen", tv, ref); }
    Q_INVOKABLE bool tvTitleRemove(const QString &tv, const QString &ref) { return call("tvTitleRemove", tv, ref); }
    Q_INVOKABLE bool tvTitleThumb(const QString &tv, const QString &thumb) { return call("tvTitleThumb", tv, thumb); }
    Q_INVOKABLE bool tvTitleResume(const QString &tv) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "tvTitleResume", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, tv));
        return accepted.toBool();
    }
    Q_INVOKABLE bool tvTitleKeep(const QString &tv, const QString &ref, bool keep) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, "tvTitleKeep", Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, tv), Q_ARG(QVariant, ref), Q_ARG(QVariant, keep));
        return accepted.toBool();
    }
signals:
    void changed();
    void thumbsChanged();
    void advertisedChanged();
    void tvTitleResults(const QString &search, const QString &state, const QVariant &titles);
    void tvTitleResult(const QString &action, const QString &outcome, const QString &reason);
private:
    bool call(const char *method, const QString &tv, const QVariant &value) {
        QVariant accepted;
        QMetaObject::invokeMethod(model, method, Q_RETURN_ARG(QVariant, accepted), Q_ARG(QVariant, tv), Q_ARG(QVariant, value));
        return accepted.toBool();
    }
    QObject *model;
};

// The runtime's capability registry (runtime/capabilities.h) for the simulator and the pack
// tests: every capability the device runtime registers, by the same name, answered by the one
// TransportBridge, which has each capability's property and method names (tv-text and tv-titles
// each by its own bridge). An unknown name is null, as on the device.
class CapabilitiesBridge : public QObject {
    Q_OBJECT
    Q_PROPERTY(QStringList names READ names CONSTANT)
public:
    explicit CapabilitiesBridge(QObject *transport) : QObject(transport), transport(transport),
        text(new TvTextBridge(transport->parent(), this)), titles(new TvTitlesBridge(transport->parent(), this)) {
        QQmlEngine::setObjectOwnership(transport, QQmlEngine::CppOwnership);
        QQmlEngine::setObjectOwnership(text, QQmlEngine::CppOwnership);
        QQmlEngine::setObjectOwnership(titles, QQmlEngine::CppOwnership);
    }
    QStringList names() const {
        return {"lights", "light-groups", "tv", "room-lights", "doorbell", "tv-text", "tv-titles", "comms", "home-data", "groceries", "house", "scene-save", "recipes", "doorbell-call", "rupertlife", "system"};
    }
    // The messages have a fake of their own (FakeComms.qml).
    void setComms(QObject *object) { comms = object; QQmlEngine::setObjectOwnership(object, QQmlEngine::CppOwnership); }
    // And so has the household's tablet (FakeGroceries.qml, FakeHouse.qml).
    void setHousehold(QObject *shop, QObject *home) {
        groceries = shop; house = home;
        for (auto *one : {shop, home}) QQmlEngine::setObjectOwnership(one, QQmlEngine::CppOwnership);
    }
    // And saving a scene (FakeSceneSave.qml).
    void setSceneSave(QObject *object) { saving = object; QQmlEngine::setObjectOwnership(object, QQmlEngine::CppOwnership); }
    // And the recipes sent to the kitchen (FakeRecipes.qml).
    void setRecipes(QObject *object) { recipes = object; QQmlEngine::setObjectOwnership(object, QQmlEngine::CppOwnership); }
    Q_INVOKABLE QObject *capability(const QString &name) const {
        if (name == "recipes") return recipes;
        if (name == "scene-save") return saving;
        if (name == "groceries") return groceries;
        if (name == "house") return house;
        if (name == "tv-text") return text;
        if (name == "tv-titles") return titles;
        if (name == "comms") return comms;
        return names().contains(name) ? transport : nullptr;
    }
private:
    QObject *transport;
    QObject *text;
    QObject *titles;
    QObject *comms = nullptr, *groceries = nullptr, *house = nullptr, *saving = nullptr, *recipes = nullptr;
};
