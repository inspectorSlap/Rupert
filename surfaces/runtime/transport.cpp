#include "transport.h"
#include "comms.h"
#include "household.h"
#include <QFile>
#include <QDateTime>
#include <QFileInfo>
#include <QDir>
#include <QJsonDocument>
#include <QJsonParseError>
#include <QSslConfiguration>
#include <QUuid>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <QHostAddress>
#include <QNetworkInterface>
#include <QSocketNotifier>
#include <QSaveFile>
#include <QStandardPaths>
#include <QUrl>
#include <QtMath>
#include <QtEndian>
#include <cmath>
#ifdef Q_OS_LINUX
#include <sys/socket.h>
#include <unistd.h>
#endif
// Every id pattern, set and limit of the contracts comes from protocol_limits.h, generated from
// protocol/schemas (constants.json). Its patterns match the whole string (\A...\z): `$` would
// also take a trailing newline (protocol/schemas/DISAGREEMENTS.md, R2). Bounds that are the
// tablet's own (timeouts, what it keeps) stay here.
namespace P = rupert_protocol;
namespace {
const QRegularExpression &uuidPattern() { static const QRegularExpression p(QString::fromLatin1(P::uuid_pattern)); return p; }
const QRegularExpression &controlIdPattern() { static const QRegularExpression p(QString::fromLatin1(P::control_id_pattern)); return p; }
const QRegularExpression &nameIdPattern() { static const QRegularExpression p(QString::fromLatin1(P::name_id_pattern)); return p; }
const QRegularExpression &modeNamePattern() { static const QRegularExpression p(QString::fromLatin1(P::mode_name_pattern)); return p; }
const QRegularExpression &appKeyPattern() { static const QRegularExpression p(QString::fromLatin1(P::app_key_pattern)); return p; }
const QRegularExpression &doorbellEventIdPattern() { static const QRegularExpression p(QString::fromLatin1(P::doorbell_event_id_pattern)); return p; }
const QRegularExpression &titleRefPattern() { static const QRegularExpression p(QString::fromLatin1(P::title_ref_pattern)); return p; }
const QRegularExpression &calendarDatePattern() { static const QRegularExpression p(QString::fromLatin1(P::calendar_date_pattern)); return p; }
const QRegularExpression &utcSecondPattern() { static const QRegularExpression p(QString::fromLatin1(P::utc_second_pattern)); return p; }
bool matches(const QRegularExpression &pattern, const QString &text) { return pattern.match(text).hasMatch(); }
template <int N> QSet<QString> setOf(const char *const (&items)[N]) {
    QSet<QString> out; for (const auto *item : items) out.insert(QString::fromLatin1(item)); return out;
}
template <int N> QJsonArray arrayOf(const char *const (&items)[N]) {
    QJsonArray out; for (const auto *item : items) out.append(QString::fromLatin1(item)); return out;
}
}
namespace {
bool lightNames(const QJsonValue &v) {
    const auto list=v.toArray(); QSet<QString> seen;
    if (!v.isArray() || list.isEmpty() || list.size()>P::lights_most) return false;
    for (const auto &id : list) { if (!id.isString() || !matches(controlIdPattern(),id.toString()) || seen.contains(id.toString())) return false; seen.insert(id.toString()); }
    return true;
}
bool sceneLevels(const QJsonValue &v) {
    const auto list=v.toArray();
    if (!v.isArray() || list.isEmpty() || list.size()>2) return false;
    for (const auto &level : list) if (!level.isDouble() || level.toDouble()!=level.toInt() || level.toInt()<0 || level.toInt()>P::scene_level_most) return false;
    return true;
}
// The fields of room-names-v1 that this kind of row may have, taken off it so the rest is checked as ever. False: one
// is not what it may be. For a session that did not ask they stay on, and the row is refused for its size.
bool takeNames(QJsonObject &row, std::initializer_list<const char *> fields) {
    for (const auto *field : fields) {
        const QString name=QString::fromLatin1(field);
        if (!row.contains(name)) continue;
        const auto v=row.take(name);
        if (name=="lights" ? !lightNames(v) : name=="levels" ? !sceneLevels(v) : name=="season" ? !v.isString() || !matches(nameIdPattern(),v.toString()) : !SurfaceTransport::printable(v,P::room_name_most)) return false;
    }
    return true;
}
}
SurfaceTransport::SurfaceTransport(SurfaceModel *m, QObject *parent) : QObject(parent), model(m) {
    uptime.start();
    // The capability registry (capabilities.h). The order of registration is the order of the
    // words in the capabilities message this tablet sends its gateway: light-state-v1, then the
    // room's group, the TV, the room's lights, the doorbell, typing into the TV, the TV's titles,
    // the family's messages, RupertHome's display data, the groceries, the house, saving a scene, the recipes, the room's names and last the doorbell's call (constants.json capability_optional_order). A live gateway reads that
    // list, so the order does not change; a capability that is off adds no word.
    registry = new CapabilityRegistry(this);
    const auto flag = [](bool &on) { return Capability::Switch{[&on] { return on; }, [&on](bool value) { on = value; }}; };
    const auto by = [this](void (SurfaceTransport::*decoder)(const QString &, const QJsonObject &)) {
        return Decoder([this, decoder](const QString &type, const QJsonObject &frame) { (this->*decoder)(type, frame); });
    };
    route(new LightsCapability(this, {[] { return true; }, nullptr}), {"lighting", "action_result"}, by(&SurfaceTransport::lightActionFrame));
    route(new LightGroupsCapability(this, flag(groupsEnabled)), {"light_groups", "light_set_result"}, by(&SurfaceTransport::lightGroupFrame));
    route(new TvCapability(this, flag(tvEnabled)), {"tv", "tv_apps", "tv_result"}, by(&SurfaceTransport::tvFrame));
    route(new RoomLightsCapability(this, flag(roomEnabled)), {"room_lights", "room_light_result"}, by(&SurfaceTransport::roomLightFrame));
    route(new DoorbellCapability(this, flag(doorbellEnabled)), {"doorbell", "doorbell_event", "doorbell_clip"}, by(&SurfaceTransport::doorbellFrame));
    route(new TvTextCapability(this, flag(tvTextEnabled)), {"tv_text_state", "tv_text_result"}, by(&SurfaceTransport::tvTextFrame));
    route(new TvTitlesCapability(this, flag(tvTitlesEnabled)), {"tv_titles", "tv_title_results", "tv_title_result", "tv_title_thumb"}, by(&SurfaceTransport::tvTitlesFrame));
    family = new CommsCapability(this, flag(commsEnabled));
    route(family, {"comms", "comms_messages", "comms_message", "comms_refused", "comms_media"},
          [this](const QString &type, const QJsonObject &frame) { family->frame(type, frame); });
    connect(family, &CommsCapability::diagnostic, this, &SurfaceTransport::diagnostic);
    route(new HomeDataCapability(this, flag(homeDataEnabled)), {"home_data"}, by(&SurfaceTransport::homeDataFrame));
    groceries = new GroceriesCapability(this, flag(groceriesEnabled));
    route(groceries, {"groceries", "groceries_list", "groceries_shops", "groceries_cart", "groceries_order", "groceries_found", "groceries_picture", "groceries_refused"},
          [this](const QString &type, const QJsonObject &frame) { groceries->frame(type, frame); });
    connect(groceries, &GroceriesCapability::diagnostic, this, &SurfaceTransport::diagnostic);
    house = new HouseCapability(this, flag(houseEnabled));
    route(house, {"house", "house_result"}, [this](const QString &type, const QJsonObject &frame) { house->frame(type, frame); });
    // Saving a scene (scene-save-v1): offered with any of the light contracts, never switched on its own.
    saving = new SceneSaveCapability(this, {[this] { return roomEnabled || groupsEnabled || houseEnabled; }, nullptr});
    route(saving, {"scene_saves", "scene_save_result"}, [this](const QString &type, const QJsonObject &frame) { saving->frame(type, frame); });
    // The recipes sent to the kitchen (recipes-v1): with a room's own lights, never switched on its own.
    recipes = new RecipesCapability(this, {[this] { return roomEnabled; }, nullptr});
    route(recipes, {"recipes", "recipe", "recipe_none"}, [this](const QString &type, const QJsonObject &frame) { recipes->frame(type, frame); });
    // The room's own names beside its rows (room-names-v1): it has no frame of its own.
    registry->add(new RoomNamesCapability(this, flag(namesEnabled)));
    route(new DoorbellCallCapability(this, flag(callEnabled)), {"doorbell_call_ready", "doorbell_call", "doorbell_call_video", "doorbell_call_audio"},
          [this](const QString &, const QJsonObject &frame) { callMessage(frame); });
    registry->add(new RupertLifeCapability(this, model));
    registry->add(new SystemCapability(this));
    connect(this,&SurfaceTransport::statusChanged,this,[this] {
        for (const auto &entry : lights()) {
            const auto row=entry.toMap();const auto control=row.value("id").toString();
            const QString signature=QString::number(row.value("on").toBool())+QString::number(row.value("pending").toBool())+QString::number(row.value("enabled").toBool())+QString::number(row.value("available").toBool());
            if (lastLightView.value(control)==signature) continue;
            lastLightView[control]=signature;
            emit diagnostic({{"event","light_trace"},{"stage","tablet_view"},{"control",control},
                {"displayed_on",row.value("on").toBool()},{"pending",row.value("pending").toBool()},
                {"enabled",row.value("enabled").toBool()},{"available",row.value("available").toBool()},
                {"utc",QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},{"uptime_ms",uptime.elapsed()}});
        }
    });
    reconnect.setSingleShot(true);
    socket.setReadBufferSize(65537);
    connect(&reconnect, &QTimer::timeout, this, &SurfaceTransport::start);
    connect(&socket, &QSslSocket::encrypted, this, [this] {
        lastReceive.restart();
        setPhase("authenticating");
        setStatus("TLS verified · authenticating");
        send({{"v",1},{"type","hello"},{"device_id",identity},{"token",token}});
    });
    connect(&socket, &QSslSocket::readyRead, this, &SurfaceTransport::receive);
    connect(&socket, &QSslSocket::disconnected, this, &SurfaceTransport::retry);
    connect(&socket, &QSslSocket::errorOccurred, this, [this](QAbstractSocket::SocketError) { retry(); });
    connect(&socket, &QSslSocket::sslErrors, this, [this](const QList<QSslError> &) {
        // Never ignore certificate/hostname/expiry failures.
        retry();
    });
    connect(model, &SurfaceModel::eventEmitted, this, &SurfaceTransport::interaction);
    watchdog.setInterval(1000);
    connect(&watchdog, &QTimer::timeout, this, [this] {
        if (!lastReceive.isValid()) return;
        if (lastReceive.elapsed() > (ready ? 15000 : 5000)) { retry(); return; }
        const auto now = uptime.elapsed();
        const auto ids = pending.keys();
        for (const auto &id : ids) if (now - pending.value(id) > (executing.contains(id) ? P::execution_timeout_ms : P::receipt_timeout_ms)) {
            if (lightRequests.contains(id)) { lightOutcomes[activeLightControl]="unknown"; lightStatusText="Light result unknown · no automatic replay"; lightRequests.remove(id); executing.remove(id); }
            if (id == groupEvent) { groupLost(); executing.remove(id); }
            if (id == roomEvent) { roomLost(); executing.remove(id); }
            // Its receipt may still be on its way (behind a doorbell clip, say): remembered, so a
            // late ack is dropped instead of ending the session.
            expired.append(id); while (expired.size() > expiredMost) expired.removeFirst();
            pending.remove(id); setStatus("Gateway result unknown · no automatic replay");
            emit diagnostic({{"event","delivery_unknown"},{"event_id",id}});
            changed(LightingParts);
        }
        // A key with no result in time is unknown. It is never sent again.
        for (const auto &id : tvPending.keys()) if (now - tvPending.value(id).at > tvResultMost(tvPending.value(id).key)) tvFinish(id, tvPending.take(id), "unknown");
        for (const auto &id : tvFollowUp.keys()) if (now - tvFollowUp.value(id).at > P::tv_waking_result_timeout_ms) tvFollowUp.remove(id);
        // A text request with no result in time is unknown, and is never sent again.
        if (!tvTextAction.isEmpty() && now - tvTextAt > P::tv_text_result_timeout_ms) tvTextFinish("unknown");
        // A search with no answer in time could not be made; an open with no result in time is
        // unknown and is never sent again; a picture that has not come is drawn as none.
        if (!titleSearch.isEmpty() && now - titleSearchAt > titleSearchMostMs) titleSearchFinish("unavailable");
        if (!titleAction.isEmpty() && now - titleActionAt > P::tv_title_result_timeout_ms) titleOpenFinish("unknown", "no-result");
        if (!titleThumbAsked.isEmpty() && now - titleThumbAt > titleThumbMostMs) titleThumbDone(titleThumbAsked, QByteArray());
        // A doorbell clip that has not arrived in time is given up on, never asked for again;
        // any part of it that still arrives is dropped.
        if (!clipId.isEmpty() && now - clipSince > clipWaitMs) {
            clipAbandoned.append(clipId); while (clipAbandoned.size() > clipFilesMost) clipAbandoned.removeFirst();
            emit diagnostic({{"event","doorbell_clip"},{"result","timeout"}});
            clipDone("none");
        }
        // A call that has gone on too long here is hung up here, whatever the gateway does.
        if ((callState == "live" && now - callSince > callLiveMostMs) || (callState == "connecting" && now - callSince > callConnectMostMs)) {
            const bool connecting = callState == "connecting";
            emit diagnostic({{"event","doorbell_call"},{"result","local-limit"}});
            doorbellHangUp();
            if (connecting) callSet("failed","timeout");
        }
        if (ready) {
            send({{"v",1},{"type","ping"}});
            if (ready && uptime.elapsed() - lastHealth >= 10000) reportHealth();
        }
    });
}
SurfaceTransport::~SurfaceTransport() {
    // QSslSocket is a member: disconnect before later-declared state is destroyed.
    QObject::disconnect(&socket, nullptr, this, nullptr);
    reconnect.stop(); watchdog.stop(); linkPoll.stop(); socket.abort();
    // Assembled doorbell clips live only as long as this runtime.
    for (const auto &file : std::as_const(clipFiles)) QFile::remove(file);
    for (const auto &file : std::as_const(callFrameFiles)) QFile::remove(file);
#ifdef Q_OS_LINUX
    if (linkFd >= 0) ::close(linkFd);
#endif
}
// ---- the network under the session -------------------------------------------------------
// Measured on a tablet: after a wake, Wi-Fi had its address back
// 3.2 to 3.6 s after the kernel resumed, and the gateway session 2 to 4.4 s after that. The
// second part was this class waiting out its own back-off, started by attempts made while
// there was no network yet. So: watch for the address, and connect when it arrives.
//
// Usable: an interface other than loopback that is up, has a carrier and holds an address
// that is not link-local. The USB gadget interface keeps its address with no cable, so an
// address alone is not enough.
// CarrierLost: an interface that was usable still holds its address but has no carrier: a
// Wi-Fi roam. The session is left to the socket, as before; it usually survives.
// NoAddress: nothing that was usable holds an address. This is what suspend does (the
// network manager removes the address just before the kernel sleeps), and a TCP session
// cannot outlive it.
int SurfaceTransport::scanLink() {
    bool kept = false;
    const auto all = QNetworkInterface::allInterfaces();
    for (const auto &i : all) {
        const auto flags = i.flags();
        if ((flags & QNetworkInterface::IsLoopBack) || !(flags & QNetworkInterface::IsUp)) continue;
        bool addressed = false;
        const auto entries = i.addressEntries();
        for (const auto &e : entries) if (!e.ip().isLoopback() && !e.ip().isLinkLocal()) { addressed = true; break; }
        if (!addressed) continue;
        if (flags & QNetworkInterface::IsRunning) { linkCarriers.insert(i.name()); return Usable; }
        if (linkCarriers.contains(i.name())) kept = true;
    }
    return kept ? CarrierLost : NoAddress;
}
void SurfaceTransport::watchLink() {
    if (linkWatched) return;
    linkWatched = true;
    if (!linkProbe) linkProbe = [this] { return scanLink(); };
    link = linkProbe();
#ifdef Q_OS_LINUX
    // A routing-netlink socket used only as a doorbell: the kernel writes to it when a link
    // or an address changes. Nothing read from it is interpreted. The three constants and the
    // address layout are kernel ABI (linux/netlink.h, linux/rtnetlink.h), spelled out so the
    // build needs no kernel headers.
    struct { sa_family_t family; unsigned short pad; quint32 pid; quint32 groups; } address{};
    address.family = AF_NETLINK; address.groups = 0x1 | 0x10 | 0x100;      // link, IPv4 address, IPv6 address
    const int fd = ::socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, 0 /* NETLINK_ROUTE */);
    if (fd >= 0 && ::bind(fd, reinterpret_cast<const sockaddr *>(&address), sizeof address) == 0) {
        linkFd = fd;
        linkNotifier = new QSocketNotifier(fd, QSocketNotifier::Read, this);
        connect(linkNotifier, &QSocketNotifier::activated, this, [this] {
            char discard[4096];
            while (::recv(linkFd, discard, sizeof discard, 0) > 0) {}
            linkChanged();
        });
        return;
    }
    if (fd >= 0) ::close(fd);
