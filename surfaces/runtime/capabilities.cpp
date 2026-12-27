#include "capabilities.h"
#include "model.h"
#include "transport.h"

Capability::Capability(const QString &name, const QStringList &actions, const Switch &s, SurfaceTransport *transport, const QString &needs)
    : QObject(nullptr), t(transport), label(name), partner(needs), words(actions), toggle(s) {}

bool Capability::advertised() const {
    if (words.isEmpty() || !enabled()) return false;
    if (partner.isEmpty()) return true;
    const auto *other = registry ? registry->find(partner) : nullptr;
    return other && other->enabled();
}

bool Capability::setEnabled(bool on) {
    if (!toggle.set) return false;
    if (enabled() == on) return true;
    toggle.set(on);
    emit advertisedChanged();
    // Its partner's advertisement may follow it.
    if (registry) for (auto *c : registry->all()) if (c->partner == label) emit c->advertisedChanged();
    return true;
}

// ---- lights (light-actions-v1) ------------------------------------------------------------
LightsCapability::LightsCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("lights", {"light-state-v1"}, s, transport) {
    connect(t, &SurfaceTransport::lightsChanged, this, &Capability::changed);
}
QVariantList LightsCapability::lights() const { return t->lights(); }
QString LightsCapability::lightStatus() const { return t->lightStatus(); }
void LightsCapability::setLight(const QString &control, bool on) { t->setLight(control, on); }

// ---- light-groups (light-groups-v1, with light-room-v1) -------------------------------------
LightGroupsCapability::LightGroupsCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("light-groups", {"light-group-v1", "light-room-v1"}, s, transport) {
    connect(t, &SurfaceTransport::lightGroupsChanged, this, &Capability::changed);
}
QVariant LightGroupsCapability::lightGroups() const { return t->lightGroups(); }
QVariant LightGroupsCapability::scenes() const { return t->scenes(); }
void LightGroupsCapability::setGroupLevel(const QString &group, int percent) { t->setGroupLevel(group, percent); }
void LightGroupsCapability::setGroupTone(const QString &group, const QString &tone) { t->setGroupTone(group, tone); }
void LightGroupsCapability::setGroupPower(const QString &group, bool on) { t->setGroupPower(group, on); }
void LightGroupsCapability::setScene(const QString &scene) { t->setScene(scene); }

// ---- tv (tv-keys-v1, with tv-app-v1) --------------------------------------------------------
TvCapability::TvCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("tv", {"tv-key-v1", "tv-app-v1"}, s, transport) {
    connect(t, &SurfaceTransport::tvsChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::tvAppsChanged, this, &TvCapability::appsChanged);
    connect(t, &SurfaceTransport::tvResult, this, &TvCapability::tvResult);
}
QVariant TvCapability::tvs() const { return t->tvs(); }
QVariant TvCapability::tvApps() const { return t->tvApps(); }
bool TvCapability::tvKey(const QString &tv, const QString &key) { return t->tvKey(tv, key); }
bool TvCapability::tvRecentRemove(const QString &tv, const QString &app) { return t->tvRecentRemove(tv, app); }

// ---- room-lights (room-lights-v1) -----------------------------------------------------------
RoomLightsCapability::RoomLightsCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("room-lights", {"room-lights-v1"}, s, transport) {
    connect(t, &SurfaceTransport::roomLightsChanged, this, &Capability::changed);
}
QVariant RoomLightsCapability::roomLights() const { return t->roomLights(); }
bool RoomLightsCapability::roomLightSet(const QString &target, const QString &kind, const QVariant &value) {
    return t->roomLightSet(target, kind, value);
}

// ---- doorbell (doorbell-v1) -----------------------------------------------------------------
DoorbellCapability::DoorbellCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("doorbell", {"doorbell-v1"}, s, transport) {
    connect(t, &SurfaceTransport::doorbellChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::doorbellEvent, this, &DoorbellCapability::doorbellEvent);
}
QVariant DoorbellCapability::doorbell() const { return t->doorbell(); }

// ---- tv-text (tv-text-v1): only with the TV keys -------------------------------------------
TvTextCapability::TvTextCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("tv-text", {"tv-text-v1"}, s, transport, "tv") {
    connect(t, &SurfaceTransport::tvTextChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::tvTextResult, this, &TvTextCapability::tvTextResult);
}
QVariant TvTextCapability::tvText() const { return t->tvText(); }
bool TvTextCapability::tvKeyboard(const QString &tv, bool open) { return t->tvKeyboard(tv, open); }
bool TvTextCapability::tvTextSend(const QString &tv, const QString &text) { return t->tvTextSend(tv, text); }
bool TvTextCapability::tvTextEnd(const QString &tv) { return t->tvTextEnd(tv); }

