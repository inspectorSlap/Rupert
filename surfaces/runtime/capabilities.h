#pragma once
#include <QObject>
#include <QPointer>
#include <QStringList>
#include <QVariant>
#include <QVector>
#include <functional>
class SurfaceModel;
class SurfaceTransport;

// The runtime's capability registry. Each capability the
// tablet can show is one QObject model, registered here by name, with its own change signal:
//
//   lights         light-actions-v1   lights, lightStatus, setLight()
//   light-groups   light-groups-v1    lightGroups, scenes, setGroupLevel/Tone/Power(), setScene()
//   tv             tv-keys-v1         tvs, tvApps, tvKey(), tvRecentRemove(), tvResult()
//   room-lights    room-lights-v1     roomLights, roomLightSet()
//   doorbell       doorbell-v1        doorbell, doorbellEvent()
//   tv-text        tv-text-v1         tvText, tvKeyboard(), tvTextSend(), tvTextEnd(), tvTextResult()
//                                     (only with tv)
//   tv-titles      tv-titles-v1       tvTitles, tvTitleThumbs, tvTitleSearch(), tvTitleOpen(),
//                                     tvTitleRemove(), tvTitleKeep(), tvTitleResume(), tvTitleThumb(),
//                                     tvTitleResults(), tvTitleResult() (only with tv)
//   home-data      home-data-v1       weather (display only)
//   doorbell-call  doorbell-call-v1   doorbellCall, doorbellCallFrame, doorbellCallLevel,
//                                     doorbellAnswer(), doorbellHangUp()
//   comms          comms-v1           comms, chats, media, sendText(), again(), ... (comms.h)
//   groceries      groceries-v1, groceries-shops-v1, groceries-cart-v1   plan, list, shops, cart, order, found, pictures, setItem(), setCart(), ... (household.h)
//   house          house-v1           rooms, request, set(): every room's lights, each TV off (household.h)
//   recipes        recipes-v1         recipes, sent, full, missing, fetch(), remove(): the recipes sent to the kitchen (household.h)
//   room-names     room-names-v1      nothing of its own: names beside the light-groups and tv rows (RoomNames.qml)
//   rupertlife     the snapshot's interface (the RupertLife feed): title, controls, feedback,
//                  delivery, interact()
//   system         the session: status, synchronized, connectionPhase; and the tablet's own
//                  brightness, battery and window bindings
//
// Each model keeps the property and method names the transport has always had for its contract,
// so a presenter reads `capabilities.capability("tv").tvs` exactly as it read `transport.tvs`.
// QML reaches a model by name: `capabilities.capability(name)` (null for a name this runtime
// does not have). The transport routes every gateway frame type to the decoder of the
// capability that owns it (SurfaceTransport::route) and builds the capabilities message from
// the registry, in registration order: the order below is the order of the words on the wire,
// and must not change while a gateway reads it.
//
// The contract's state stays with the session (SurfaceTransport): one light request at a time
// across three contracts, the pending table and its expiry, and the end of a session are the
// session's, not one capability's. A model is that contract's face: what QML reads, its own
// signal, its own actions.
class Capability : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString name READ name CONSTANT)
    // True when the runtime tells its gateway about this capability in this run.
    Q_PROPERTY(bool advertised READ advertised NOTIFY advertisedChanged)
public:
    // Whether the appliance asked for it: read and set through the session, which keeps the
    // switch (an older gateway refuses a client that advertises what it does not know).
    struct Switch { std::function<bool()> get; std::function<void(bool)> set; };
    QString name() const { return label; }
    // The words this capability adds to the capabilities message, in order, when advertised.
    QStringList actions() const { return words; }
    // The gateway frame types it takes (filled in by SurfaceTransport::route).
    QStringList frames() const { return frameTypes; }
    // Another capability it is only advertised with ("doorbell" for "doorbell-call"), or "".
    QString needs() const { return partner; }
    bool enabled() const { return toggle.get ? toggle.get() : false; }
    bool advertised() const;
    // False: this one cannot be switched (always on, or nothing to advertise).
    bool setEnabled(bool on);
signals:
    void changed();
    void advertisedChanged();
protected:
    Capability(const QString &name, const QStringList &actions, const Switch &, SurfaceTransport *, const QString &needs = QString());
    SurfaceTransport *t;