#endif
    // No doorbell (a desktop build, or the socket was refused): look twice a second.
    linkPoll.setInterval(500);
    connect(&linkPoll, &QTimer::timeout, this, &SurfaceTransport::linkChanged);
    linkPoll.start();
}
void SurfaceTransport::linkChanged() {
    if (!linkProbe) return;
    const int now = linkProbe();
    if (now == link) return;
    link = now;
    emit diagnostic({{"event","link"},{"state",now == Usable ? "usable" : now == CarrierLost ? "carrier_lost" : "no_address"}});
    if (!configured || now == CarrierLost) return;
    if (now == NoAddress) {
        // Ends the session and marks anything outstanding unknown. Nothing is replayed.
        // retry() does nothing if a back-off is already running.
        if (ready || phase != "offline") retry();
        return;
    }
    // The network is back. A session that survived, or an attempt that is already getting
    // answers, is left alone.
    if (ready || phase == "authenticating" || phase == "synchronizing") return;
    if (!reconnect.isActive()) retry();      // an attempt begun with no network: abandon it
    // Connect now, and let the next few failures retry quickly: name lookup can lag the
    // address by a moment. After those the ordinary back-off applies again.
    attempts = 0; hurry = 3;
    reconnect.start(0);
}
bool SurfaceTransport::configure(const QString &path, QString &error) {
    QFile file(path);
    const auto perms = QFileInfo(path).permissions();
    if (perms & (QFile::ReadGroup | QFile::ReadOther | QFile::WriteGroup | QFile::WriteOther)) {
        error = "Transport config must be owner-only"; return false;
    }
    if (!file.open(QIODevice::ReadOnly)) { error = "Cannot read transport config"; return false; }
    const auto bytes = file.read(8193);
    QJsonParseError parse;
    const auto doc = QJsonDocument::fromJson(bytes, &parse);
    if (bytes.size() > 8192 || parse.error != QJsonParseError::NoError || !doc.isObject()) { error = "Invalid transport config"; return false; }
    const auto c = doc.object();
    host = c.value("host").toString(); peer = c.value("server_name").toString();
    identity = c.value("device_id").toString(); token = c.value("token").toString();
    const int n = c.value("port").toInt();
    if (host.isEmpty() || host.size() > 253 || peer.isEmpty() || peer.size() > 253 || n < 1 || n > 65535 ||
        !QRegularExpression(QString::fromLatin1(P::device_id_pattern)).match(identity).hasMatch() ||
        !QRegularExpression(QString::fromLatin1(P::device_token_pattern)).match(token).hasMatch()) { error = "Invalid transport settings"; return false; }
    const auto cas = QSslCertificate::fromPath(c.value("ca_file").toString());
    if (cas.isEmpty()) { error = "Cannot load trusted CA"; return false; }
    auto ssl = QSslConfiguration::defaultConfiguration();
    ssl.setCaCertificates(cas); ssl.setPeerVerifyMode(QSslSocket::VerifyPeer); ssl.setProtocol(QSsl::TlsV1_2OrLater);
    socket.setSslConfiguration(ssl); socket.setPeerVerifyName(peer);
    port = quint16(n); configured = true; return true;
}
// The one place the phase changes. "synchronized" is set only where `ready` becomes true and
// every path that clears `ready` sets another phase, so the two can never disagree.
void SurfaceTransport::setPhase(const QString &next) {
    if (phase == next) return;
    phase = next;
    emit diagnostic({{"event","connection_phase"},{"phase",next}});
    changed(AllParts);                  // `ready`, and so every row's enabled, follows the phase
}
void SurfaceTransport::setStatus(const QString &s) {
    statusText = s; emit statusChanged();
    emit diagnostic({{"event","transport_status"},{"status",s}});
}
void SurfaceTransport::start() {
    if (!configured) return;
    watchLink();
    buffer.clear(); ready = false; lastReceive.start(); watchdog.start();
    setPhase("connecting");
    setStatus("Connecting to development gateway");
    const QString known = byAddress ? rememberedAddress() : QString();
    byAddress = !byAddress;             // turn about until a session is proven
    if (!known.isEmpty()) emit diagnostic({{"event","connect"},{"by","remembered_address"}});
    socket.connectToHostEncrypted(known.isEmpty() ? host : known, port, peer);
}
// One small owner-only file beside the interface cache: the name this tablet was given and the
// IPv4 address its last proven session was on. Never logged.
QString SurfaceTransport::rememberedAddress() const {
    QFile file(addressFile);
    if (addressFile.isEmpty() || !file.open(QIODevice::ReadOnly)) return {};
    const auto o = QJsonDocument::fromJson(file.read(513)).object();
    const QHostAddress address(o.value("address").toString());
    if (o.value("host").toString() != host || address.protocol() != QAbstractSocket::IPv4Protocol) return {};
    return address.toString();
}
void SurfaceTransport::rememberAddress() {
    byAddress = false;
    bool v4 = false;
    const QHostAddress address(socket.peerAddress().toIPv4Address(&v4));
    if (addressFile.isEmpty() || !v4 || rememberedAddress() == address.toString()) return;
    QSaveFile file(addressFile);
    const auto bytes = QJsonDocument(QJsonObject{{"host",host},{"address",address.toString()}}).toJson(QJsonDocument::Compact);
    const bool kept = file.open(QIODevice::WriteOnly) && file.setPermissions(QFile::ReadOwner | QFile::WriteOwner)
        && file.write(bytes) == bytes.size() && file.commit();
    emit diagnostic({{"event","gateway_address"},{"result",kept ? "remembered" : "not_kept"}});
}
void SurfaceTransport::retry() {
    if (reconnect.isActive()) return;
    ready = false;
    // After the network has just come back (linkChanged) up to three failures retry after
    // 300 ms. Otherwise 1, 2, 4 ... 30 s.
    const int base = hurry > 0 ? 300 : qMin(30000, 1000 * (1 << qMin(attempts++, 5)));
    if (hurry > 0) --hurry;
    const int delay = base + int(QRandomGenerator::global()->bounded(250));
    emit diagnostic({{"event","retry_scheduled"},{"delay_ms",delay}});
    reconnect.start(delay); watchdog.stop();
    if (!pending.isEmpty()) emit diagnostic({{"event","delivery_unknown"},{"count",pending.size()}});
    if (!lightRequests.isEmpty()) { lightOutcomes[activeLightControl]="unknown"; lightStatusText="Light result unknown · reconnecting without replay"; }
    // The room request, if one was outstanding, may or may not have been carried out. The
    // next session shows no room controls until the gateway reports them again.
    groupLost(); groupsKnown = false;
    roomLost(); roomKnown = false; roomOutcome.clear();
    // Nothing of the old session arrives on the next: a receipt for an id it never sent ends it.
    pending.clear(); executing.clear(); lightRequests.clear(); expired.clear(); buffer.clear(); socket.abort();
    // Whatever was on its way to the TV may or may not have arrived. The next session starts
    // with no TV until the gateway reports one again.
    const auto lost = tvPending; tvPending.clear(); tvFollowUp.clear(); tvKnown = false;
    tvAppsKnown = false; tvAppsState.clear();
    // The doorbell is unknown until reported again. A clip on its way is lost with the session
    // and is not asked for again. The events seen, and the newest one, are kept: an event the
    // next session repeats is an update, never a second ring.
    doorbellLost();
    callLost();
    for (auto it = lost.constBegin(); it != lost.constEnd(); ++it) tvFinish(it.key(), it.value(), "unknown");
    // The keyboard connection ends with the session; a text request out may or may not have
    // reached the TV.
    tvTextKnown = false; tvTextState.clear();
    if (!tvTextAction.isEmpty()) tvTextFinish("unknown");
    // The TV's titles are unknown until reported again; a search out could not be made and an
    // open out may or may not have reached the TV. Pictures already held are kept.
    titlesLost();
    family->lost();
    groceries->lost();
    house->lost();
    saving->lost();
    recipes->lost();
    weatherState.clear();
    // Backing off with no socket: offline until the reconnect timer starts the next attempt.
    changed(AllParts, false);           // everything above was forgotten; statusChanged follows
    setPhase("offline");
    setStatus("Offline · cached interface · no action replay");
}
bool SurfaceTransport::lightBusy() const {
    return !lightRequests.isEmpty() || !groupEvent.isEmpty() || !roomEvent.isEmpty() || house->busy() || saving->busy();
}
bool SurfaceTransport::send(const QJsonObject &obj) {
    if (sendProbe) return sendProbe(obj);
    const auto bytes = QJsonDocument(obj).toJson(QJsonDocument::Compact) + '\n';
    if (!socket.isEncrypted() || bytes.size() > P::line_bytes_most || socket.bytesToWrite() + socket.encryptedBytesToWrite() > 131072) { retry(); return false; }
    if (socket.write(bytes) != bytes.size()) { retry(); return false; }
    return true;
}
void SurfaceTransport::receive() {
    while (socket.bytesAvailable()) {
        const auto part = socket.read(qMin<qint64>(4096, socket.bytesAvailable()));
        // The gateway closes without a byte on a bad credential, so its first reply means
        // the hello was accepted and the first snapshot is arriving.
        if (!ready && phase == "authenticating" && !part.isEmpty()) setPhase("synchronizing");
        buffer += part;
        int pos;
        while ((pos = buffer.indexOf('\n')) >= 0) {
            if (pos > lineMost()) { retry(); return; }
            const auto line = buffer.left(pos); buffer.remove(0,pos+1);
            QJsonParseError parse;
            const auto doc = QJsonDocument::fromJson(line, &parse);
            if (parse.error != QJsonParseError::NoError || !doc.isObject()) { retry(); return; }
            message(doc.object());
            if (reconnect.isActive()) return;
        }
        if (buffer.size() > lineMost()) { retry(); return; }
    }
}
// ---- frames from the gateway, one decoder per contract ---------------------------------------
// message() checks the version and the session, then hands each frame type to the decoder of its
// contract. A frame no decoder takes, or one out of its contract's bounds, ends the session.
// Each decoder notifies the properties it changed (changed()); statusChanged follows every change.
void SurfaceTransport::message(const QJsonObject &m) {
    if (m.value("v") != QJsonValue(1)) { retry(); return; }
    const auto type = m.value("type").toString();
    // The snapshot is the one frame taken before the session is synchronized.
    if (type == "snapshot") { transportFrame(type, m); return; }
    if (!ready) { retry(); return; }
    if (type == "pong" || type == "ack") { transportFrame(type, m); return; }
    // Every other frame belongs to one capability (route()); a type no capability takes ends
    // the session.
    const auto r = routes.constFind(type);
    if (r != routes.constEnd()) { r->decode(type, m); return; }
    retry();
}
bool SurfaceTransport::route(Capability *capability, const QStringList &frameTypes, const Decoder &decode) {
    static const QStringList own{"snapshot", "pong", "ack"};
    if (!capability || !decode || frameTypes.isEmpty()) return false;
    for (const auto &type : frameTypes) if (type.isEmpty() || own.contains(type) || routes.contains(type)) return false;
    if (registry->find(capability->name()) != capability && !registry->add(capability)) return false;
    for (const auto &type : frameTypes) { routes.insert(type, {capability, decode}); capability->frameTypes.append(type); }
    return true;
}
void SurfaceTransport::changed(int parts, bool status) {
    if (parts & LightsPart) emit lightsChanged();
    if (parts & GroupsPart) emit lightGroupsChanged();
    if (parts & RoomPart) emit roomLightsChanged();
    if (parts & TvsPart) emit tvsChanged();
    if (parts & TvAppsPart) emit tvAppsChanged();
    if (parts & DoorbellPart) emit doorbellChanged();
    if (parts & TvTextPart) emit tvTextChanged();
    if (parts & TvTitlesPart) emit tvTitlesChanged();
    if (parts & WeatherPart) emit weatherChanged();
    if (status) emit statusChanged();
}
// transport-v1: snapshot, pong and the receipt (ack) of an interaction or a light request.
void SurfaceTransport::transportFrame(const QString &type, const QJsonObject &m) {
    if (type == "snapshot" && m.size() == 3 && m.value("interface").isObject()) {
        // Do not replace controls while an interaction has an uncertain result.
        if (pending.size() > lightRequests.size() + (groupEvent.isEmpty() ? 0 : 1) + (roomEvent.isEmpty() ? 0 : 1)) { retry(); return; }
        const bool initial = !ready;
        QString error;
        if (!model->accept(QJsonDocument(m.value("interface").toObject()).toJson(QJsonDocument::Compact), error)) { retry(); return; }
        ready = true; attempts = 0; hurry = 0; lastReceive.restart();
        if (initial) rememberAddress();
        setPhase("synchronized");
        // Every advertised capability's words, in registration order: light-state-v1 always;
        // then light-group-v1 and light-room-v1 (the room capability brings room power and its
        // two row fields with it; a gateway without a room entity simply never sends them);
        // tv-key-v1 and tv-app-v1; room-lights-v1; doorbell-v1; tv-text-v1 and tv-titles-v1, each only with the TV;
        // and the doorbell's call, doorbell-call-v1, only with the doorbell. An older gateway refuses a list it does not know, so each optional one
        // is off unless the appliance asks for it.
        const auto actions = QJsonArray::fromStringList(registry->advertisedActions());
        if (initial && !send({{"v",1},{"type","capabilities"},{"runtime",P::runtime_name},
                   {"schema_versions",QJsonArray{P::schema_versions[0]}}, {"controls",arrayOf(P::control_kinds)},
                   {"actions",actions}})) return;
        if (initial) reportHealth();
        if (!ready) return;
        setStatus("Gateway connected · interface synchronized");
        emit diagnostic({{"event",initial ? "gateway_snapshot_applied" : "gateway_live_snapshot_applied"}}); return;
    }
    if (type == "pong" && m.size() == 2) { lastReceive.restart(); return; }
    if (type == "ack" && m.size()==5 && m.value("outcome")==QJsonValue("received") && m.value("execution")==QJsonValue("pending")) {
        // A receipt for the one light request outstanding: whichever contract it went out on.
        const auto id=m.value("event_id").toString();
        if (roomAck(id) || groupAck(id) || lightAck(id) || house->ack(id) || saving->ack(id)) return;
        // Late, for a request this tablet already gave up on: it stays unknown, nothing changes.
        // The result that may follow is ignored too, as for any request no longer waited on.
        if (expired.contains(id)) {
            lastReceive.restart();
            emit diagnostic({{"event","late_ack"},{"event_id",id}});
            return;
        }
        retry();                                                   // an id this session never sent
        return;
    }
    if (type == "ack" && m.size() == 5 && m.value("outcome") == QJsonValue("received") && m.value("execution") == QJsonValue("mock-only")) {
        const auto id = m.value("event_id").toString();
        if (!matches(uuidPattern(),id)) { retry(); return; }
        if (pending.remove(id)) {
            if (id == latestEvent) setStatus("Gateway received event · mock adapter · no real action");
            emit diagnostic({{"event","gateway_ack"},{"event_id",id}});
        }
        lastReceive.restart(); return;
    }
    retry();
}
// light-actions-v1: the lamps' states and a switch's result.
void SurfaceTransport::lightActionFrame(const QString &type, const QJsonObject &m) {
    if (type == "lighting" && m.size() == 3 && m.value("lights").isArray()) {
        const auto rows=m.value("lights").toArray();
        // Up to three lights: a room's two lamps and one more room light (light-state-v1).
        if (rows.size()>P::lights_most) { retry(); return; }
        QVariantList next; QSet<QString> ids;
        for (const auto &row : rows) {
            const auto r=row.toObject(); const auto id=r.value("id").toString();
            if (r.size()!=4 || !matches(controlIdPattern(),id) || ids.contains(id) ||
                !r.value("label").isString() || r.value("label").toString().isEmpty() || r.value("label").toString().size()>P::light_label_most || !r.value("available").isBool() ||
                (r.value("available").toBool() ? !r.value("on").isBool() : !r.value("on").isNull())) { retry(); return; }
            ids.insert(id); next.append(r.toVariantMap());
            // The states come every few seconds, changed or not: only a change is logged.
            const QString said=r.value("available").toBool() ? (r.value("on").toBool() ? "on" : "off") : "unavailable";
            if (lastLightReceived.value(id)==said) continue;
            lastLightReceived[id]=said;
            emit diagnostic({{"event","light_trace"},{"stage","tablet_state_received"},{"control",id},
                {"observed",r.value("on")},{"available",r.value("available")},
                {"utc",QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},{"uptime_ms",uptime.elapsed()}});
        }
        for (const auto &key : lightOutcomes.keys()) {
            bool present=false; for (const auto &entry : next) if (entry.toMap().value("id").toString()==key) present=true;
            if (!present) lightOutcomes.remove(key);
        }
        lastReceive.restart();if (lightStates!=next) { lightStates=next;changed(LightsPart); }return;
    }
    if (type == "action_result" && m.size()==5) {
        const auto id=m.value("event_id").toString();const auto execution=m.value("execution").toString();const auto observed=m.value("observed");
        static const auto executions=setOf(P::light_executions);
        if (!matches(uuidPattern(),id) || !executions.contains(execution) || !(observed.isNull() || observed.isBool()) || (execution=="state-confirmed" && !observed.isBool())) { retry(); return; }
        if (pending.contains(id)) {
            if (!executing.contains(id) || !lightRequests.contains(id) || (execution=="state-confirmed" && observed.toBool()!=lightRequests.value(id))) { retry();return; }
            lightOutcomes[activeLightControl]=execution=="state-confirmed" ? "confirmed" : "unknown";
            if (id==latestLightEvent) lightStatusText=execution=="state-confirmed" ? "Home Assistant reports light " + QString(observed.toBool()?"on":"off") : "Light result unknown · no automatic replay";
            // The result contains a newer backend observation than the pre-action poll.
            if (observed.isBool()) for (auto &entry : lightStates) {
                auto row=entry.toMap();
                if (row.value("id").toString()==activeLightControl) {row["on"]=observed.toBool();row["available"]=true;entry=row;}
            }
            pending.remove(id);executing.remove(id);lightRequests.remove(id);
            emit diagnostic({{"event","light_action_result"},{"execution",execution}});
            emit diagnostic({{"event","light_trace"},{"stage","tablet_result"},{"event_id",id},{"execution",execution},{"observed",observed},
                             {"utc",QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},{"uptime_ms",uptime.elapsed()}});
        }
        lastReceive.restart();changed(LightingParts);return;
    }
    retry();
}
bool SurfaceTransport::lightAck(const QString &id) {
    if (!lightRequests.contains(id) || !pending.contains(id)) return false;
    if (!executing.contains(id)) { executing.insert(id); pending[id]=uptime.elapsed(); }
    lightOutcomes[activeLightControl]="received";
    if (id==latestLightEvent) lightStatusText="Request received · waiting for light state";
    lastReceive.restart(); changed(LightsPart); return true;
}
// light-groups-v1: the room's group rows and scenes, and a request's result.
void SurfaceTransport::lightGroupFrame(const QString &type, const QJsonObject &m) {
    if (type == "light_groups" && m.size() == 4 && m.value("groups").isArray() && m.value("scenes").isArray()) {
        const auto &idPattern=controlIdPattern(), &namePattern=nameIdPattern();
        const auto groups=m.value("groups").toArray(), scenes=m.value("scenes").toArray();
        if (!groupsEnabled || groups.size()>P::light_groups_rows_most || scenes.size()>P::light_groups_scenes_most) { retry(); return; }
        QVariantList nextGroups, nextScenes; QSet<QString> ids;
        for (const auto &entry : groups) {
            auto r=entry.toObject(); const auto id=r.value("id").toString();
            if (namesEnabled && !takeNames(r,{"lights"})) { retry(); return; }
            const auto level=r.value("level"), tone=r.value("tone"), tones=r.value("tones");
            // Eight fields, or ten from a gateway that can switch the room as one.
            const bool roomFields=r.size()==10;
            if (roomFields && (!r.value("switchable").isBool() || !r.value("all_on").isBool() ||
                (r.value("all_on").toBool() && !r.value("any_on").toBool()) || (!r.value("available").toBool() && r.value("switchable").toBool()))) { retry(); return; }
            if ((r.size()!=8 && !roomFields) || !idPattern.match(id).hasMatch() || ids.contains(id) || !r.value("available").isBool() || !r.value("dimmable").isBool() ||
                !r.value("any_on").isBool() || !r.value("mixed").isBool() || !tones.isArray() || tones.toArray().size()>P::light_groups_tones_most ||
                !(level.isNull() || (level.isDouble() && level.toDouble()>=P::level_least && level.toDouble()<=P::level_most && level.toDouble()==level.toInt())) ||
                !(tone.isNull() || tone.isString())) { retry(); return; }
            QSet<QString> names;
            for (const auto &t : tones.toArray()) {
                if (!t.isString() || !namePattern.match(t.toString()).hasMatch() || names.contains(t.toString())) { retry(); return; }
                names.insert(t.toString());
            }
            // A tone is one of the listed names, and nothing is claimed for an unavailable or dark room.
            if ((tone.isString() && !names.contains(tone.toString())) ||
                ((!r.value("available").toBool() || !r.value("any_on").toBool()) && (!level.isNull() || !tone.isNull() || r.value("mixed").toBool())) ||
                (!r.value("available").toBool() && r.value("any_on").toBool())) { retry(); return; }
            ids.insert(id); nextGroups.append(entry.toObject().toVariantMap());
        }
        ids.clear();
        for (const auto &entry : scenes) {
            auto r=entry.toObject(); const auto id=r.value("id").toString();
            if (namesEnabled && !takeNames(r,{"label","season","levels"})) { retry(); return; }
            if (r.size()!=3 || !namePattern.match(id).hasMatch() || ids.contains(id) || !r.value("available").isBool() || !r.value("active").isBool() ||
                (!r.value("available").toBool() && r.value("active").toBool())) { retry(); return; }
            ids.insert(id); nextScenes.append(entry.toObject().toVariantMap());
        }
        groupStates=nextGroups; sceneStates=nextScenes; groupsKnown=true; lastReceive.restart(); changed(GroupsPart); return;
    }
    if (type == "light_set_result" && m.size() == 4) {
        static const auto executions=setOf(P::group_executions);
        const auto id=m.value("event_id").toString(); const auto execution=m.value("execution").toString();
        if (!groupsEnabled || !matches(uuidPattern(),id) || !executions.contains(execution)) { retry(); return; }
        // A result for a request this session is no longer waiting on changes nothing.
        if (id == groupEvent && pending.contains(id)) {
            if (!executing.contains(id)) { retry(); return; }          // a result before its receipt
            const bool confirmed = execution=="state-confirmed";
            groupOutcomes[groupKey] = confirmed ? "confirmed" : "unknown";
            // Show what was confirmed until the gateway's next report, which follows at once.
            if (confirmed && groupKind!="scene") for (auto &entry : groupStates) {
                auto row=entry.toMap();
                // Only the row the request was for. A room may have two (its lamps and its ceiling).
                if (row.value("id").toString()!=groupTarget) continue;
                if (groupKind=="level") { row["level"]=groupValue.toInt(); row["mixed"]=false; }
                else if (groupKind=="tone") row["tone"]=groupValue.toString();
                else {
                    // Room power: every lamp reports it. A dark room has no level or tone to show.
                    row["any_on"]=groupValue.toBool(); row["all_on"]=groupValue.toBool();
                    if (!groupValue.toBool()) { row["level"]=QVariant::fromValue(nullptr); row["tone"]=QVariant::fromValue(nullptr); row["mixed"]=false; }
                }
                entry=row;
            }
            if (confirmed && groupKind=="scene") for (auto &entry : sceneStates) {
                auto row=entry.toMap(); row["active"]=row.value("id").toString()==groupValue.toString(); entry=row;
            }
            emit diagnostic({{"event","light_set_result"},{"kind",groupKind},{"execution",execution}});
            pending.remove(id); executing.remove(id); groupEvent.clear();
        }
        lastReceive.restart(); changed(LightingParts); return;
    }
    retry();
}
bool SurfaceTransport::groupAck(const QString &id) {
    if (id != groupEvent || !pending.contains(id)) return false;
    if (!executing.contains(id)) { executing.insert(id); pending[id]=uptime.elapsed(); }
    groupOutcomes[groupKey]="received";
    lastReceive.restart(); changed(GroupsPart); return true;
}
// room-lights-v1: several independent lights and their scenes, and a request's result.
void SurfaceTransport::roomLightFrame(const QString &type, const QJsonObject &m) {
    if (type == "room_lights" && m.size() == 5 && m.value("lights").isArray() && m.value("scenes").isArray() && m.value("room").isObject()) {
        // protocol/room-lights-v1.md. Anything outside its bounds ends the session.
        QVariantList nextLights, nextScenes; QVariantMap room;
        if (!roomEnabled || !roomRows(m,nextLights,nextScenes,room)) { retry(); return; }
        roomLightRows=nextLights; roomSceneRows=nextScenes; roomState=room; roomKnown=true;
        lastReceive.restart(); changed(RoomPart); return;
    }
    if (type == "room_light_result" && m.size() == 4) {
        static const auto executions=setOf(P::group_executions);
        const auto id=m.value("event_id").toString(); const auto execution=m.value("execution").toString();
        if (!roomEnabled || !matches(uuidPattern(),id) || !executions.contains(execution)) { retry(); return; }
        if (id == roomEvent && pending.contains(id)) {
            if (!executing.contains(id)) { retry(); return; }          // a result before its receipt
            const bool confirmed=execution=="state-confirmed";
            roomOutcome["result"]=confirmed ? "confirmed" : execution;
            // Show what was confirmed until the gateway's next report, which follows at once.
            if (confirmed && roomTarget!="room" && (roomKind=="power" || roomKind=="level")) for (auto &entry : roomLightRows) {
                auto row=entry.toMap(); if (row.value("id").toString()!=roomTarget) continue;
                const bool lit=roomKind=="level" || roomValue.toBool();
                row["on"]=lit;
                if (roomKind=="level") row["level"]=roomValue.toInt();
                if (!lit) { row["level"]=QVariant::fromValue(nullptr); row["tone"]=QVariant::fromValue(nullptr); }
                entry=row;
            }
            if (confirmed && roomKind=="scene") for (auto &entry : roomSceneRows) {
                auto row=entry.toMap(); const bool it=row.value("id").toString()==roomValue.toString();
                row["active"]=it; row["adjusted"]=QVariantList(); entry=row;
            }
            emit diagnostic({{"event","room_light_result"},{"kind",roomKind},{"execution",execution}});
            pending.remove(id); executing.remove(id); roomEvent.clear();
        }
        lastReceive.restart(); changed(LightingParts); return;
    }
    retry();
}
// The lights, scenes and state of one room, as a room_lights frame and each room of a house frame carry them.
// False: outside the contract's bounds.
bool SurfaceTransport::roomRows(const QJsonObject &m,QVariantList &nextLights,QVariantList &nextScenes,QVariantMap &room) {
    if (!m.value("lights").isArray() || !m.value("scenes").isArray() || !m.value("room").isObject()) return false;
    const auto &idPattern=nameIdPattern(), &modePattern=modeNamePattern();
    const auto lights=m.value("lights").toArray(), scenes=m.value("scenes").toArray(); const auto state=m.value("room").toObject();
    if (lights.isEmpty() || lights.size()>P::room_lights_most || scenes.size()>P::room_scenes_most) return false;
    const auto text=[](const QJsonValue &v,int most) { const auto t=v.toString();
        if (!v.isString() || t.isEmpty() || t.size()>most) return false;
        for (const auto c : t) if (c.category()==QChar::Other_Control) return false;
        return true; };
    const auto names=[](const QJsonValue &v,int most,const QRegularExpression &pattern,QSet<QString> &into) {
        if (!v.isArray() || v.toArray().size()>most) return false;
        for (const auto &n : v.toArray()) { if (!n.isString() || !pattern.match(n.toString()).hasMatch() || into.contains(n.toString())) return false; into.insert(n.toString()); }
        return true; };
    QSet<QString> ids;
    for (const auto &entry : lights) {
        const auto r=entry.toObject(); const auto id=r.value("id").toString();
        const auto on=r.value("on"), level=r.value("level"), tone=r.value("tone"), mode=r.value("mode");
        QSet<QString> tones, modes;
        if (r.size()!=10 || !idPattern.match(id).hasMatch() || ids.contains(id) || !text(r.value("label"),P::room_label_most) || !text(r.value("area"),P::room_area_most) ||
            !r.value("available").isBool() || !names(r.value("tones"),P::room_tones_most,idPattern,tones) || !names(r.value("modes"),P::room_modes_most,modePattern,modes) ||
            (!modes.isEmpty() && modes.size()<P::room_modes_least) ||
            !(on.isNull() || on.isBool()) || !(level.isNull() || (level.isDouble() && level.toDouble()>=P::level_least && level.toDouble()<=P::level_most && level.toDouble()==level.toInt())) ||
            !(tone.isNull() || (tone.isString() && tones.contains(tone.toString()))) || !(mode.isNull() || (mode.isString() && modes.contains(mode.toString())))) return false;
        // An unavailable light claims nothing; a dark one has no level or tone.
        if (r.value("available").toBool() ? !on.isBool() : (!on.isNull() || !level.isNull() || !tone.isNull() || !mode.isNull())) return false;
        if (on.isBool() && !on.toBool() && (!level.isNull() || !tone.isNull())) return false;
        ids.insert(id); nextLights.append(r.toVariantMap());
    }
    QSet<QString> sceneIds;
    for (const auto &entry : scenes) {
        const auto r=entry.toObject(); const auto id=r.value("id").toString(); const auto adjusted=r.value("adjusted");
        if (r.size()!=5 || !idPattern.match(id).hasMatch() || sceneIds.contains(id) || !text(r.value("label"),P::room_label_most) || !r.value("available").isBool() ||
            !r.value("active").isBool() || (!r.value("available").toBool() && r.value("active").toBool()) || !adjusted.isArray() || adjusted.toArray().size()>P::room_adjusted_most) return false;
        QSet<QString> named;
        for (const auto &a : adjusted.toArray()) { if (!a.isString() || !ids.contains(a.toString()) || named.contains(a.toString())) return false; named.insert(a.toString()); }
        sceneIds.insert(id); nextScenes.append(r.toVariantMap());
    }
    if (state.size()!=3 || !state.value("available").isBool() || !state.value("any_on").isBool() || !state.value("all_on").isBool() ||
        (state.value("all_on").toBool() && !state.value("any_on").toBool())) return false;
    room=state.toVariantMap();
    return true;
}
bool SurfaceTransport::roomAck(const QString &id) {
    if (id != roomEvent || !pending.contains(id)) return false;
    if (!executing.contains(id)) { executing.insert(id); pending[id]=uptime.elapsed(); }
    roomOutcome["result"]="received";
    lastReceive.restart(); changed(RoomPart); return true;
}
// tv-keys-v1: the TV rows, what is on the TV (tv-app-v1), and a key's results.
void SurfaceTransport::tvFrame(const QString &type, const QJsonObject &m) {
    if (type == "tv" && m.size() == 3 && m.value("tvs").isArray()) {
        const auto &idPattern=controlIdPattern(), &keyPattern=nameIdPattern();
        const auto rows=m.value("tvs").toArray();
        if (!tvEnabled || rows.size()>P::tv_rows_most) { retry(); return; }
        QVariantList next; QSet<QString> ids;
        for (const auto &entry : rows) {
            auto r=entry.toObject(); const auto id=r.value("id").toString(); const auto keys=r.value("keys");
            if (namesEnabled && !takeNames(r,{"name"})) { retry(); return; }
            const auto tri=[](const QJsonValue &v) { return v.isNull() || v.isBool(); };
            if (r.size()!=5 || !idPattern.match(id).hasMatch() || ids.contains(id) || !r.value("available").isBool() ||
                !tri(r.value("power")) || !tri(r.value("muted")) || !keys.isArray() || keys.toArray().size()>P::tv_keys_most ||
                (!r.value("available").toBool() && (!r.value("power").isNull() || !r.value("muted").isNull() || !keys.toArray().isEmpty()))) { retry(); return; }
            QSet<QString> seen;
            for (const auto &k : keys.toArray()) {
                if (!k.isString() || !keyPattern.match(k.toString()).hasMatch() || seen.contains(k.toString())) { retry(); return; }
                seen.insert(k.toString());
            }
            ids.insert(id); next.append(entry.toObject().toVariantMap());
        }
        tvStates=next; tvKnown=true; lastReceive.restart(); changed(TvsPart); return;
    }
    if (type == "tv_apps" && m.size() == 6) {
        // What is on the TV and its recents (protocol/tv-keys-v1.md, tv-app-v1). Anything out
        // of shape ends the session, as for every other frame.
        const auto &idPattern=controlIdPattern(), &appPattern=appKeyPattern(), &atPattern=utcSecondPattern();
        static const QRegularExpression controlChars("[\\x00-\\x1f\\x7f]");
        const auto tv=m.value("tv").toString(); const auto front=m.value("front");
        const auto recent=m.value("recent"), pins=m.value("pins");
        if (!tvEnabled || !idPattern.match(tv).hasMatch() || !(front.isNull() || (front.isString() && appPattern.match(front.toString()).hasMatch())) ||
            !recent.isArray() || recent.toArray().size()>P::tv_recent_most || !pins.isArray() || pins.toArray().size()>P::tv_pins_most) { retry(); return; }
        QVariantList recentList, pinList; QSet<QString> seen;
        for (const auto &e : recent.toArray()) {
            const auto r=e.toObject(); const auto app=r.value("app").toString();
            if (r.size()!=2 || !appPattern.match(app).hasMatch() || seen.contains(app) || !atPattern.match(r.value("at").toString()).hasMatch()) { retry(); return; }
            seen.insert(app); recentList.append(QVariantMap{{"app",app},{"at",r.value("at").toString()}});
        }
        for (const auto &e : pins.toArray()) {
            const auto p=e.toObject(); const auto label=p.value("label").toString(); const auto app=p.value("app").toString();
            if (p.size()!=2 || !appPattern.match(app).hasMatch() || label.isEmpty() || label.size()>P::tv_pin_label_most || controlChars.match(label).hasMatch()) { retry(); return; }
            pinList.append(QVariantMap{{"label",label},{"app",app}});
        }
        tvAppsState=QVariantMap{{"tv",tv},{"front",front.isNull() ? QVariant() : QVariant(front.toString())},{"recent",recentList},{"pins",pinList}};
        tvAppsKnown=true; lastReceive.restart(); changed(TvAppsPart); return;
    }
    if (type == "tv_result" && m.size() == 4) {
        static const auto first=setOf(P::tv_first_outcomes), later=setOf(P::tv_later_outcomes);
        const auto id=m.value("action_id").toString(); const auto outcome=m.value("outcome").toString();
        if (!tvEnabled || !matches(uuidPattern(),id) || !(first.contains(outcome) || later.contains(outcome))) { retry(); return; }
        // A result for a key this session is not waiting on (already timed out, or never
        // sent) changes nothing. It can never turn an unknown into a success.
        if (first.contains(outcome) && tvPending.contains(id)) {
            const auto action=tvPending.take(id);
            static const QSet<QString> reportable{"power_on","power_off","mute_on","mute_off"};
            if (outcome=="sent" && reportable.contains(action.key) && tvFollowUp.size()<8) tvFollowUp.insert(id,{action.tv,action.key,uptime.elapsed()});
            tvFinish(id,action,outcome);
        } else if (later.contains(outcome) && tvFollowUp.contains(id)) {
            tvFinish(id,tvFollowUp.take(id),outcome);
        }
        lastReceive.restart(); return;
    }
    retry();
}
// tv-text-v1: the gateway's keyboard connection to the TV, and a text request's one result.
void SurfaceTransport::tvTextFrame(const QString &type, const QJsonObject &m) {
    if (type == "tv_text_state" && m.size() == 5) {
        static const auto links = setOf(P::tv_text_links);
        const auto tv = m.value("tv").toString(), link = m.value("link").toString();
        const auto field = m.value("field");
        if (!tvTextOn() || !matches(controlIdPattern(), tv) || !m.value("link").isString() || !links.contains(link) ||
            !(field.isNull() || field.isBool()) || (link != "open" && !field.isNull())) { retry(); return; }
        tvTextState = QVariantMap{{"tv", tv}, {"link", link}, {"field", field.isNull() ? QVariant() : QVariant(field.toBool())}};
        tvTextKnown = true; lastReceive.restart(); changed(TvTextPart); return;
    }
    if (type == "tv_text_result" && m.size() == 4) {
        static const auto outcomes = setOf(P::tv_text_outcomes);
        const auto id = m.value("action_id").toString(), outcome = m.value("outcome").toString();
        if (!tvTextOn() || !matches(uuidPattern(), id) || !m.value("outcome").isString() || !outcomes.contains(outcome)) { retry(); return; }
        // A result for a request this session is not waiting on (timed out, or never sent)
        // changes nothing: it can never turn an unknown into sent.
        if (id == tvTextAction) tvTextFinish(outcome);
        lastReceive.restart(); return;
    }
    retry();
}
// tv-titles-v1: this TV's titles, the one answer to a search, the one result of an open, and a
// picture. Titles and descriptions come from an outside catalogue: bounded here, shown as plain
// text. A frame out of the contract's bounds ends the session; an answer to something this
// session is not waiting on changes nothing.
void SurfaceTransport::tvTitlesFrame(const QString &type, const QJsonObject &m) {
    static const QRegularExpression controlChars("[\\x00-\\x1f\\x7f]");
    // 1 (or `least`) to `most` UTF-16 units, no control character.
    const auto words = [](const QJsonValue &v, int most, int least = 1) {
        const auto t = v.toString();
        return v.isString() && t.size() >= least && t.size() <= most && !controlChars.match(t).hasMatch();
    };
    const auto ref = [](const QJsonValue &v) { return v.isString() && matches(titleRefPattern(), v.toString()); };
    const auto app = [](const QJsonValue &v) { return v.isString() && matches(appKeyPattern(), v.toString()); };
    const auto year = [](const QJsonValue &v) {
        return v.isNull() || (v.isDouble() && v.toDouble() == double(v.toInteger()) && v.toInteger() >= P::tv_title_year_least && v.toInteger() <= P::tv_title_year_most);
    };
    static const auto kinds = setOf(P::tv_title_kinds);
    if (!tvTitlesOn()) { retry(); return; }
    // `held` is optional and only ever present as true: an uncertain open holds every later open
    // until a person at the TV says it works (tv_title_resume).
    if (type == "tv_titles" && (m.size() == 6 || (m.size() == 7 && m.contains("held")))) {
        static const auto openers = setOf(P::tv_title_openers);
        const auto tv = m.value("tv").toString();
        const auto services = m.value("services"), opened = m.value("opened"), recent = m.value("recent");
        const bool held = m.contains("held");
        if ((held && !(m.value("held").isBool() && m.value("held").toBool())) || !m.value("tv").isString() || !matches(controlIdPattern(), tv) || !services.isArray() || services.toArray().size() > P::tv_title_services_most ||
            !(opened.isNull() || opened.isObject()) || !recent.isArray() || recent.toArray().size() > P::tv_title_recent_most) { retry(); return; }
        QStringList serviceList;
        for (const auto &e : services.toArray()) {
            if (!app(e) || serviceList.contains(e.toString())) { retry(); return; }
            serviceList.append(e.toString());
        }
        // A title, opened or recent: its optional `label` is a library server's name.
        const auto label = [&words](const QJsonObject &o, int fields) {
            return o.size() == fields || (o.size() == fields + 1 && o.contains("label") && words(o.value("label"), P::tv_title_label_units_most));
        };
        QVariant openedTitle;                                       // null: nothing was opened from this room
        QSet<QString> refs, thumbs;
        if (opened.isObject()) {
            const auto o = opened.toObject();
            if (!label(o, 5) || !ref(o.value("ref")) || !words(o.value("title"), P::tv_title_units_most) || !app(o.value("service")) ||
                !serviceList.contains(o.value("service").toString()) || !o.value("at").isString() || !matches(utcSecondPattern(), o.value("at").toString()) ||
                !o.value("by").isString() || !openers.contains(o.value("by").toString())) { retry(); return; }
            openedTitle = o.toVariantMap();
            refs.insert(o.value("ref").toString());
        } else openedTitle = QVariant::fromValue(nullptr);
        QVariantList recentList; QSet<QString> seen; int kept = 0;
        for (const auto &e : recent.toArray()) {
            const auto r = e.toObject(); const auto id = r.value("ref").toString();
            if (!e.isObject() || !label(r, 8) || !ref(r.value("ref")) || seen.contains(id) || !words(r.value("title"), P::tv_title_units_most) ||
                !year(r.value("year")) || !r.value("kind").isString() || !kinds.contains(r.value("kind").toString()) ||
                !app(r.value("service")) || !serviceList.contains(r.value("service").toString()) ||
                !r.value("at").isString() || !matches(utcSecondPattern(), r.value("at").toString()) || !r.value("keep").isBool() ||
                !(r.value("thumb").isNull() || ref(r.value("thumb")))) { retry(); return; }
            seen.insert(id); refs.insert(id);
            if (r.value("keep").toBool()) ++kept;
            if (!r.value("thumb").isNull()) thumbs.insert(r.value("thumb").toString());
            recentList.append(r.toVariantMap());
        }
        if (kept > P::tv_title_kept_most) { retry(); return; }
        tvTitlesState = QVariantMap{{"tv", tv}, {"services", serviceList}, {"opened", openedTitle}, {"recent", recentList}};
        if (held) tvTitlesState.insert("held", true);
        titleRecentRefs = refs; titleRecentThumbs = thumbs;
        tvTitlesKnown = true; lastReceive.restart(); changed(TvTitlesPart); return;
    }
    if (type == "tv_title_results" && m.size() == 5) {
        static const auto states = setOf(P::tv_title_search_states);
        const auto id = m.value("search_id").toString(), state = m.value("state").toString();
        const auto titles = m.value("titles");
        if (!m.value("search_id").isString() || !matches(uuidPattern(), id) || !m.value("state").isString() || !states.contains(state) ||
            !titles.isArray() || titles.toArray().size() > P::tv_title_results_most || (state == "found") == titles.toArray().isEmpty()) { retry(); return; }
        QVariantList list; QSet<QString> refs, thumbs;
        for (const auto &e : titles.toArray()) {
            const auto t = e.toObject(); const auto offers = t.value("offers");
            if (!e.isObject() || t.size() != 6 || !words(t.value("title"), P::tv_title_units_most) || !year(t.value("year")) ||
                !t.value("kind").isString() || !kinds.contains(t.value("kind").toString()) || !words(t.value("description"), P::tv_title_description_units_most, 0) ||
                !(t.value("thumb").isNull() || ref(t.value("thumb"))) || !offers.isArray() || offers.toArray().size() > P::tv_title_offers_most) { retry(); return; }
            QVariantList offerList; QSet<QString> seen;
            for (const auto &entry : offers.toArray()) {
                const auto o = entry.toObject(); const auto offer = o.value("ref").toString();
                // label and tags are each optional; nothing else may be there.
                const int extra = (o.contains("label") ? 1 : 0) + (o.contains("tags") ? 1 : 0);
                if (!entry.isObject() || o.size() != 3 + extra ||
                    (o.contains("label") && !words(o.value("label"), P::tv_title_label_units_most)) ||
                    (o.contains("tags") && !words(o.value("tags"), P::tv_title_label_units_most)) ||
                    !ref(o.value("ref")) || seen.contains(offer) || !app(o.value("service")) || !o.value("link").isBool()) { retry(); return; }
                seen.insert(offer); refs.insert(offer);
                offerList.append(o.toVariantMap());
            }
            if (!t.value("thumb").isNull()) thumbs.insert(t.value("thumb").toString());
            auto row = t.toVariantMap(); row["offers"] = offerList;
            list.append(row);
        }
        lastReceive.restart();
        // An answer to a search this session is not waiting on (given up, or never sent) is dropped.
        if (id != titleSearch) return;
        titleResultRefs = refs; titleResultThumbs = thumbs;
        titleSearchFinish(state, list);
        return;
    }
    if (type == "tv_title_result" && (m.size() == 4 || m.size() == 5)) {
        static const auto outcomes = setOf(P::tv_title_outcomes);
        static const auto refusals = setOf(P::tv_title_refusals), stops = setOf(P::tv_title_stops), unknowns = setOf(P::tv_title_unknowns);
        const auto id = m.value("action_id").toString(), outcome = m.value("outcome").toString();
        const bool reasoned = m.contains("reason"); const auto reason = m.value("reason").toString();
        if (!m.value("action_id").isString() || !matches(uuidPattern(), id) || !m.value("outcome").isString() || !outcomes.contains(outcome) ||
            (m.size() == 5) != reasoned || (reasoned && !m.value("reason").isString())) { retry(); return; }
        // opened and opened-app-only carry no reason; every other outcome its own.
        const bool plain = outcome == "opened" || outcome == "opened-app-only";
        if (plain ? reasoned : !(reasoned && (outcome == "refused" ? refusals : outcome == "not-sent" ? stops : unknowns).contains(reason))) { retry(); return; }
        lastReceive.restart();
        // A result for an open this session is not waiting on changes nothing: it can never
        // turn an unknown into opened.
        if (id == titleAction) titleOpenFinish(outcome, reason);
        return;
    }
    if (type == "tv_title_thumb" && m.size() == 5) {
        const auto tv = m.value("tv").toString(), thumb = m.value("thumb").toString();
        const auto data = m.value("data").toString().toLatin1();
        if (!m.value("tv").isString() || !matches(controlIdPattern(), tv) || !ref(m.value("thumb")) || !m.value("data").isString() ||
            data.size() != m.value("data").toString().size()) { retry(); return; }
        QByteArray jpeg;
        if (!data.isEmpty()) {
            // A JPEG as strict base64, 4 to tv_title_thumb_bytes_most bytes. Never an address.
            const auto decoded = QByteArray::fromBase64Encoding(data, QByteArray::Base64Encoding | QByteArray::AbortOnBase64DecodingErrors);
            jpeg = decoded.decoded;
            if (decoded.decodingStatus != QByteArray::Base64DecodingStatus::Ok || data.size() % 4 != 0 || jpeg.size() < 4 || jpeg.size() > P::tv_title_thumb_bytes_most ||
                !jpeg.startsWith(QByteArrayLiteral("\xff\xd8\xff"))) { retry(); return; }
        }
        lastReceive.restart();
        // Only the picture asked for now is taken; any other (asked for and given up on) is dropped.
        if (thumb == titleThumbAsked) titleThumbDone(thumb, jpeg);
        return;
    }
    retry();
}
// home-data-v1: the weather, display only. Out of its bounds it ends the session, as any frame.
void SurfaceTransport::homeDataFrame(const QString &, const QJsonObject &m) {
    static const auto states=setOf(P::home_data_states), units=setOf(P::weather_units), conditions=setOf(P::weather_conditions);
    const auto degrees = [](const QJsonValue &v) {
        const double n=v.toDouble(1e9); return n==std::floor(n) && n>=P::weather_temp_least && n<=P::weather_temp_most;
    };
    const auto sky = [&](const QJsonObject &row) { return conditions.contains(row.value("condition").toString()); };
    const auto data=m.value("data").toObject(), current=data.value("current").toObject();
    const auto fetched=m.value("fetched_at").toString();
    bool good = homeDataEnabled && m.size()==6 && m.value("topic")==QJsonValue("weather") && states.contains(m.value("state").toString()) &&
        matches(utcSecondPattern(),fetched) && QDateTime::fromString(fetched,Qt::ISODate).isValid() &&
        data.size()==3 && units.contains(data.value("units").toString()) && data.value("daily").isArray() &&
        current.size()==4 && degrees(current.value("temp")) && sky(current);
    for (const auto *key : {"high","low"}) good = good && current.contains(QLatin1String(key)) && (current.value(QLatin1String(key)).isNull() || degrees(current.value(QLatin1String(key))));
    const auto daily=data.value("daily").toArray();
    good = good && daily.size()<=P::weather_days_most;
    for (const auto &entry : daily) {
        const auto row=entry.toObject();
        good = good && row.size()==4 && matches(calendarDatePattern(),row.value("date").toString()) && degrees(row.value("high")) && degrees(row.value("low")) && sky(row);
    }
    if (!good) { retry(); return; }
    weatherState={{"state",m.value("state").toString()},{"fetchedAt",fetched},{"units",data.value("units").toString()},
                  {"current",current.toVariantMap()},{"daily",daily.toVariantList()}};
    lastReceive.restart(); changed(WeatherPart);
}
// doorbell-v1: the doorbell, its events and their clips.
void SurfaceTransport::doorbellFrame(const QString &type, const QJsonObject &m) {
    if (type == "doorbell" && m.size() == 3 && m.value("doorbell").isObject()) {
        // protocol/doorbell-v1.md. Anything outside its bounds ends the session.
        const auto d=m.value("doorbell").toObject(); const auto id=d.value("id").toString();
        if (!doorbellEnabled || d.size()!=3 || !matches(nameIdPattern(),id) || !printable(d.value("label"),P::doorbell_label_most) || !d.value("available").isBool()) { retry(); return; }
        // Another doorbell: nothing of the last one's events is shown for it.
        if (doorbellState.value("id").toString()!=id) { doorbellEvents.clear(); clipQueue.clear(); }
        doorbellState=QVariantMap{{"id",id},{"label",d.value("label").toString()},{"available",d.value("available").toBool()}};
        doorbellKnown=true; lastReceive.restart(); changed(DoorbellPart);
        if (callKnown) emit doorbellCallChanged();              // whether Answer is offered follows the doorbell
        clipAsk();
        return;
    }
    if (type == "doorbell_event" && m.size() == 3 && m.value("event").isObject()) {
        // Wider than the contract's utc_second: fractions and +00:00 are taken too (R8).
        static const QRegularExpression atPattern("\\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?(Z|\\+00:00)\\z");
        static const auto kinds=setOf(P::doorbell_kinds);
        const auto e=m.value("event").toObject();
        const auto id=e.value("id").toString(), kind=e.value("kind").toString(), at=e.value("at").toString();
        if (!doorbellEnabled || !doorbellKnown || e.size()!=4 || !matches(doorbellEventIdPattern(),id) || !kinds.contains(kind) ||
            !atPattern.match(at).hasMatch() || !QDateTime::fromString(at,Qt::ISODateWithMs).isValid() || !e.value("clip").isBool()) { retry(); return; }
        const bool clip=e.value("clip").toBool();
        lastReceive.restart();
        if (seenKinds.contains(id)) {
            // An update: all it can bring is the clip. The same id as another kind is not the
            // same event, and the gateway that says so is not following the contract.
            if (seenKinds.value(id)!=kind) { retry(); return; }
            const int at=eventAt(id);
            if (at>=0 && clip && !doorbellEvents.at(at).toMap().value("clip").toBool()) {
                auto row=doorbellEvents.at(at).toMap(); row["clip"]=true; row["clipState"]="loading"; doorbellEvents[at]=row;
                changed(DoorbellPart);
                clipWant(id);
            }
            return;
        }
        seenKinds.insert(id,kind); seenOrder.append(id);
        while (seenOrder.size()>seenMost) seenKinds.remove(seenOrder.takeFirst());
        doorbellEvents.prepend(QVariantMap{{"id",id},{"kind",kind},{"at",at},{"clip",clip},{"clipUrl",QString()},{"clipState",clip ? "loading" : "waiting"}});
        while (doorbellEvents.size()>clipFilesMost) clipQueue.removeAll(doorbellEvents.takeLast().toMap().value("id").toString());
        emit diagnostic({{"event","doorbell_event"},{"kind",kind},{"clip",clip}});
        changed(DoorbellPart);
        emit doorbellEvent(id,kind);
        if (clip) clipWant(id);
        return;
    }
    if (type == "doorbell_clip" && m.size() == 6) { clipFrame(m); return; }
    retry();
}
void SurfaceTransport::interaction(const QJsonObject &e) {
    if (e.value("event") != QJsonValue("interaction") || !configured) return;
    if (!ready) { setStatus("Local change only · offline actions are not queued"); return; }
    if (pending.size() >= P::pending_events_most) { setStatus("Local change only · gateway pending limit reached"); return; }
    const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    latestEvent = id;
    pending.insert(id,uptime.elapsed());
    if (send({{"v",1},{"type","interaction"},{"event_id",id},{"control",e.value("id")},{"value",e.value("value")}})) {
        setStatus("Local change saved · awaiting gateway receipt");
        emit diagnostic({{"event","gateway_event_sent"},{"event_id",id}});
    }
}