// ---- tv-titles (tv-titles-v1): only with the TV keys and apps -------------------------------
TvTitlesCapability::TvTitlesCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("tv-titles", {"tv-titles-v1"}, s, transport, "tv") {
    connect(t, &SurfaceTransport::tvTitlesChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::tvTitleThumbsChanged, this, &TvTitlesCapability::thumbsChanged);
    connect(t, &SurfaceTransport::tvTitleResults, this, &TvTitlesCapability::tvTitleResults);
    connect(t, &SurfaceTransport::tvTitleResult, this, &TvTitlesCapability::tvTitleResult);
}
QVariant TvTitlesCapability::tvTitles() const { return t->tvTitles(); }
QVariant TvTitlesCapability::tvTitleThumbs() const { return t->tvTitleThumbs(); }
bool TvTitlesCapability::tvTitleSearch(const QString &tv, const QString &text) { return t->tvTitleSearch(tv, text); }
bool TvTitlesCapability::tvTitleOpen(const QString &tv, const QString &ref) { return t->tvTitleOpen(tv, ref); }
bool TvTitlesCapability::tvTitleRemove(const QString &tv, const QString &ref) { return t->tvTitleRemove(tv, ref); }
bool TvTitlesCapability::tvTitleKeep(const QString &tv, const QString &ref, bool keep) { return t->tvTitleKeep(tv, ref, keep); }
bool TvTitlesCapability::tvTitleResume(const QString &tv) { return t->tvTitleResume(tv); }
bool TvTitlesCapability::tvTitleThumb(const QString &tv, const QString &thumb) { return t->tvTitleThumb(tv, thumb); }

// ---- room-names (room-names-v1): beside the light-groups and tv rows ------------------------
RoomNamesCapability::RoomNamesCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("room-names", {"room-names-v1"}, s, transport) {}

// ---- home-data (home-data-v1): the weather from RupertHome ----------------------------------
HomeDataCapability::HomeDataCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("home-data", {"home-data-v1"}, s, transport) {
    connect(t, &SurfaceTransport::weatherChanged, this, &Capability::changed);
}
QVariant HomeDataCapability::weather() const { return t->weather(); }

// ---- doorbell-call (doorbell-call-v1): only with the doorbell -------------------------------
DoorbellCallCapability::DoorbellCallCapability(SurfaceTransport *transport, const Switch &s)
    : Capability("doorbell-call", {"doorbell-call-v1"}, s, transport, "doorbell") {
    connect(t, &SurfaceTransport::doorbellCallChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::doorbellCallFrameChanged, this, &DoorbellCallCapability::frameChanged);
    connect(t, &SurfaceTransport::doorbellCallLevelChanged, this, &DoorbellCallCapability::levelChanged);
}
QVariant DoorbellCallCapability::doorbellCall() const { return t->doorbellCall(); }
QString DoorbellCallCapability::doorbellCallFrame() const { return t->doorbellCallFrame(); }
qreal DoorbellCallCapability::doorbellCallLevel() const { return t->doorbellCallLevel(); }
bool DoorbellCallCapability::doorbellAnswer() { return t->doorbellAnswer(); }
void DoorbellCallCapability::doorbellHangUp() { t->doorbellHangUp(); }

// ---- rupertlife: the snapshot's interface ---------------------------------------------------
RupertLifeCapability::RupertLifeCapability(SurfaceTransport *transport, SurfaceModel *m)
    : Capability("rupertlife", {}, {}, transport), model(m) {
    connect(model, &SurfaceModel::changed, this, &Capability::changed);
    connect(model, &SurfaceModel::feedbackChanged, this, &Capability::changed);
    connect(model, &SurfaceModel::deliveryChanged, this, &Capability::changed);
}
QString RupertLifeCapability::title() const { return model->title(); }
QVariantList RupertLifeCapability::controls() const { return model->controls(); }
QString RupertLifeCapability::feedback() const { return model->feedback(); }
QString RupertLifeCapability::delivery() const { return model->delivery(); }
void RupertLifeCapability::interact(const QString &id, const QVariant &value) { model->interact(id, value); }

// ---- system: the session and the tablet's own bindings --------------------------------------
SystemCapability::SystemCapability(SurfaceTransport *transport) : Capability("system", {}, {}, transport) {
    connect(t, &SurfaceTransport::statusChanged, this, &Capability::changed);
}
QString SystemCapability::status() const { return t->status(); }
bool SystemCapability::synchronized() const { return t->synchronized(); }
QString SystemCapability::connectionPhase() const { return t->connectionPhase(); }
void SystemCapability::attach(QObject *b, QObject *c, QObject *w) {
    brightnessObject = b; batteryObject = c; windowObject = w;
    emit devicesChanged();
}

// ---- the registry ---------------------------------------------------------------------------
bool CapabilityRegistry::add(Capability *c) {
    if (!c || c->name().isEmpty() || find(c->name())) return false;
    c->setParent(this);
    c->registry = this;
    list.append(c);
    return true;
}
QStringList CapabilityRegistry::names() const {
    QStringList out;
    for (const auto *c : list) out.append(c->name());
    return out;
}
Capability *CapabilityRegistry::find(const QString &name) const {
    for (auto *c : list) if (c->name() == name) return c;
    return nullptr;
}
QObject *CapabilityRegistry::capability(const QString &name) const { return find(name); }
bool CapabilityRegistry::enable(const QString &name, bool on) {
    auto *c = find(name);
    return c && c->setEnabled(on);
}
QStringList CapabilityRegistry::advertisedActions() const {
    QStringList out;
    for (const auto *c : list) if (c->advertised()) out += c->actions();
    return out;
}
