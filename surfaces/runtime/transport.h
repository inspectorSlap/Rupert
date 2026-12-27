#pragma once
#include "model.h"
#include "capabilities.h"
#include "protocol_limits.h"
#include <QSslSocket>
#include <QTimer>
#include <QElapsedTimer>
#include <QHash>
#include <QSet>
#include <functional>
class QSocketNotifier;
class GroceriesCapability;
class HouseCapability;
class SceneSaveCapability;
class RecipesCapability;
class SurfaceTransport : public QObject {
    Q_OBJECT
    // Each contract's properties have their own change signal, so a TV or doorbell frame does
    // not rebuild the lights in QML. statusChanged still follows every change, and
    // the connection's properties use it. When the session starts or ends every signal fires:
    // each row's `enabled` follows it.
    Q_PROPERTY(QVariantList lights READ lights NOTIFY lightsChanged)
    Q_PROPERTY(QString lightStatus READ lightStatus NOTIFY statusChanged)
    Q_PROPERTY(QString status READ status NOTIFY statusChanged)
    Q_PROPERTY(bool synchronized READ synchronized NOTIFY statusChanged)
    // offline | connecting | authenticating | synchronizing | synchronized (signal 0002 Q1).
    // Derived from the socket and protocol state, never from a timer or the status prose.
    Q_PROPERTY(QString connectionPhase READ connectionPhase NOTIFY statusChanged)
    // The room's lamps as one group, and its scenes (protocol/light-groups-v1.md). Undefined
    // until the gateway has reported them in this session.
    //   lightGroups: { id, available, enabled, dimmable, any_on, level, mixed, pending, outcome,
    //                  tone, tones, tonePending, toneOutcome }
    //   and, from a gateway that can switch the room as one (light-room-v1):
    //                { switchable, all_on, switchEnabled, powerPending, powerRequested, powerOutcome }
    //   scenes:      { id, available, enabled, active, pending, outcome }
    Q_PROPERTY(QVariant lightGroups READ lightGroups NOTIFY lightGroupsChanged)
    Q_PROPERTY(QVariant scenes READ scenes NOTIFY lightGroupsChanged)
    // Rows of { id, available, enabled, power, muted, keys, lastKey, lastOutcome }, or undefined
    // until the gateway has reported a TV in this session. See protocol/tv-keys-v1.md.
    Q_PROPERTY(QVariant tvs READ tvs NOTIFY tvsChanged)
    // What is on the TV (tv-app-v1): { tv, front, recent: [{ app, at }], pins: [{ label, app }] }
    // or undefined until the gateway has reported it in this session. `front` is the app key in
    // front, or null when none of the TV's apps is. Never a title.
    Q_PROPERTY(QVariant tvApps READ tvApps NOTIFY tvAppsChanged)
    // A room of independent lights and its scenes (protocol/room-lights-v1.md), or undefined
    // until the gateway has reported them in this session:
    //   { lights: [{ id, label, area, available, on, level, tone, tones, mode, modes, enabled, pending }],
    //     scenes: [{ id, label, available, active, adjusted, enabled, pending }],
    //     room: { available, any_on, all_on }, enabled,
    //     pending: { target, kind, value } or null, outcome: { target, kind, value, result } or null }
    // result: sending | received | confirmed | unknown | not-sent.
    Q_PROPERTY(QVariant roomLights READ roomLights NOTIFY roomLightsChanged)
    // The front door's doorbell (protocol/doorbell-v1.md), or undefined until the gateway has
    // reported it in this session: { id, label, available, latest, recent }, where latest is the
    // newest event { id, kind, at, clip, clipUrl, clipState } or null, and recent the last eight
    // events, newest first (a ring and a person seen together each get their clip later, in
    // either order). clipUrl is a file: URL of the assembled GIF once every part has arrived,
    // else "". clipState is the tablet's own word for the clip: waiting (the gateway has none
    // yet) | loading | ready | none (it will not come).
    Q_PROPERTY(QVariant doorbell READ doorbell NOTIFY doorbellChanged)
    // Listening to and watching the door (protocol/doorbell-call-v1.md). Undefined until the
    // gateway says in this session that it takes calls; then
    //   { answerable, call, state: idle | connecting | live | ended | failed, reason, since }
    // since: this runtime's uptime in ms when the state was entered.
    // The newest picture and the loudness have their own signals, so a picture (8 a second)
    // never re-evaluates anything else.
    Q_PROPERTY(QVariant doorbellCall READ doorbellCall NOTIFY doorbellCallChanged)
    // Typing into the TV's open text box (protocol/tv-text-v1.md): { tv, link, field }, or
    // undefined until the gateway has sent a tv_text_state in this session (a lost session
    // forgets it: the gateway closes its keyboard connection with it). link: closed |
    // connecting | pairing | open | refused | unavailable; field: true | false | null, what the TV
    // last said about its own keyboard, null unless link is open.
    Q_PROPERTY(QVariant tvText READ tvText NOTIFY tvTextChanged)
    // The weather from RupertHome (protocol/home-data-v1.md), or undefined until the gateway has
    // reported it in this session: { state: fresh | stale, fetchedAt (UTC, ISO 8601), units: F | C,
    // current: { temp, condition, high, low }, daily: [{ date, high, low, condition }] }. Display only.
    Q_PROPERTY(QVariant weather READ weather NOTIFY weatherChanged)
    // Finding a title and opening it on this room's TV (protocol/tv-titles-v1.md): what the
    // gateway says of its TV's titles, { tv, services, opened, recent [, held] }, or undefined
    // until a tv_titles frame has arrived in this session.
    //   held:   present, and true, only while an uncertain open holds every later open; the
    //           held notice's button sends tvTitleResume().
    //   opened: { ref, title, service, at, by [, label] } or null: what a tablet of this room
    //           opened last. A past fact, never a playback state.
    //   recent: [{ ref, title, year, kind, service, at, keep, thumb [, label] }], newest first.
    // Pictures have their own property and signal, so one arriving never re-evaluates the rest:
    //   tvTitleThumbs: { handle: url }, the pictures held ("image://tv-title/<handle>") and, as
    //   "", the handles the gateway said have none. A handle not in it has not arrived.
    Q_PROPERTY(QVariant tvTitles READ tvTitles NOTIFY tvTitlesChanged)
    Q_PROPERTY(QVariant tvTitleThumbs READ tvTitleThumbs NOTIFY tvTitleThumbsChanged)
    Q_PROPERTY(QString doorbellCallFrame READ doorbellCallFrame NOTIFY doorbellCallFrameChanged)
    Q_PROPERTY(qreal doorbellCallLevel READ doorbellCallLevel NOTIFY doorbellCallLevelChanged)
public:
    explicit SurfaceTransport(SurfaceModel *, QObject *parent = nullptr);
    ~SurfaceTransport() override;
    // Every capability this runtime has, by name (capabilities.h). QML reaches each through
    // the registry; the properties below stay for code that reads the transport itself.
    CapabilityRegistry *capabilities() const { return registry; }
    // A frame decoder for one or more gateway frame types, owned by one capability.
    using Decoder = std::function<void(const QString &type, const QJsonObject &)>;
    // Registers the capability (if it is not yet) and sends it every frame of those types once
    // the session is synchronized. The transport's own frames (snapshot, pong, ack) are not
    // routed. False: a type already has a decoder, or the name is taken by another model.
    bool route(Capability *, const QStringList &frameTypes, const Decoder &);
    bool configure(const QString &path, QString &error);
    // Where to keep the gateway's last proven address. On 2026-12-12 a tablet on a working Wi-Fi
    // heard no multicast, so the gateway's .local name gave no usable address, and it stayed
    // offline although the gateway answered by address. With this set, an attempt by name that
    // fails is followed by one at the address the last session was proven on, turn about. The
    // certificate is checked for the same name either way, before the token is sent.
    void setAddressMemory(const QString &file) { addressFile = file; }
    QString status() const { return statusText; }
    bool synchronized() const { return ready; }
    QString connectionPhase() const { return phase; }
    void start();
    QVariantList lights() const;
    QString lightStatus() const { return lightStatusText; }
    Q_INVOKABLE void setLight(const QString &, bool);
    QVariant lightGroups() const;
    QVariant scenes() const;
    // One request at a time across the lamp switches, level, tone and scenes. Each is sent
    // once and does nothing unless the row is enabled right now.
    Q_INVOKABLE void setGroupLevel(const QString &group, int percent);
    Q_INVOKABLE void setGroupTone(const QString &group, const QString &tone);
    Q_INVOKABLE void setGroupPower(const QString &group, bool on);
    Q_INVOKABLE void setScene(const QString &scene);
    void setLightGroupsEnabled(bool on) { groupsEnabled = on; }
    QVariant tvs() const;
    // One key, once. False: nothing was sent (not connected, not offered, or too many keys
    // already waiting). True: handed to the gateway, which is not the TV having acted.
    Q_INVOKABLE bool tvKey(const QString &tv, const QString &key);
    QVariant tvApps() const { return tvAppsKnown ? QVariant(tvAppsState) : QVariant(); }
    // Take one app out of the TV's recents. False: nothing was sent (not connected, or not one
    // of the recents shown now).
    Q_INVOKABLE bool tvRecentRemove(const QString &tv, const QString &app);
    // Off unless the appliance asks for it: an older gateway refuses a client that
    // advertises a capability it does not know.
    // The room's own names beside its rows (room-names-v1): off unless the appliance asks for it.
    void setRoomNamesEnabled(bool on) { namesEnabled = on; }
    void setTvEnabled(bool on) { tvEnabled = on; }
    QVariant roomLights() const;
    // One request, once. False: nothing was sent (not connected, another light request
    // outstanding, or not something the room offers right now).
    Q_INVOKABLE bool roomLightSet(const QString &target, const QString &kind, const QVariant &value);
    // Off unless the appliance asks for it, for the same reason as the TV.
    void setRoomLightsEnabled(bool on) { roomEnabled = on; }
    QVariant doorbell() const;
    // Off unless the appliance asks for it, for the same reason as the TV. The tablet only
    // listens: the one thing it ever sends is a request for a clip it was told exists.
    void setDoorbellEnabled(bool on) { doorbellEnabled = on; }
    // Where assembled clips (and call pictures) are written: the session's runtime directory by default.
    void setClipDirectory(const QString &path) { clipDirectory = path; }
    QVariant doorbellCall() const;
    QString doorbellCallFrame() const { return callFrameUrl; }
    qreal doorbellCallLevel() const { return callLevel; }
    // Start a call (false: nothing was sent: not offered now), and hang up. Off unless the
    // appliance asks for it, as for the doorbell itself; it needs the doorbell.
    Q_INVOKABLE bool doorbellAnswer();
    Q_INVOKABLE void doorbellHangUp();
    void setDoorbellCallEnabled(bool on) { callEnabled = on; }
    // The family's messages (comms.h), off unless the appliance asks for it.
    class CommsCapability *messages() const { return family; }
    class GroceriesCapability *shopping() const { return groceries; }
    // One room's lights, scenes and state, checked (room-lights-v1; each room of house-v1); and what one
    // request against those rows says on the wire, undefined when it is not one to send.
    static bool roomRows(const QJsonObject &,QVariantList &lights,QVariantList &scenes,QVariantMap &room);
    static QJsonValue lightRequest(const QVariantList &lights,const QVariantList &scenes,const QString &target,const QString &kind,const QVariant &value);
    QVariant tvText() const { return tvTextKnown ? QVariant(tvTextState) : QVariant(); }
    // The keyboard slider opened (the gateway may connect to the TV) or is done with (it
    // disconnects); one line for the TV's open text box; the end of the input (runs the
    // search). Each false when nothing was sent: not connected, tv-text not advertised, not
    // this gateway's TV, a text request already out, or a line the contract does not take.
    // True means handed to the gateway; every text request then gets one tvTextResult.
    Q_INVOKABLE bool tvKeyboard(const QString &tv, bool open);
    Q_INVOKABLE bool tvTextSend(const QString &tv, const QString &text);
    Q_INVOKABLE bool tvTextEnd(const QString &tv);
    // Off unless the appliance asks for it (feature tv-text); advertised only with the TV.
    void setTvTextEnabled(bool on) { tvTextEnabled = on; }
    QVariant tvTitles() const { return tvTitlesKnown ? QVariant(tvTitlesState) : QVariant(); }
    QVariant tvTitleThumbs() const { return titleThumbUrls; }
    // One catalogue search (2 to 80 UTF-16 units, no control character), one at a time: its one
    // answer is tvTitleResults. Open one offer or recent on the TV, once, one at a time: its one
    // answer is tvTitleResult. Take a title out of the recents, or keep it. Each false when
    // nothing was sent: not connected, tv-titles not advertised, not the TV whose titles the
    // gateway reported, a request of that kind already out, or a ref this tablet was not given.
    // A tablet sends a ref back and nothing else: never an app id, a content id or an address.
    Q_INVOKABLE bool tvTitleSearch(const QString &tv, const QString &text);
    Q_INVOKABLE bool tvTitleOpen(const QString &tv, const QString &ref);
    Q_INVOKABLE bool tvTitleRemove(const QString &tv, const QString &ref);
    Q_INVOKABLE bool tvTitleKeep(const QString &tv, const QString &ref, bool keep);
    // "The TV is working": lift the hold an uncertain open left on this TV's titles
    // (tv_title_resume). False when nothing was sent. The answer is a tvTitles without `held`.
    Q_INVOKABLE bool tvTitleResume(const QString &tv);
    // Want one picture drawn, by the handle a result or a recent carried. True: it is held, or
    // it has been asked for (one tv_title_thumb_get at a time, the rest wait here). False: it
    // cannot be asked for now, or the gateway has said there is none. Never a URL: the tablet
    // fetches nothing.
    Q_INVOKABLE bool tvTitleThumb(const QString &tv, const QString &thumb);
    QVariant weather() const { return weatherState.isEmpty() ? QVariant() : QVariant(weatherState); }
    void setHomeDataEnabled(bool on) { homeDataEnabled = on; }
    // Off unless the appliance asks for it (feature tv-titles); advertised only with the TV.
    void setTvTitlesEnabled(bool on) { tvTitlesEnabled = on; }
    // Where a picture's checked JPEG bytes go (title_thumbs.h, an image provider): `put` is
    // false for bytes that do not decode to a picture within its bounds; `drop` forgets one.
    // Without a store no picture is held (tests, the probe): each is drawn as having none.
    struct ThumbStore { std::function<bool(const QString &handle, const QByteArray &jpeg)> put; std::function<void(const QString &handle)> drop; };
    void setTvTitleThumbStore(const ThumbStore &store) { titleThumbStore = store; }
signals:
    void statusChanged();
    // Per contract: lights (light-actions-v1), lightGroups and scenes (light-groups-v1),
    // roomLights (room-lights-v1), tvs and tvApps (tv-keys-v1), doorbell (doorbell-v1).
    void lightsChanged();
    void lightGroupsChanged();
    void roomLightsChanged();
    void tvsChanged();
    void tvAppsChanged();
    void doorbellChanged();
    // Once per new doorbell event id (kind: ring | person), never for an update of one already
    // seen, in this session or an earlier one.
    void doorbellEvent(const QString &id, const QString &kind);
    // Every result for a key this session sent: refused | expired | unavailable | sent |
    // unknown, then for a key with a reportable effect at most one confirmed | unconfirmed.
    void tvResult(const QString &action, const QString &key, const QString &outcome);
    void diagnostic(const QJsonObject &event);
    void doorbellCallChanged();
    void doorbellCallFrameChanged();
    void doorbellCallLevelChanged();
    // For the runtime's own player and wake keeper (doorbell_call_sound.h): the call's sound,
    // 100 ms at a time, 16 kHz 16-bit little-endian mono, in order; and whether a call is live.
    void doorbellCallAudio(const QByteArray &pcm);
    void doorbellCallLive(bool live);
    void tvTextChanged();
    // Every text request this session sent gets one: sent | unknown | not-sent | refused. One
    // with no answer in tv_text_result_timeout_ms, or out when the session is lost, is unknown.
    void tvTextResult(const QString &action, const QString &outcome);
    void tvTitlesChanged();
    void weatherChanged();
    void tvTitleThumbsChanged();
    // The one answer to the search this session sent. state: found | none | unavailable |
    // refused; a search with no answer in titleSearchMostMs, or out when the session is lost,
    // is unavailable. titles (only with found): [{ title, year, kind, description, thumb,
    // offers: [{ ref, service, link [, label] }] }], year and thumb null where the source has none.
    void tvTitleResults(const QString &search, const QString &state, const QVariantList &titles);
    // The one result of the open this session sent. outcome: opened | opened-app-only |
    // refused | not-sent | unknown, with the contract's reason. An open with no result in
    // tv_title_result_timeout_ms, or out when the session is lost, is unknown, reason
    // "no-result" (the tablet's own word), and is never sent again.
    void tvTitleResult(const QString &action, const QString &outcome, const QString &reason);
public:
    // Words for a person: some, at most this long, with no control or formatting character.
    static bool printable(const QJsonValue &, int most);
private:
    friend class SurfaceBindingTests;
    friend class CommsCapability;                 // comms-v1 keeps its state in its own file (comms.h)
    friend class GroceriesCapability;             // and so do groceries-v1 and house-v1 (household.h)
    friend class HouseCapability;
    friend class SceneSaveCapability;             // scene-save-v1 (household.h)
    friend class RecipesCapability;               // recipes-v1 (household.h)
    qint64 backlog() const { return sendProbe ? 0 : socket.bytesToWrite() + socket.encryptedBytesToWrite(); }
    void setStatus(const QString &);
    void setPhase(const QString &);
    void retry();
    void receive();
    void message(const QJsonObject &);
    // One decoder per contract (transport.cpp). Each ends the session on a frame out of bounds.
    void transportFrame(const QString &type, const QJsonObject &);
    void lightActionFrame(const QString &type, const QJsonObject &);
    void lightGroupFrame(const QString &type, const QJsonObject &);
    void roomLightFrame(const QString &type, const QJsonObject &);
    void tvFrame(const QString &type, const QJsonObject &);
    void doorbellFrame(const QString &type, const QJsonObject &);
    void tvTextFrame(const QString &type, const QJsonObject &);
    void tvTitlesFrame(const QString &type, const QJsonObject &);
    void homeDataFrame(const QString &type, const QJsonObject &);
    // A receipt for the light request outstanding on that contract; false: not its request.
    bool lightAck(const QString &id);
    bool groupAck(const QString &id);
    bool roomAck(const QString &id);
    // Which properties changed. The three light parts move together whenever a light request
    // starts or ends: one request at a time across them (lightBusy) sets every row's enabled.
    enum Part { LightsPart = 1, GroupsPart = 2, RoomPart = 4, TvsPart = 8, TvAppsPart = 16, DoorbellPart = 32, TvTextPart = 64, TvTitlesPart = 128, WeatherPart = 256,
                LightingParts = LightsPart | GroupsPart | RoomPart, AllParts = 511 };
    void changed(int parts, bool status = true);
    bool send(const QJsonObject &);
    void interaction(const QJsonObject &);
    void reportHealth();
    // Whether this machine has anything to reach the gateway from, so a session is ended the
    // moment its network is taken away (the tablet going to sleep) and a new one is started
    // the moment a network is back, instead of sitting out a back-off. See transport.cpp.
    enum Link { NoAddress = 0, CarrierLost = 1, Usable = 2 };
    void watchLink();
    void linkChanged();
    int scanLink();
    std::function<int()> linkProbe;
    QSet<QString> linkCarriers;                   // interfaces that have been usable
    QSocketNotifier *linkNotifier = nullptr;
    QTimer linkPoll;
    int linkFd = -1, link = Usable, hurry = 0;
    bool linkWatched = false;
    bool lightBusy() const;
    void roomLost();
    QVariantList roomLightRows, roomSceneRows;
    QVariantMap roomState, roomOutcome;
    QString roomEvent, roomTarget, roomKind;     // the one outstanding room-lights request, if any
    QJsonValue roomValue;
    bool roomEnabled = false, roomKnown = false;
    void groupSet(const QString &kind, const QString &key, const QJsonValue &value, const QString &target = QString());
    void groupLost();
    QVariantList groupStates, sceneStates;
    QString groupEvent, groupKind, groupKey;     // the one outstanding room request, if any
    QString groupTarget;                          // the group row it is for (a scene goes with the first row's id)
    QJsonValue groupValue;
    QHash<QString,QString> groupOutcomes;         // "level:<group>" | "tone:<group>" | "power:<group>" | "scene:<id>"
    bool groupsEnabled = false, groupsKnown = false;
    bool namesEnabled = false;
    struct TvAction { QString tv, key; qint64 at = 0; };
    void tvFinish(const QString &action, const TvAction &, const QString &outcome);
    QVariantList tvStates;
    QHash<QString,TvAction> tvPending, tvFollowUp;
    static int tvResultMost(const QString &key);     // how long a key's result is waited for, ms
    QHash<QString,QString> tvLastAction, tvLastKey, tvLastOutcome;
    bool tvEnabled = false, tvKnown = false, tvAppsKnown = false;
    QVariantMap tvAppsState;
    // ---- tv-text-v1 ----
    bool tvTextOn() const { return tvTextEnabled && tvEnabled; }
    bool tvTextOffered(const QString &tv) const;
    bool tvTextRequest(const QString &tv, const QString &action, const QString &text);
    void tvTextFinish(const QString &outcome);
    bool tvTextEnabled = false, tvTextKnown = false;
    QVariantMap tvTextState;
    QString tvTextAction, tvTextKind;             // the one text request out, if any
    qint64 tvTextAt = 0;
    // ---- home-data-v1 ----
    bool homeDataEnabled = false, groceriesEnabled = false, houseEnabled = false;
    QVariantMap weatherState;
    // ---- tv-titles-v1 ----
    // The tablet's own bounds: a search is given up after 20 s (the gateway answers within 6,
    // or 12 behind another tablet's), a picture after 12 s. Pictures held: every result of one
    // search and every recent, and two more (the contract's most of each, 40 today), so a list
    // scrolled back never asks twice; past that the one wanted longest ago goes first. As many
    // as the contract lets be outstanding may wait here to be asked for, one at a time.
    static constexpr int titleThumbsHeldMost = rupert_protocol::tv_title_results_most + rupert_protocol::tv_title_recent_most + 2;
    static constexpr int titleThumbsWaitingMost = rupert_protocol::tv_title_thumbs_outstanding_most;
    static constexpr qint64 titleSearchMostMs = 20000, titleThumbMostMs = 12000;
    bool tvTitlesOn() const { return tvTitlesEnabled && tvEnabled; }
    bool tvTitlesOffered(const QString &tv) const;
    void titleSearchFinish(const QString &state, const QVariantList &titles = {});
    void titleOpenFinish(const QString &outcome, const QString &reason);
    void titleThumbAsk();
    void titleThumbDone(const QString &thumb, const QByteArray &jpeg);
    void titlesLost();
    bool tvTitlesEnabled = false, tvTitlesKnown = false;
    QVariantMap tvTitlesState;
    QSet<QString> titleRecentRefs, titleRecentThumbs;   // what the last tv_titles carried
    QSet<QString> titleResultRefs, titleResultThumbs;   // what the last answered search carried
    QString titleSearch, titleAction;                   // the one search and the one open out, if any
    qint64 titleSearchAt = 0, titleActionAt = 0;
    ThumbStore titleThumbStore;
    QVariantMap titleThumbUrls;                         // handle -> url, or "" for none
    QStringList titleThumbsHeld;                        // handles with a picture, the one wanted longest ago first
    QStringList titleThumbsNone;                        // handles with none, oldest first
    QStringList titleThumbQueue;                        // handles waiting to be asked for, in order
    QString titleThumbAsked;                            // the one asked for now, or ""
    qint64 titleThumbAt = 0;
    // ---- doorbell-v1 ----
    // Bounds. A clip is at most 2 MiB in parts of at most 48 KiB, so at most 43 parts; a part's
    // frame (65,536 base64 characters plus its fields) is longer than the 64 KiB line every
    // other frame keeps to, so a session that advertised the doorbell takes lines up to 70,000.
    static constexpr int clipBytesMost = rupert_protocol::doorbell_clip_bytes_most, clipPartMost = rupert_protocol::doorbell_clip_part_bytes, clipPartsMost = rupert_protocol::doorbell_clip_parts_most;
    static constexpr int doorbellLineMost = rupert_protocol::tablet_doorbell_line_bytes_most, seenMost = 32, clipFilesMost = rupert_protocol::doorbell_events_kept, clipWaitMs = rupert_protocol::doorbell_clip_wait_ms;
    void doorbellLost();
    void clipAsk();
    void clipWant(const QString &id);
    void clipDone(const QString &state, const QString &url = QString());
    void clipFrame(const QJsonObject &);
    int lineMost() const { return doorbellEnabled ? doorbellLineMost : rupert_protocol::line_bytes_most - 1; }   // without its newline
    bool doorbellEnabled = false, doorbellKnown = false;
    QVariantMap doorbellState;                    // id, label, available
    QVariantList doorbellEvents;                  // the last clipFilesMost events, newest first; kept across sessions
    int eventAt(const QString &id) const;
    QHash<QString,QString> seenKinds;             // event id -> kind, for the last seenMost ids; kept across sessions
    QStringList seenOrder;                        // the same ids, oldest first
    QStringList clipAsked;                        // ids a clip was ever requested for; kept across sessions
    QStringList clipFiles;                        // assembled files, oldest first
    QStringList clipQueue;                        // ids whose clips wait for the one in flight, in order
    QString clipId;                               // the id whose clip is in flight, or ""
    QStringList clipAbandoned;                    // ids given up on while in flight: late parts are dropped
    int clipNext = 0, clipParts = -1;
    qint64 clipSince = 0;
    QByteArray clipBytes;
    QString clipDirectory;
    // ---- doorbell-call-v1 ----
    // A picture is at most 47,104 JPEG bytes and 100 ms of sound 3,200 bytes (a frame may carry
    // up to four times that). A live call ends here 5.5 minutes after it began, whatever the
    // gateway does (it ends them at 5); one that is still connecting after 90 s is given up.
    static constexpr int callJpegMost = rupert_protocol::call_jpeg_bytes_most, callPcmMost = rupert_protocol::call_pcm_bytes_most, callFramesKept = 3;
    static constexpr qint64 callLiveMostMs = 330000, callConnectMostMs = 90000;
    void callMessage(const QJsonObject &);
    void callSet(const QString &state, const QString &reason);
    void callLost();
    void callPicture(const QJsonObject &);
    void callSound(const QJsonObject &);
    void callClearFrames();
    bool callEnabled = false, callKnown = false, callAnswerable = false, callAwaitingFinal = false;
    QString callId, callState = "idle", callReason;
    qint64 callSince = 0;
    QStringList callFinished;                     // calls ended here: their late frames are dropped
    int callVideoSeq = 0, callAudioSeq = 0, callFrameCount = 0;
    QString callFrameUrl;
    QStringList callFrameFiles;
    qreal callLevel = 0;
    std::function<bool(const QJsonObject &)> sendProbe;   // tests only: stands in for the socket
    SurfaceModel *model;
    CapabilityRegistry *registry = nullptr;
    CommsCapability *family = nullptr;
    GroceriesCapability *groceries = nullptr;
    HouseCapability *house = nullptr;
    SceneSaveCapability *saving = nullptr;
    RecipesCapability *recipes = nullptr;
    bool commsEnabled = false;
    struct Route { Capability *capability; Decoder decode; };
    QHash<QString, Route> routes;                 // frame type -> its capability's decoder
    QSslSocket socket;
    QTimer reconnect, watchdog;
    QElapsedTimer lastReceive, uptime;
    QHash<QString, qint64> pending;
    // Requests given up on in this session (watchdog), newest last: their late acks are dropped.
    QStringList expired;
    static constexpr int expiredMost = 2 * rupert_protocol::pending_events_most;
    QSet<QString> executing;
    QHash<QString,bool> lightRequests;
    QVariantList lightStates;
    QHash<QString,QString> lightOutcomes;
    QString activeLightControl;
    QHash<QString,QString> lastLightView;
    QHash<QString,QString> lastLightReceived;   // what the log last said of each light, so it says only what changed
    QString lightStatusText;
    QString latestLightEvent;
    QString latestEvent;
    void rememberAddress();
    QString rememberedAddress() const;
    QString addressFile;
    bool byAddress = false;             // the next attempt, after one by name has failed
    QString host, peer, identity, token, statusText = "Offline · local changes only";
    QString phase = "offline";
    quint16 port = 0;
    bool configured = false, ready = false;
    int attempts = 0;
    qint64 lastHealth = 0;
    QByteArray buffer;
};