void SurfaceTransport::reportHealth() {
    QJsonValue available(QJsonValue::Null), battery(QJsonValue::Null);
    QFile memory("/proc/meminfo");
    if (memory.open(QIODevice::ReadOnly)) {
        const auto match = QRegularExpression("(?:^|\\n)MemAvailable:\\s+(\\d+) kB").match(QString::fromLatin1(memory.read(65536)));
        if (match.hasMatch()) available = match.captured(1).toDouble();
    }
    const QDir supplies("/sys/class/power_supply");
    const auto names = supplies.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
    for (int i = 0; i < qMin(16, int(names.size())); ++i) {
        QFile type(supplies.filePath(names[i] + "/type"));
        if (!type.open(QIODevice::ReadOnly) || type.read(32).trimmed() != "Battery") continue;
        QFile capacity(supplies.filePath(names[i] + "/capacity"));
        if (!capacity.open(QIODevice::ReadOnly)) continue;
        bool ok = false; const int value = capacity.read(16).trimmed().toInt(&ok);
        if (ok && value >= 0 && value <= 100) { battery = value; break; }
    }
    const QJsonObject sample{{"v",1},{"type","health"},{"runtime_uptime_s",double(uptime.elapsed()/1000)},
                             {"pending_events",pending.size()},{"mem_available_kib",available},{"battery_percent",battery}};
    if (send(sample)) {
        lastHealth = uptime.elapsed();
        emit diagnostic({{"event","health_sent"},{"sample",sample}});
    }
}