private:
    friend class SurfaceTransport;
    friend class CapabilityRegistry;
    QString label, partner;
    QStringList words, frameTypes;
    Switch toggle;
    const class CapabilityRegistry *registry = nullptr;
};

class LightsCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariantList lights READ lights NOTIFY changed)
    Q_PROPERTY(QString lightStatus READ lightStatus NOTIFY changed)
public:
    LightsCapability(SurfaceTransport *, const Switch &);
    QVariantList lights() const;
    QString lightStatus() const;
    Q_INVOKABLE void setLight(const QString &control, bool on);
};

class LightGroupsCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant lightGroups READ lightGroups NOTIFY changed)
    Q_PROPERTY(QVariant scenes READ scenes NOTIFY changed)
public:
    LightGroupsCapability(SurfaceTransport *, const Switch &);
    QVariant lightGroups() const;
    QVariant scenes() const;
    Q_INVOKABLE void setGroupLevel(const QString &group, int percent);
    Q_INVOKABLE void setGroupTone(const QString &group, const QString &tone);
    Q_INVOKABLE void setGroupPower(const QString &group, bool on);
    Q_INVOKABLE void setScene(const QString &scene);
};

class TvCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant tvs READ tvs NOTIFY changed)
    // What is on the TV has its own signal, as on the transport.
    Q_PROPERTY(QVariant tvApps READ tvApps NOTIFY appsChanged)
public:
    TvCapability(SurfaceTransport *, const Switch &);
    QVariant tvs() const;
    QVariant tvApps() const;
    Q_INVOKABLE bool tvKey(const QString &tv, const QString &key);
    Q_INVOKABLE bool tvRecentRemove(const QString &tv, const QString &app);
signals:
    void appsChanged();
    void tvResult(const QString &action, const QString &key, const QString &outcome);
};

class RoomLightsCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant roomLights READ roomLights NOTIFY changed)
public:
    RoomLightsCapability(SurfaceTransport *, const Switch &);
    QVariant roomLights() const;
    Q_INVOKABLE bool roomLightSet(const QString &target, const QString &kind, const QVariant &value);
};

class DoorbellCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant doorbell READ doorbell NOTIFY changed)
public:
    DoorbellCapability(SurfaceTransport *, const Switch &);
    QVariant doorbell() const;
signals:
    void doorbellEvent(const QString &id, const QString &kind);
};

// Typing into the TV (tv-text-v1): only with the TV keys.
class TvTextCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant tvText READ tvText NOTIFY changed)
public:
    TvTextCapability(SurfaceTransport *, const Switch &);
    QVariant tvText() const;
    Q_INVOKABLE bool tvKeyboard(const QString &tv, bool open);
    Q_INVOKABLE bool tvTextSend(const QString &tv, const QString &text);
    Q_INVOKABLE bool tvTextEnd(const QString &tv);
signals:
    void tvTextResult(const QString &action, const QString &outcome);
};

// Finding a title and opening it on the room's TV (tv-titles-v1): only with the TV keys.
class TvTitlesCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant tvTitles READ tvTitles NOTIFY changed)
    // Pictures have their own signal, as on the transport: one arriving re-evaluates nothing else.
    Q_PROPERTY(QVariant tvTitleThumbs READ tvTitleThumbs NOTIFY thumbsChanged)
public:
    TvTitlesCapability(SurfaceTransport *, const Switch &);
    QVariant tvTitles() const;
    QVariant tvTitleThumbs() const;
    Q_INVOKABLE bool tvTitleSearch(const QString &tv, const QString &text);
    Q_INVOKABLE bool tvTitleOpen(const QString &tv, const QString &ref);
    Q_INVOKABLE bool tvTitleRemove(const QString &tv, const QString &ref);
    Q_INVOKABLE bool tvTitleKeep(const QString &tv, const QString &ref, bool keep);
    Q_INVOKABLE bool tvTitleResume(const QString &tv);
    Q_INVOKABLE bool tvTitleThumb(const QString &tv, const QString &thumb);
signals:
    void thumbsChanged();
    void tvTitleResults(const QString &search, const QString &state, const QVariantList &titles);
    void tvTitleResult(const QString &action, const QString &outcome, const QString &reason);
};