QVariantList SurfaceTransport::lights() const {
    QVariantList result;
    for (const auto &entry : lightStates) {
        auto row=entry.toMap();
        const bool waiting=!lightRequests.isEmpty() && row.value("id").toString()==activeLightControl;
        row["pending"]=waiting;
        row["outcome"]=lightOutcomes.value(row.value("id").toString(),"idle");
        if (waiting) row["on"]=lightRequests.constBegin().value();
        row["enabled"]=ready && !lightBusy() && row.value("available").toBool();result.append(row);
    }
    return result;
}
void SurfaceTransport::setLight(const QString &control,bool value) {
    if (!ready || lightBusy() || pending.size()>=P::pending_events_most) return;
    bool allowed=false;
    for (const auto &entry : lightStates) {const auto row=entry.toMap();if (row.value("id").toString()==control && row.value("available").toBool()) allowed=true;}
    if (!allowed) return;
    const auto id=QUuid::createUuid().toString(QUuid::WithoutBraces);
    activeLightControl=control;latestLightEvent=id;pending.insert(id,uptime.elapsed());lightRequests.insert(id,value);
    lightOutcomes[control]="sending";
    lightStatusText="Sending light request…";changed(LightingParts);
    emit diagnostic({{"event","light_trace"},{"stage","tablet_send"},{"event_id",id},{"control",control},{"requested",value},
                     {"utc",QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs)},{"uptime_ms",uptime.elapsed()}});
    send({{"v",1},{"type","interaction"},{"event_id",id},{"control",control},{"value",value}});
}

QVariant SurfaceTransport::tvs() const {
    if (!tvKnown) return {};
    QVariantList result;
    for (const auto &entry : tvStates) {
        auto row=entry.toMap(); const auto id=row.value("id").toString();
        row["enabled"]=ready && row.value("available").toBool();
        row["lastKey"]=tvLastKey.value(id);
        row["lastOutcome"]=tvLastOutcome.value(id,"idle");
        result.append(row);
    }
    return result;
}
// An app key or On may first have to wake the TV (tv-keys-v1), which takes longer.
int SurfaceTransport::tvResultMost(const QString &key) {
    return key.startsWith(QLatin1String("app_")) || key == QLatin1String("power_on") ? P::tv_waking_result_timeout_ms : P::tv_result_timeout_ms;
}
bool SurfaceTransport::tvKey(const QString &tv,const QString &key) {
    // Five is the gateway lane: one key in flight and four waiting. Past that the press is
    // refused here, at once, and is not queued anywhere.
    if (!ready || !tvEnabled || !tvKnown || tvPending.size()>=1+P::tv_lane_depth) return false;
    bool offered=false;
    for (const auto &entry : tvStates) {
        const auto row=entry.toMap();
        if (row.value("id").toString()==tv && row.value("available").toBool() && row.value("keys").toStringList().contains(key)) offered=true;
    }
    if (!offered) return false;
    const auto id=QUuid::createUuid().toString(QUuid::WithoutBraces);
    if (!send({{"v",1},{"type","tv_key"},{"action_id",id},{"tv",tv},{"key",key}})) return false;
    tvPending.insert(id,{tv,key,uptime.elapsed()});
    tvLastAction[tv]=id; tvLastKey[tv]=key; tvLastOutcome[tv]="sending";
    emit diagnostic({{"event","tv_trace"},{"stage","tablet_send"},{"action_id",id},{"key",key},{"uptime_ms",uptime.elapsed()}});
    changed(TvsPart);
    return true;
}
bool SurfaceTransport::tvRecentRemove(const QString &tv,const QString &app) {
    if (!ready || !tvEnabled || !tvAppsKnown || tvAppsState.value("tv").toString()!=tv) return false;
    bool listed=false;
    for (const auto &r : tvAppsState.value("recent").toList()) if (r.toMap().value("app").toString()==app) listed=true;
    if (!listed) return false;
    if (!send({{"v",1},{"type","tv_recent_remove"},{"tv",tv},{"app",app}})) return false;
    emit diagnostic({{"event","tv_trace"},{"stage","tablet_recent_remove"},{"key",app},{"uptime_ms",uptime.elapsed()}});
    return true;
}
void SurfaceTransport::tvFinish(const QString &action,const TvAction &a,const QString &outcome) {
    // The row shows the newest key only; an older key's late result does not overwrite it.
    if (tvLastAction.value(a.tv)==action) tvLastOutcome[a.tv]=outcome;
    emit diagnostic({{"event","tv_trace"},{"stage","tablet_result"},{"action_id",action},{"key",a.key},{"outcome",outcome},{"uptime_ms",uptime.elapsed()}});
    emit tvResult(action,a.key,outcome);
    changed(TvsPart);
}