// The room's own names (protocol/room-names-v1.md): asked for here, they come beside the group, scene and TV rows.
class RoomNamesCapability : public Capability {
    Q_OBJECT
public:
    RoomNamesCapability(SurfaceTransport *, const Switch &);
};

// Display data from RupertHome (home-data-v1): the weather. Nothing to press.
class HomeDataCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant weather READ weather NOTIFY changed)
public:
    HomeDataCapability(SurfaceTransport *, const Switch &);
    QVariant weather() const;
};

class DoorbellCallCapability : public Capability {
    Q_OBJECT
    // A picture (8 a second) and the loudness each have their own signal, as on the transport.
    Q_PROPERTY(QVariant doorbellCall READ doorbellCall NOTIFY changed)
    Q_PROPERTY(QString doorbellCallFrame READ doorbellCallFrame NOTIFY frameChanged)
    Q_PROPERTY(qreal doorbellCallLevel READ doorbellCallLevel NOTIFY levelChanged)
public:
    DoorbellCallCapability(SurfaceTransport *, const Switch &);
    QVariant doorbellCall() const;
    QString doorbellCallFrame() const;
    qreal doorbellCallLevel() const;
    Q_INVOKABLE bool doorbellAnswer();
    Q_INVOKABLE void doorbellHangUp();
signals:
    void frameChanged();
    void levelChanged();
};

// The snapshot's interface: what the RupertLife adapter (or the startup definition, or the
// cache) shows. Never advertised: every gateway sends a snapshot.
class RupertLifeCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QString title READ title NOTIFY changed)
    Q_PROPERTY(QVariantList controls READ controls NOTIFY changed)
    Q_PROPERTY(QString feedback READ feedback NOTIFY changed)
    Q_PROPERTY(QString delivery READ delivery NOTIFY changed)
public:
    RupertLifeCapability(SurfaceTransport *, SurfaceModel *);
    QString title() const;
    QVariantList controls() const;
    QString feedback() const;
    QString delivery() const;
    Q_INVOKABLE void interact(const QString &id, const QVariant &value);
private:
    SurfaceModel *model;
};

// The session and the tablet's own bindings. Never advertised.
class SystemCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QString status READ status NOTIFY changed)
    Q_PROPERTY(bool synchronized READ synchronized NOTIFY changed)
    Q_PROPERTY(QString connectionPhase READ connectionPhase NOTIFY changed)
    // The same objects as the `screenBrightness`, `battery` and `panelWindow` context
    // properties; null where the runtime has none (tests, the probe).
    Q_PROPERTY(QObject *brightness READ brightness NOTIFY devicesChanged)
    Q_PROPERTY(QObject *battery READ battery NOTIFY devicesChanged)
    Q_PROPERTY(QObject *window READ window NOTIFY devicesChanged)
public:
    explicit SystemCapability(SurfaceTransport *);
    QString status() const;
    bool synchronized() const;
    QString connectionPhase() const;
    QObject *brightness() const { return brightnessObject; }
    QObject *battery() const { return batteryObject; }
    QObject *window() const { return windowObject; }
    void attach(QObject *brightness, QObject *battery, QObject *window);
signals:
    void devicesChanged();
private:
    QPointer<QObject> brightnessObject, batteryObject, windowObject;
};

class CapabilityRegistry : public QObject {
    Q_OBJECT
    // Every capability this runtime has, in registration (wire) order.
    Q_PROPERTY(QStringList names READ names CONSTANT)
public:
    explicit CapabilityRegistry(QObject *parent = nullptr) : QObject(parent) {}
    // Registration order is the order of the capabilities message. A name is registered once.
    bool add(Capability *);
    QStringList names() const;
    const QVector<Capability *> &all() const { return list; }
    Capability *find(const QString &name) const;
    // The model for `name`, or null. Owned by the registry: QML never takes it over.
    Q_INVOKABLE QObject *capability(const QString &name) const;
    // Switch one on or off for this run (a feature of the unit manifest or a flag). False: no
    // such capability, or one that cannot be switched.
    bool enable(const QString &name, bool on);
    // The words of every advertised capability, in order: the "actions" of the capabilities
    // message.
    QStringList advertisedActions() const;
private:
    QVector<Capability *> list;
};