// ---- typing into the TV (tv-text-v1) --------------------------------------------------------
bool SurfaceTransport::tvTextOffered(const QString &tv) const {
    // Only the TV this gateway reported: another id would end the session.
    if (!ready || !tvTextOn() || !tvKnown) return false;
    for (const auto &entry : tvStates) if (entry.toMap().value("id").toString() == tv) return true;
    return false;
}
bool SurfaceTransport::tvKeyboard(const QString &tv, bool open) {
    if (!tvTextOffered(tv)) return false;
    if (!send({{"v",1},{"type","tv_keyboard"},{"tv",tv},{"open",open}})) return false;
    emit diagnostic({{"event","tv_text_trace"},{"stage","tablet_keyboard"},{"open",open},{"uptime_ms",uptime.elapsed()}});
    return true;
}
bool SurfaceTransport::tvTextSend(const QString &tv, const QString &text) {
    // 1 to tv_text_units_most UTF-16 units, no control character, no lone surrogate: the
    // gateway ends a session that sends anything else, so it is refused here instead.
    static const QRegularExpression control("[\\x00-\\x1f\\x7f]");
    if (text.isEmpty() || text.size() > P::tv_text_units_most || control.match(text).hasMatch()) return false;
    for (int i = 0; i < text.size(); ++i) {
        const auto c = text.at(i);
        if (c.isHighSurrogate()) { if (i + 1 >= text.size() || !text.at(i + 1).isLowSurrogate()) return false; ++i; }
        else if (c.isLowSurrogate()) return false;
    }
    return tvTextRequest(tv, "send", text);
}
bool SurfaceTransport::tvTextEnd(const QString &tv) { return tvTextRequest(tv, "end", QString()); }
bool SurfaceTransport::tvTextRequest(const QString &tv, const QString &action, const QString &text) {
    // One at a time: the next waits for this one's result.
    if (!tvTextOffered(tv) || !tvTextAction.isEmpty()) return false;
    const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    QJsonObject frame{{"v",1},{"type","tv_text"},{"action_id",id},{"tv",tv},{"action",action}};
    if (action == "send") frame["text"] = text;
    if (!send(frame)) return false;
    tvTextAction = id; tvTextKind = action; tvTextAt = uptime.elapsed();
    // Content-free: never the text, only how long it is.
    QJsonObject trace{{"event","tv_text_trace"},{"stage","tablet_send"},{"action_id",id},{"action",action},{"uptime_ms",uptime.elapsed()}};
    if (action == "send") trace["units"] = int(text.size());
    emit diagnostic(trace);
    return true;
}
void SurfaceTransport::tvTextFinish(const QString &outcome) {
    const auto id = tvTextAction, kind = tvTextKind;
    tvTextAction.clear(); tvTextKind.clear();
    emit diagnostic({{"event","tv_text_trace"},{"stage","tablet_result"},{"action_id",id},{"action",kind},{"outcome",outcome},{"uptime_ms",uptime.elapsed()}});
    emit tvTextResult(id, outcome);
}

// ---- finding a title and opening it on the TV (tv-titles-v1) --------------------------------
// Logs are content-free, as the gateway's are: never the words searched, a title or a ref, only
// outcomes, reasons, counts and timings.
bool SurfaceTransport::tvTitlesOffered(const QString &tv) const {
    // Only the TV whose titles this gateway reported: another id would end the session.
    return ready && tvTitlesOn() && tvTitlesKnown && tvTitlesState.value("tv").toString() == tv;
}
bool SurfaceTransport::tvTitleSearch(const QString &tv, const QString &text) {
    // 2 to 80 UTF-16 units, no control character, no lone surrogate: the gateway ends a session
    // that sends anything else, so it is refused here instead. One search at a time.
    static const QRegularExpression control("[\\x00-\\x1f\\x7f]");
    if (!tvTitlesOffered(tv) || !titleSearch.isEmpty()) return false;
    if (text.size() < P::tv_title_search_units_least || text.size() > P::tv_title_search_units_most || control.match(text).hasMatch()) return false;
    for (int i = 0; i < text.size(); ++i) {
        const auto c = text.at(i);
        if (c.isHighSurrogate()) { if (i + 1 >= text.size() || !text.at(i + 1).isLowSurrogate()) return false; ++i; }
        else if (c.isLowSurrogate()) return false;
    }
    const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    if (!send({{"v",1},{"type","tv_title_search"},{"search_id",id},{"tv",tv},{"text",text}})) return false;
    titleSearch = id; titleSearchAt = uptime.elapsed();
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_search"},{"units",int(text.size())},{"uptime_ms",uptime.elapsed()}});
    return true;
}
void SurfaceTransport::titleSearchFinish(const QString &state, const QVariantList &titles) {
    const auto id = titleSearch;
    titleSearch.clear();
    // Only a search that found something leaves refs to open and pictures to ask for.
    if (state != "found") { titleResultRefs.clear(); titleResultThumbs.clear(); }
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_results"},{"state",state},{"titles",int(titles.size())},{"uptime_ms",uptime.elapsed()}});
    emit tvTitleResults(id, state, titles);
}
bool SurfaceTransport::tvTitleOpen(const QString &tv, const QString &ref) {
    // One open at a time, and only a ref the gateway gave this tablet: an offer of the last
    // search or one of the recents.
    if (!tvTitlesOffered(tv) || !titleAction.isEmpty() || !(titleResultRefs.contains(ref) || titleRecentRefs.contains(ref))) return false;
    const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    if (!send({{"v",1},{"type","tv_title_open"},{"action_id",id},{"tv",tv},{"ref",ref}})) return false;
    titleAction = id; titleActionAt = uptime.elapsed();
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_open"},{"action_id",id},{"uptime_ms",uptime.elapsed()}});
    return true;
}
void SurfaceTransport::titleOpenFinish(const QString &outcome, const QString &reason) {
    const auto id = titleAction;
    titleAction.clear();
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_result"},{"action_id",id},{"outcome",outcome},{"reason",reason},{"uptime_ms",uptime.elapsed()}});
    emit tvTitleResult(id, outcome, reason);
}
bool SurfaceTransport::tvTitleRemove(const QString &tv, const QString &ref) {
    if (!tvTitlesOffered(tv) || !titleRecentRefs.contains(ref)) return false;
    if (!send({{"v",1},{"type","tv_title_remove"},{"tv",tv},{"ref",ref}})) return false;
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_remove"},{"uptime_ms",uptime.elapsed()}});
    return true;
}
bool SurfaceTransport::tvTitleKeep(const QString &tv, const QString &ref, bool keep) {
    if (!tvTitlesOffered(tv) || !titleRecentRefs.contains(ref)) return false;
    if (!send({{"v",1},{"type","tv_title_keep"},{"tv",tv},{"ref",ref},{"keep",keep}})) return false;
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_keep"},{"keep",keep},{"uptime_ms",uptime.elapsed()}});
    return true;
}
// The person at the TV says it works: lift the hold an uncertain open left. Sent from the held
// notice's button, once; without a hold the gateway changes nothing. The gateway's answer is a
// tv_titles frame without `held`.
bool SurfaceTransport::tvTitleResume(const QString &tv) {
    if (!tvTitlesOffered(tv)) return false;
    if (!send({{"v",1},{"type","tv_title_resume"},{"tv",tv}})) return false;
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_resume"},{"uptime_ms",uptime.elapsed()}});
    return true;
}
bool SurfaceTransport::tvTitleThumb(const QString &tv, const QString &thumb) {
    if (!tvTitlesOffered(tv) || !(titleResultThumbs.contains(thumb) || titleRecentThumbs.contains(thumb))) return false;
    if (titleThumbsHeld.contains(thumb)) {                      // held: wanted again, so the last to go
        titleThumbsHeld.removeAll(thumb); titleThumbsHeld.append(thumb);
        return true;
    }
    if (titleThumbsNone.contains(thumb)) return false;
    if (thumb == titleThumbAsked || titleThumbQueue.contains(thumb)) return true;
    if (titleThumbQueue.size() >= titleThumbsWaitingMost) return false;
    titleThumbQueue.append(thumb);
    titleThumbAsk();
    return true;
}
// One tv_title_thumb_get at a time: the next goes when this one is answered or given up.
void SurfaceTransport::titleThumbAsk() {
    if (!titleThumbAsked.isEmpty() || titleThumbQueue.isEmpty() || !ready) return;
    const auto thumb = titleThumbQueue.takeFirst();
    titleThumbAsked = thumb; titleThumbAt = uptime.elapsed();
    if (!send({{"v",1},{"type","tv_title_thumb_get"},{"tv",tvTitlesState.value("tv").toString()},{"thumb",thumb}})) return;
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_thumb_get"},{"uptime_ms",uptime.elapsed()}});
}
// The picture asked for arrived (its checked bytes), the gateway has none (no bytes), or it
// did not come in time (no bytes). Bytes that are not a picture within the store's bounds are
// none too: the page draws the service's mark instead.
void SurfaceTransport::titleThumbDone(const QString &thumb, const QByteArray &jpeg) {
    titleThumbAsked.clear();
    const bool held = !jpeg.isEmpty() && titleThumbStore.put && titleThumbStore.put(thumb, jpeg);
    if (held) {
        titleThumbsHeld.append(thumb);
        while (titleThumbsHeld.size() > titleThumbsHeldMost) {
            const auto gone = titleThumbsHeld.takeFirst();
            titleThumbUrls.remove(gone);
            if (titleThumbStore.drop) titleThumbStore.drop(gone);
        }
        titleThumbUrls.insert(thumb, QString("image://tv-title/") + thumb);
    } else {
        titleThumbsNone.append(thumb);
        while (titleThumbsNone.size() > 2 * titleThumbsHeldMost) titleThumbUrls.remove(titleThumbsNone.takeFirst());
        titleThumbUrls.insert(thumb, QString());
    }
    emit diagnostic({{"event","tv_titles_trace"},{"stage","tablet_thumb"},{"result",held ? "held" : "none"},{"bytes",int(jpeg.size())},{"uptime_ms",uptime.elapsed()}});
    emit tvTitleThumbsChanged();
    titleThumbAsk();
}
// The session ended. Pictures held stay (they are pictures, and the rows they belong to may
// still be on screen); what the gateway said had none is asked again in the next session.
void SurfaceTransport::titlesLost() {
    tvTitlesKnown = false; tvTitlesState.clear(); titleRecentRefs.clear(); titleRecentThumbs.clear();
    titleThumbQueue.clear(); titleThumbAsked.clear();
    if (!titleThumbsNone.isEmpty()) {
        for (const auto &thumb : std::as_const(titleThumbsNone)) titleThumbUrls.remove(thumb);
        titleThumbsNone.clear();
        emit tvTitleThumbsChanged();
    }
    if (!titleSearch.isEmpty()) titleSearchFinish("unavailable");
    if (!titleAction.isEmpty()) titleOpenFinish("unknown", "no-result");
}

// ---- room level, tone and scenes -----------------------------------------------------------
void SurfaceTransport::groupLost() {
    if (groupEvent.isEmpty()) return;
    groupOutcomes[groupKey]="unknown"; groupEvent.clear();
}
QVariant SurfaceTransport::lightGroups() const {
    if (!groupsKnown) return {};
    QVariantList result;
    for (const auto &entry : groupStates) {
        auto row=entry.toMap(); const auto id=row.value("id").toString();
        const bool usable=row.value("available").toBool() && row.value("any_on").toBool();
        row["enabled"]=ready && !lightBusy() && usable;
        const bool mine=!groupEvent.isEmpty() && groupTarget==id;
        row["pending"]=mine && groupKind=="level";
        row["outcome"]=groupOutcomes.value("level:"+id,"idle");
        row["tonePending"]=mine && groupKind=="tone";
        row["toneOutcome"]=groupOutcomes.value("tone:"+id,"idle");
        // Room power, only where the gateway sent its fields. Unlike level and tone it does
        // not need a lamp to be on.
        if (row.contains("switchable")) {
            row["switchEnabled"]=ready && !lightBusy() && row.value("available").toBool() && row.value("switchable").toBool();
            row["powerPending"]=mine && groupKind=="power";
            row["powerRequested"]=row.value("powerPending").toBool() && groupValue.toBool();   // what was asked for, while pending
            row["powerOutcome"]=groupOutcomes.value("power:"+id,"idle");
        }
        result.append(row);
    }
    return result;
}
QVariant SurfaceTransport::scenes() const {
    if (!groupsKnown) return {};
    QVariantList result;
    for (const auto &entry : sceneStates) {
        auto row=entry.toMap(); const auto id=row.value("id").toString();
        row["enabled"]=ready && !lightBusy() && row.value("available").toBool();
        row["pending"]=!groupEvent.isEmpty() && groupKind=="scene" && groupValue.toString()==id;
        row["outcome"]=groupOutcomes.value("scene:"+id,"idle");
        result.append(row);
    }
    return result;
}
void SurfaceTransport::groupSet(const QString &kind,const QString &key,const QJsonValue &value,const QString &target) {
    if (!ready || !groupsEnabled || !groupsKnown || lightBusy() || pending.size()>=P::pending_events_most || groupStates.isEmpty()) return;
    const auto id=QUuid::createUuid().toString(QUuid::WithoutBraces);
    // The group the request is for. A scene is the room's: it goes with the first row's id.
    const auto group=target.isEmpty() ? groupStates.first().toMap().value("id").toString() : target;
    pending.insert(id,uptime.elapsed());
    groupEvent=id; groupKind=kind; groupKey=key; groupValue=value; groupTarget=group; groupOutcomes[key]="sending";
    emit diagnostic({{"event","light_set_sent"},{"kind",kind},{"event_id",id}});
    changed(LightingParts);
    send({{"v",1},{"type","light_set"},{"event_id",id},{"group",group},{"kind",kind},{"value",value}});
}
void SurfaceTransport::setGroupLevel(const QString &group,int percent) {
    if (percent<1 || percent>100) return;
    for (const auto &entry : groupStates) {
        const auto row=entry.toMap();
        if (row.value("id").toString()==group && row.value("available").toBool() && row.value("any_on").toBool() && row.value("dimmable").toBool()) { groupSet("level","level:"+group,percent,group); return; }
    }
}
void SurfaceTransport::setGroupTone(const QString &group,const QString &tone) {
    for (const auto &entry : groupStates) {
        const auto row=entry.toMap();
        if (row.value("id").toString()==group && row.value("available").toBool() && row.value("any_on").toBool() && row.value("tones").toStringList().contains(tone)) { groupSet("tone","tone:"+group,tone,group); return; }
    }
}
void SurfaceTransport::setGroupPower(const QString &group,bool on) {
    for (const auto &entry : groupStates) {
        const auto row=entry.toMap();
        if (row.value("id").toString()==group && row.value("available").toBool() && row.value("switchable").toBool()) { groupSet("power","power:"+group,on,group); return; }
    }
}
void SurfaceTransport::setScene(const QString &scene) {
    for (const auto &entry : sceneStates) {
        const auto row=entry.toMap();
        if (row.value("id").toString()==scene && row.value("available").toBool()) { groupSet("scene","scene:"+scene,scene); return; }
    }
}

// ---- several independent lights (room-lights-v1) ------------------------------------------
void SurfaceTransport::roomLost() {
    if (roomEvent.isEmpty()) return;
    roomOutcome["result"]="unknown"; roomEvent.clear();
}
QVariant SurfaceTransport::roomLights() const {
    if (!roomKnown) return {};
    const bool free=ready && !lightBusy();
    QVariantList lights, scenes;
    for (const auto &entry : roomLightRows) {
        auto row=entry.toMap();
        row["enabled"]=free && row.value("available").toBool();
        row["pending"]=!roomEvent.isEmpty() && roomTarget==row.value("id").toString();
        lights.append(row);
    }
    for (const auto &entry : roomSceneRows) {
        auto row=entry.toMap();
        row["enabled"]=free && row.value("available").toBool();
        row["pending"]=!roomEvent.isEmpty() && roomKind=="scene" && roomValue.toString()==row.value("id").toString();
        scenes.append(row);
    }
    QVariantMap result{{"lights",lights},{"scenes",scenes},{"room",roomState},{"enabled",free}};
    result["pending"]=roomEvent.isEmpty() ? QVariant::fromValue(nullptr)
        : QVariant(QVariantMap{{"target",roomTarget},{"kind",roomKind},{"value",roomValue.toVariant()}});
    result["outcome"]=roomOutcome.isEmpty() ? QVariant::fromValue(nullptr) : QVariant(roomOutcome);
    return result;
}
// What a request says on the wire, checked against the rows it is for; undefined when it is not one to send.
QJsonValue SurfaceTransport::lightRequest(const QVariantList &lightRows,const QVariantList &sceneRows,const QString &target,const QString &kind,const QVariant &value) {
    QJsonValue wire(QJsonValue::Undefined);   // a default QJsonValue is null, not undefined
    if (target=="room") {
        if (kind=="power" && value.typeId()==QMetaType::Bool) wire=value.toBool();
        else if (kind=="scene") {
            for (const auto &entry : sceneRows) { const auto row=entry.toMap();
                if (row.value("id").toString()==value.toString() && row.value("available").toBool()) wire=value.toString(); }
        }
    } else {
        for (const auto &entry : lightRows) {
            const auto row=entry.toMap(); if (row.value("id").toString()!=target) continue;
            const bool available=row.value("available").toBool(), on=row.value("on").toBool();
            const auto modes=row.value("modes").toStringList();
            if (kind=="power" && available && value.typeId()==QMetaType::Bool) wire=value.toBool();
            else if (kind=="level" && available && value.canConvert<int>() && value.toDouble()==value.toInt() && value.toInt()>=1 && value.toInt()<=100) wire=value.toInt();
            else if (kind=="tone" && available && on && row.value("tones").toStringList().contains(value.toString())) wire=value.toString();
            else if (kind=="mode" && available && modes.contains(value.toString())) wire=value.toString();
            else if (kind=="mode_is" && modes.contains(value.toString())) wire=value.toString();
        }
    }
    return wire;
}
bool SurfaceTransport::roomLightSet(const QString &target,const QString &kind,const QVariant &value) {
    if (!ready || !roomEnabled || !roomKnown || lightBusy() || pending.size()>=P::pending_events_most) return false;
    const auto wire=lightRequest(roomLightRows,roomSceneRows,target,kind,value);
    if (wire.isUndefined()) return false;
    const auto id=QUuid::createUuid().toString(QUuid::WithoutBraces);
    pending.insert(id,uptime.elapsed());
    roomEvent=id; roomTarget=target; roomKind=kind; roomValue=wire;
    roomOutcome=QVariantMap{{"target",target},{"kind",kind},{"value",wire.toVariant()},{"result","sending"}};
    emit diagnostic({{"event","room_light_sent"},{"kind",kind},{"event_id",id}});
    changed(LightingParts);
    return send({{"v",1},{"type","room_light_set"},{"event_id",id},{"target",target},{"kind",kind},{"value",wire}});
}

// ---- the doorbell (doorbell-v1) --------------------------------------------------------------
bool SurfaceTransport::printable(const QJsonValue &v,int most) {
    const auto t=v.toString();
    if (!v.isString() || t.isEmpty() || t.size()>most) return false;
    for (const auto c : t) if (c.category()==QChar::Other_Control || c.category()==QChar::Other_Format) return false;
    return true;
}
QVariant SurfaceTransport::doorbell() const {
    if (!doorbellKnown) return {};
    auto result=doorbellState;
    result["latest"]=doorbellEvents.isEmpty() ? QVariant::fromValue(nullptr) : doorbellEvents.first();
    result["recent"]=doorbellEvents;
    return result;
}
void SurfaceTransport::doorbellLost() {
    doorbellKnown=false;
    if (!clipId.isEmpty()) clipDone("none");
    clipAbandoned.clear();
}
int SurfaceTransport::eventAt(const QString &id) const {
    for (int i=0;i<doorbellEvents.size();++i) if (doorbellEvents.at(i).toMap().value("id").toString()==id) return i;
    return -1;
}
void SurfaceTransport::clipWant(const QString &id) {
    if (!clipAsked.contains(id) && !clipQueue.contains(id) && clipId!=id) clipQueue.append(id);
    clipAsk();
}
// One clip in flight at a time; the others wait their turn, in the order they became available.
// Each id is asked for once, ever.
void SurfaceTransport::clipAsk() {
    if (!ready || !doorbellEnabled || !doorbellKnown || !clipId.isEmpty() || clipQueue.isEmpty()) return;
    const auto id=clipQueue.takeFirst();
    if (clipAsked.contains(id) || eventAt(id)<0) { clipAsk(); return; }
    clipAsked.append(id); while (clipAsked.size()>seenMost) clipAsked.removeFirst();
    clipId=id; clipNext=0; clipParts=-1; clipBytes.clear(); clipSince=uptime.elapsed();
    emit diagnostic({{"event","doorbell_clip"},{"result","requested"}});
    send({{"v",1},{"type","doorbell_clip_get"},{"id",id}});
}
void SurfaceTransport::clipDone(const QString &state,const QString &url) {
    const int at=eventAt(clipId);
    if (at>=0) { auto row=doorbellEvents.at(at).toMap(); row["clipState"]=state; row["clipUrl"]=url; doorbellEvents[at]=row; }
    clipId.clear(); clipBytes.clear(); clipNext=0; clipParts=-1;
    changed(DoorbellPart);
    clipAsk();
}
void SurfaceTransport::clipFrame(const QJsonObject &m) {
    const auto id=m.value("id").toString(); const auto partValue=m.value("part"), partsValue=m.value("parts"), data=m.value("data");
    const auto whole=[](const QJsonValue &v,int most) { return v.isDouble() && v.toDouble()>=0 && v.toDouble()<=most && v.toDouble()==double(v.toInt()); };
    if (!doorbellEnabled || !matches(doorbellEventIdPattern(),id) || !whole(partsValue,clipPartsMost) || !whole(partValue,clipPartsMost) || !data.isString()) { retry(); return; }
    const int part=partValue.toInt(), parts=partsValue.toInt();
    lastReceive.restart();
    // The rest of a clip this tablet gave up on: dropped, and forgotten after its last part.
    if (id!=clipId && clipAbandoned.contains(id)) { if (parts==0 || part>=parts-1) clipAbandoned.removeAll(id); return; }
    // A clip that was not asked for, or parts out of order or of a changing count.
    if (id!=clipId || part!=clipNext || (clipParts>=0 && parts!=clipParts)) { retry(); return; }
    if (parts==0) {
        // Unknown or expired at the gateway: there will be no clip.
        if (part!=0 || !data.toString().isEmpty()) { retry(); return; }
        emit diagnostic({{"event","doorbell_clip"},{"result","none"}});
        clipDone("none"); return;
    }
    if (part>=parts) { retry(); return; }
    const auto text=data.toString();
    if (text.isEmpty() || text.size()>(clipPartMost+2)/3*4) { retry(); return; }
    const auto result=QByteArray::fromBase64Encoding(text.toLatin1(),QByteArray::AbortOnBase64DecodingErrors);
    const auto &decoded=result.decoded;
    if (result.decodingStatus!=QByteArray::Base64DecodingStatus::Ok || decoded.isEmpty() || decoded.size()>clipPartMost ||
        clipBytes.size()+decoded.size()>clipBytesMost) { retry(); return; }
    clipParts=parts; clipBytes+=decoded; ++clipNext;
    if (clipNext<clipParts) return;
    // All parts: a GIF, written whole to the runtime directory, or no clip at all.
    if (!clipBytes.startsWith("GIF87a") && !clipBytes.startsWith("GIF89a")) {
        emit diagnostic({{"event","doorbell_clip"},{"result","not-gif"}});
        clipDone("none"); return;
    }
    const auto directory=clipDirectory.isEmpty() ? QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation) : clipDirectory;
    const auto path=QDir(directory).filePath("doorbell-clip-"+id+".gif");
    QSaveFile file(path);
    if (directory.isEmpty() || !file.open(QIODevice::WriteOnly) || file.write(clipBytes)!=clipBytes.size() || !file.commit()) {
        emit diagnostic({{"event","doorbell_clip"},{"result","write-failed"}});
        clipDone("none"); return;
    }
    QFile::setPermissions(path,QFile::ReadOwner|QFile::WriteOwner);
    clipFiles.removeAll(path); clipFiles.append(path);
    while (clipFiles.size()>clipFilesMost) QFile::remove(clipFiles.takeFirst());
    emit diagnostic({{"event","doorbell_clip"},{"result","ready"},{"bytes",int(clipBytes.size())},{"parts",clipParts}});
    clipDone("ready",QUrl::fromLocalFile(path).toString());
}

// ---- the doorbell call (doorbell-call-v1) ---------------------------------------------------
// Listen to and watch the door. One call at a time; nothing is ever started or sent again on
// its own. Anything outside the contract ends the session, except frames of a call this tablet
// already ended, which may still be on their way: those are dropped.
QVariant SurfaceTransport::doorbellCall() const {
    if (!callKnown) return {};
    const bool idle = callState != "connecting" && callState != "live";
    const bool answerable = callAnswerable && ready && doorbellKnown && doorbellState.value("available").toBool() && idle && !callAwaitingFinal;
    return QVariantMap{{"answerable",answerable},{"call",callId},{"state",callState},{"reason",callReason},{"since",callSince}};
}
bool SurfaceTransport::doorbellAnswer() {
    if (!doorbellCall().toMap().value("answerable").toBool()) return false;
    callId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    callVideoSeq = callAudioSeq = 0;
    callSet("connecting", "");
    emit diagnostic({{"event","doorbell_call"},{"result","requested"}});
    return send({{"v",1},{"type","doorbell_call_start"},{"call",callId}});
}
void SurfaceTransport::doorbellHangUp() {
    if (callState != "connecting" && callState != "live") return;
    callFinished.append(callId); while (callFinished.size() > 4) callFinished.removeFirst();
    callAwaitingFinal = true;
    emit diagnostic({{"event","doorbell_call"},{"result","hung-up"}});
    send({{"v",1},{"type","doorbell_call_end"},{"call",callId}});
    callSet("ended", "hangup");
}
void SurfaceTransport::callSet(const QString &state, const QString &reason) {
    const bool wasLive = callState == "live";
    callState = state; callReason = reason; callSince = uptime.elapsed();
    if (state != "live" && state != "connecting") { callClearFrames(); callLevel = 0; emit doorbellCallLevelChanged(); }
    emit diagnostic({{"event","doorbell_call"},{"state",state},{"reason",reason}});
    emit doorbellCallChanged();
    if (wasLive != (state == "live")) emit doorbellCallLive(state == "live");
}
void SurfaceTransport::callLost() {
    // The session is gone, and the call with it: the gateway ends it too. Nothing is resent.
    if (callState == "connecting" || callState == "live") callSet("ended", "stream");
    callKnown = false; callAwaitingFinal = false; callFinished.clear();
    emit doorbellCallChanged();
}
void SurfaceTransport::callClearFrames() {
    for (const auto &file : std::as_const(callFrameFiles)) QFile::remove(file);
    callFrameFiles.clear();
    if (!callFrameUrl.isEmpty()) { callFrameUrl.clear(); emit doorbellCallFrameChanged(); }
}
void SurfaceTransport::callMessage(const QJsonObject &m) {
    const auto type = m.value("type").toString();
    if (!callEnabled || !doorbellEnabled) { retry(); return; }
    if (type == "doorbell_call_ready") {
        // After the doorbell itself, once a session.
        if (m.size() != 3 || !m.value("answerable").isBool() || !doorbellKnown) { retry(); return; }
        callKnown = true; callAnswerable = m.value("answerable").toBool(); lastReceive.restart();
        emit doorbellCallChanged(); return;
    }
    if (!callKnown) { retry(); return; }
    const auto call = m.value("call").toString();
    if (!matches(uuidPattern(), call)) { retry(); return; }
    lastReceive.restart();
    const bool ours = call == callId && !callId.isEmpty();
    const bool active = ours && (callState == "connecting" || callState == "live");
    if (type == "doorbell_call" && m.size() == 5 && m.value("state").isString() && m.value("reason").isString()) {
        static const auto ended = setOf(P::call_ended_reasons), failed = setOf(P::call_failed_reasons);
        const auto state = m.value("state").toString(), reason = m.value("reason").toString();
        const bool valid = ((state == "connecting" || state == "live") && reason.isEmpty()) || (state == "ended" && ended.contains(reason)) || (state == "failed" && failed.contains(reason));
        if (!valid) { retry(); return; }
        const bool final = state == "ended" || state == "failed";
        if (callFinished.contains(call)) {
            // A call ended here: what the gateway still says about it changes nothing shown.
            if (final && call == callFinished.last()) { callAwaitingFinal = false; emit doorbellCallChanged(); }
            return;
        }
        if (!active) { retry(); return; }
        if (state == "connecting") { if (callState != "connecting") retry(); return; }
        if (state == "live") { if (callState != "connecting") { retry(); return; } callSet("live", ""); return; }
        callSet(state, reason);
        return;
    }
    if ((type == "doorbell_call_video" || type == "doorbell_call_audio") && m.size() == 5) {
        if (!active && (callFinished.contains(call) || ours)) return;     // late, for a call that has ended
        if (!active || callState != "live") { retry(); return; }
        if (type == "doorbell_call_video") callPicture(m); else callSound(m);
        return;
    }
    retry();
}
static QByteArray strictBase64(const QJsonValue &v, int most) {
    const auto text = v.toString();
    if (!v.isString() || text.isEmpty() || text.size() > (most + 2) / 3 * 4) return {};
    const auto result = QByteArray::fromBase64Encoding(text.toLatin1(), QByteArray::AbortOnBase64DecodingErrors);
    if (result.decodingStatus != QByteArray::Base64DecodingStatus::Ok || result.decoded.size() > most) return {};
    return result.decoded;
}
void SurfaceTransport::callPicture(const QJsonObject &m) {
    const auto seq = m.value("seq");
    if (!seq.isDouble() || seq.toDouble() != double(seq.toInteger()) || seq.toInteger() <= callVideoSeq || seq.toInteger() > P::call_video_seq_most) { retry(); return; }
    const auto jpeg = strictBase64(m.value("jpeg"), callJpegMost);
    if (jpeg.size() < 4 || !jpeg.startsWith("\xff\xd8")) { retry(); return; }
    callVideoSeq = int(seq.toInteger());
    // Three names in turn, each written whole: the picture being read is never the one being written.
    const auto directory = clipDirectory.isEmpty() ? QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation) : clipDirectory;
    const auto path = QDir(directory).filePath(QString("doorbell-call-%1.jpg").arg(callFrameCount++ % callFramesKept));
    QSaveFile file(path);
    if (directory.isEmpty() || !file.open(QIODevice::WriteOnly) || file.write(jpeg) != jpeg.size() || !file.commit()) {
        emit diagnostic({{"event","doorbell_call"},{"result","picture-write-failed"}}); return;
    }
    QFile::setPermissions(path, QFile::ReadOwner | QFile::WriteOwner);
    if (!callFrameFiles.contains(path)) callFrameFiles.append(path);
    callFrameUrl = QUrl::fromLocalFile(path).toString();
    emit doorbellCallFrameChanged();
}
void SurfaceTransport::callSound(const QJsonObject &m) {
    const auto seq = m.value("seq");
    if (!seq.isDouble() || seq.toDouble() != double(seq.toInteger()) || seq.toInteger() <= callAudioSeq || seq.toInteger() > P::call_audio_seq_most) { retry(); return; }
    const auto pcm = strictBase64(m.value("pcm"), callPcmMost);
    if (pcm.isEmpty() || pcm.size() % 2) { retry(); return; }
    callAudioSeq = int(seq.toInteger());
    // Loudness: the RMS of the chunk on a 60 dB scale.
    const auto *samples = reinterpret_cast<const qint16 *>(pcm.constData());
    const int n = int(pcm.size() / 2);
    double sum = 0;
    for (int i = 0; i < n; ++i) { const double v = qFromLittleEndian(samples[i]); sum += v * v; }
    const double rms = qSqrt(sum / n) / 32768.0;
    const qreal level = rms <= 0 ? 0 : qBound(0.0, (20 * std::log10(rms) + 60) / 60, 1.0);
    if (!qFuzzyCompare(level + 1, callLevel + 1)) { callLevel = level; emit doorbellCallLevelChanged(); }
    emit doorbellCallAudio(pcm);
}
