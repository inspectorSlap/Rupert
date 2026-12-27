#include "household.h"
#include "protocol_limits.h"
#include "transport.h"
#include <QDate>
#include <QDir>
#include <QFile>
#include <QHostAddress>
#include <QJsonArray>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QStandardPaths>
#include <QUrl>
#include <QUuid>
#include <algorithm>
#include <cmath>

namespace P = rupert_protocol;
namespace {
bool is(const char *pattern, const QJsonValue &v) {
    static QHash<const char *, QRegularExpression> made;
    auto it = made.find(pattern);
    if (it == made.end()) it = made.insert(pattern, QRegularExpression(QString::fromLatin1(pattern)));
    return v.isString() && it->match(v.toString()).hasMatch();
}
constexpr const char *groceryId = "\\A[a-z][a-z0-9]{3,40}\\z", *pictureId = "\\A[A-Za-z0-9_-]{16}\\z";
template <int N> bool oneOf(const char *const (&items)[N], const QJsonValue &v) {
    if (!v.isString()) return false;
    const auto text = v.toString();
    return std::any_of(std::begin(items), std::end(items), [&](const char *item) { return text == QLatin1String(item); });
}
bool whole(const QJsonValue &v, qint64 least, qint64 most) {
    return v.isDouble() && v.toDouble() == double(v.toInteger()) && v.toInteger() >= least && v.toInteger() <= most;
}
// Printable, as the gateway counts it: no controls, line breaks or lone surrogates.
bool text(const QJsonValue &v, int most, int least = 1) {
    const auto t = v.toString();
    if (!v.isString() || t.size() < least || t.size() > most || !t.isValidUtf16()) return false;
    for (const auto c : t) switch (c.category()) {
        case QChar::Other_Control: case QChar::Other_Format: case QChar::Separator_Line: case QChar::Separator_Paragraph: return false;
        case QChar::Separator_Space: if (c != u' ') return false; break;
        default: break;
    }
    return true;
}
template <typename F> bool maybe(const QJsonValue &v, F check) { return v.isNull() || check(v); }
bool cents(const QJsonValue &v) { return maybe(v, [](const QJsonValue &x) { return whole(x, 0, P::groceries_cents_most); }); }
bool quantity(const QJsonValue &v) { return v.isDouble() && v.toDouble() >= 0.1 && v.toDouble() <= P::groceries_quantity_most; }
bool product(const QJsonValue &v) { return maybe(v, [](const QJsonValue &x) { return is(groceryId, x); }); }
bool picture(const QJsonValue &v) { return maybe(v, [](const QJsonValue &x) { return is(pictureId, x); }); }
bool shortText(const QJsonValue &v, int most) { return maybe(v, [most](const QJsonValue &x) { return text(x, most); }); }
// What it costs: today's price or the last one known (`dated`), and the store's own without the sale.
bool price(const QJsonObject &r) {
    return cents(r.value("cents")) && cents(r.value("regular")) && maybe(r.value("sale_ends"), [](const QJsonValue &v) { return is(P::calendar_date_pattern, v); }) && r.value("dated").isBool();
}
bool named(const QJsonValue &v) {
    const auto m = v.toObject();
    return v.isObject() && m.size() == 2 && is(groceryId, m.value("product")) && text(m.value("name"), P::groceries_name_most);
}
bool planRow(const QJsonObject &r) {
    const auto kin = r.value("kin").toArray();
    return r.size() == 23 && r.value("new").isBool() && is(groceryId, r.value("id")) && product(r.value("product")) && text(r.value("name"), P::groceries_name_most) &&
           shortText(r.value("size"), P::groceries_size_most) && oneOf(P::groceries_sections, r.value("section")) && r.value("in").isBool() && quantity(r.value("quantity")) &&
           oneOf(P::groceries_units, r.value("unit")) && price(r) && cents(r.value("usual")) && cents(r.value("best")) &&
           picture(r.value("picture")) && shortText(r.value("why"), P::groceries_why_most) && maybe(r.value("keeps_days"), [](const QJsonValue &v) { return whole(v, 1, 6); }) &&
           maybe(r.value("swap"), named) && maybe(r.value("weeks"), [](const QJsonValue &v) { return whole(v, 2, 52); }) &&
           whole(r.value("bought"), 0, P::groceries_weeks_most) && whole(r.value("of"), 0, P::groceries_weeks_most) &&
           r.value("kin").isArray() && kin.size() <= P::groceries_kin_most && std::all_of(kin.begin(), kin.end(), named);
}
bool listRow(const QJsonObject &r) {
    return r.size() == 13 && is(groceryId, r.value("id")) && product(r.value("product")) && text(r.value("name"), P::groceries_name_most) && shortText(r.value("size"), P::groceries_size_most) &&
           quantity(r.value("quantity")) && oneOf(P::groceries_units, r.value("unit")) && price(r) &&
           picture(r.value("picture")) && is(P::utc_second_pattern, r.value("added_at")) && r.value("waiting").isBool();
}
bool foundRow(const QJsonObject &r) {
    return r.size() == 8 && is(groceryId, r.value("product")) && text(r.value("name"), P::groceries_name_most) && shortText(r.value("size"), P::groceries_size_most) &&
           price(r) && picture(r.value("picture"));
}
bool whenRow(const QJsonObject &r) {
    return r.size() == 4 && is(groceryId, r.value("id")) && maybe(r.value("by"), [](const QJsonValue &v) { return is(P::calendar_date_pattern, v); }) && r.value("wait").isBool() && shortText(r.value("why"), P::groceries_why_most);
}
bool laterRow(const QJsonObject &r) {
    const auto due = r.value("due").toArray();
    return r.size() == 2 && is(P::calendar_date_pattern, r.value("day")) && r.value("due").isArray() && due.size() <= P::groceries_due_most && std::all_of(due.begin(), due.end(), named);
}
bool orderRow(const QJsonObject &r) {
    const auto pictures = r.value("pictures").toArray();
    return r.size() == 7 && whole(r.value("unpriced"), 0, P::groceries_bought_most) && is(groceryId, r.value("id")) && is(P::calendar_date_pattern, r.value("day")) && text(r.value("store"), P::groceries_store_most) && whole(r.value("count"), 0, P::groceries_bought_most) &&
           whole(r.value("cents"), 0, P::groceries_order_cents_most) && r.value("pictures").isArray() && pictures.size() <= P::groceries_order_pictures_most &&
           std::all_of(pictures.begin(), pictures.end(), [](const QJsonValue &v) { return is(pictureId, v); });
}
bool cartRow(const QJsonObject &r) {
    const auto amount = [](const QJsonValue &v) { return v.isDouble() && v.toDouble() >= 0 && v.toDouble() <= P::groceries_quantity_most; };
    return r.size() == 18 && is(groceryId, r.value("id")) && product(r.value("row")) && product(r.value("product")) && text(r.value("name"), P::groceries_name_most) &&
           shortText(r.value("size"), P::groceries_size_most) && amount(r.value("quantity")) && amount(r.value("held")) && oneOf(P::groceries_units, r.value("unit")) && price(r) &&
           picture(r.value("picture")) && maybe(r.value("keeps_days"), [](const QJsonValue &v) { return whole(v, 1, 6); }) && product(r.value("item")) && product(r.value("line")) &&
           maybe(r.value("going"), [](const QJsonValue &v) { return oneOf(P::groceries_cart_goings, v); }) && shortText(r.value("why"), P::groceries_why_most);
}
bool boughtRow(const QJsonObject &r) {
    return r.size() == 7 && product(r.value("product")) && text(r.value("name"), P::groceries_name_most) && shortText(r.value("size"), P::groceries_size_most) && quantity(r.value("quantity")) &&
           oneOf(P::groceries_units, r.value("unit")) && cents(r.value("paid")) && picture(r.value("picture"));
}
// Rows of one kind, at most so many, no two with one `key` (null: they may repeat).
bool rows(const QJsonValue &v, int most, const char *key, bool (*check)(const QJsonObject &), QVariantList &out) {
    if (!v.isArray() || v.toArray().size() > most) return false;
    QSet<QString> ids;
    for (const auto &entry : v.toArray()) {
        const auto r = entry.toObject(); const auto id = key ? r.value(QLatin1String(key)).toString() : QString::number(out.size());
        if (!entry.isObject() || !check(r) || ids.contains(id)) return false;
        ids.insert(id); out.append(r.toVariantMap());
    }
    return true;
}
}

// ---- the whole house -------------------------------------------------------------------------------------
HouseCapability::HouseCapability(SurfaceTransport *transport, const Switch &s) : Capability("house", {"house-v1"}, s, transport) {
    ticking.setInterval(1000);
    connect(&ticking, &QTimer::timeout, this, [this] {
        if (event.isEmpty()) { ticking.stop(); return; }
        if (t->uptime.elapsed() - since <= (taken ? resultMostMs : receiptMostMs)) return;
        // Its receipt may still come: remembered, as for any light request given up on.
        t->expired.append(event); while (t->expired.size() > t->expiredMost) t->expired.removeFirst();
        event.clear(); asked["result"] = "unknown"; ticking.stop();
        t->changed(SurfaceTransport::LightingParts); emit changed();
    });
    // The other light contracts share the one request: their coming and going is this one's enabled too.
    connect(t, &SurfaceTransport::roomLightsChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::statusChanged, this, &Capability::changed);
}
bool HouseCapability::free() const { return t->ready && known && !t->lightBusy(); }
QVariant HouseCapability::rooms() const {
    if (!known) return {};
    QVariantList out;
    const bool can = free(), mine = !event.isEmpty();
    const auto kind = asked.value("kind").toString(), target = asked.value("target").toString(), where = asked.value("room").toString();
    for (const auto &entry : held) {
        auto room = entry.toMap();
        const bool here = mine && (where == room.value("id").toString() || where == QLatin1String(P::house_room));
        QVariantList lights, scenes;
        for (const auto &l : room.value("lights").toList()) {
            auto row = l.toMap();
            row["enabled"] = can && row.value("available").toBool();
            row["pending"] = here && target == row.value("id").toString();
            lights.append(row);
        }
        for (const auto &s : room.value("scenes").toList()) {
            auto row = s.toMap();
            row["enabled"] = can && row.value("available").toBool();
            row["pending"] = here && kind == "scene" && asked.value("value").toString() == row.value("id").toString();
            scenes.append(row);
        }
        room["lights"] = lights; room["scenes"] = scenes; room["pending"] = here;
        room["tvPending"] = here && target == QLatin1String(P::house_tv);
        out.append(room);
    }
    return out;
}
bool HouseCapability::set(const QString &room, const QString &target, const QString &kind, const QVariant &value) {
    if (!free()) return false;
    const bool off = kind == "power" && value.typeId() == QMetaType::Bool && !value.toBool();
    QJsonValue wire(QJsonValue::Undefined);
    if (room == QLatin1String(P::house_room)) {
        if (off && (target == "room" || target == QLatin1String(P::house_tv))) wire = false;
    } else for (const auto &entry : std::as_const(held)) {
        const auto r = entry.toMap();
        if (r.value("id").toString() != room) continue;
        if (target == QLatin1String(P::house_tv)) { if (off && r.value("tv").isValid() && !r.value("tv").isNull()) wire = false; }
        else wire = SurfaceTransport::lightRequest(r.value("lights").toList(), r.value("scenes").toList(), target, kind, value);
    }
    if (wire.isUndefined()) return false;
    event = QUuid::createUuid().toString(QUuid::WithoutBraces); taken = false; since = t->uptime.elapsed();
    asked = {{"room", room}, {"target", target}, {"kind", kind}, {"value", wire.toVariant()}, {"result", "sending"}};
    ticking.start();
    emit t->diagnostic({{"event", "house_sent"}, {"kind", kind}, {"event_id", event}});
    const auto id = event;
    t->changed(SurfaceTransport::LightingParts); emit changed();
    return t->send({{"v", 1}, {"type", "house_set"}, {"event_id", id}, {"room", room}, {"target", target}, {"kind", kind}, {"value", wire}});
}
bool HouseCapability::ack(const QString &id) {
    if (event.isEmpty() || id != event) return false;
    if (!taken) { taken = true; since = t->uptime.elapsed(); }
    asked["result"] = "received";
    t->lastReceive.restart(); emit changed(); return true;
}
void HouseCapability::frame(const QString &type, const QJsonObject &m) {
    if (type == "house" && enabled() && m.size() == 3 && m.value("rooms").isArray()) {
        const auto list = m.value("rooms").toArray();
        if (list.isEmpty() || list.size() > P::house_rooms_most) { t->retry(); return; }
        QVariantList next; QSet<QString> ids;
        for (const auto &entry : list) {
            const auto r = entry.toObject(), tv = r.value("tv").toObject();
            const auto id = r.value("id").toString();
            QVariantList lights, scenes; QVariantMap state;
            if (r.size() != 6 || !is(P::name_id_pattern, r.value("id")) || ids.contains(id) || !text(r.value("label"), P::room_label_most) ||
                !SurfaceTransport::roomRows(r, lights, scenes, state) ||
                !(r.value("tv").isNull() || (tv.size() == 1 && (tv.value("on").isBool() || tv.value("on").isNull())))) { t->retry(); return; }
            // Stricter than a room_lights frame, which came first: every word a person reads is printable.
            const auto plain = [](const QVariantList &rows, const char *key, int most) {
                return std::all_of(rows.begin(), rows.end(), [&](const QVariant &v) { return text(v.toMap().value(QLatin1String(key)).toJsonValue(), most); }); };
            if (scenes.isEmpty() || !plain(lights, "label", P::room_label_most) || !plain(lights, "area", P::room_area_most) || !plain(scenes, "label", P::room_label_most)) { t->retry(); return; }
            ids.insert(id);
            next.append(QVariantMap{{"id", id}, {"label", r.value("label").toString()}, {"lights", lights}, {"scenes", scenes}, {"room", state},
                                    {"tv", r.value("tv").isNull() ? QVariant::fromValue(nullptr) : QVariant(QVariantMap{{"on", tv.value("on").toVariant()}})}});
        }
        held = next; known = true;
        t->lastReceive.restart(); emit changed(); return;
    }
    if (type == "house_result" && enabled() && m.size() == 4 && is(P::uuid_pattern, m.value("event_id")) && oneOf(P::group_executions, m.value("execution"))) {
        if (m.value("event_id").toString() == event && !event.isEmpty()) {
            if (!taken) { t->retry(); return; }                 // a result before its receipt
            const auto execution = m.value("execution").toString();
            asked["result"] = execution == "state-confirmed" ? "confirmed" : execution;
            event.clear(); ticking.stop();
            emit t->diagnostic({{"event", "house_result"}, {"kind", asked.value("kind").toString()}, {"execution", execution}});
        }
        t->lastReceive.restart(); t->changed(SurfaceTransport::LightingParts); emit changed(); return;
    }
    t->retry();
}
void HouseCapability::lost() {
    // Whether it was carried out is not known, and it is not asked for again.
    event.clear(); ticking.stop(); known = false; asked.clear();
    emit changed();
}

// ---- saving a scene -----------------------------------------------------------------------------------------
SceneSaveCapability::SceneSaveCapability(SurfaceTransport *transport, const Switch &s) : Capability("scene-save", {"scene-save-v1"}, s, transport) {
    ticking.setInterval(1000);
    connect(&ticking, &QTimer::timeout, this, [this] {
        if (event.isEmpty()) { ticking.stop(); return; }
        if (t->uptime.elapsed() - since <= (taken ? resultMostMs : receiptMostMs)) return;
        t->expired.append(event); while (t->expired.size() > t->expiredMost) t->expired.removeFirst();
        event.clear(); asked["result"] = "unknown"; ticking.stop();
        t->changed(SurfaceTransport::LightingParts); emit changed();
    });
    // The light contracts share the one request: their coming and going is this one's enabled too.
    connect(t, &SurfaceTransport::roomLightsChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::lightGroupsChanged, this, &Capability::changed);
    connect(t, &SurfaceTransport::statusChanged, this, &Capability::changed);
}
bool SceneSaveCapability::free() const { return t->ready && known && !t->lightBusy(); }
bool SceneSaveCapability::save(const QString &room, const QString &scene, const QString &kind) {
    if (!free() || (kind != "save" && kind != "undo")) return false;
    const auto row = held.value(room).toMap().value(scene).toMap();
    if (row.isEmpty() || (kind == "save" && row.value("fixed").toBool())) return false;
    event = QUuid::createUuid().toString(QUuid::WithoutBraces); taken = false; since = t->uptime.elapsed();
    asked = {{"room", room}, {"scene", scene}, {"kind", kind}, {"result", "sending"}};
    ticking.start();
    emit t->diagnostic({{"event", "scene_save_sent"}, {"kind", kind}, {"event_id", event}});
    const auto id = event;
    t->changed(SurfaceTransport::LightingParts); emit changed();
    return t->send({{"v", 1}, {"type", "scene_save"}, {"event_id", id}, {"room", room}, {"scene", scene}, {"kind", kind}});
}
bool SceneSaveCapability::ack(const QString &id) {
    if (event.isEmpty() || id != event) return false;
    if (!taken) { taken = true; since = t->uptime.elapsed(); }
    asked["result"] = "received";
    t->lastReceive.restart(); emit changed(); return true;
}
void SceneSaveCapability::frame(const QString &type, const QJsonObject &m) {
    if (type == "scene_saves" && enabled() && m.size() == 3 && m.value("rooms").isArray()) {
        const auto list = m.value("rooms").toArray();
        if (list.isEmpty() || list.size() > P::house_rooms_most) { t->retry(); return; }
        QVariantMap next;
        for (const auto &entry : list) {
            const auto r = entry.toObject(); const auto id = r.value("id").toString(); const auto scenes = r.value("scenes").toArray();
            if (!entry.isObject() || r.size() != 2 || !is(P::name_id_pattern, r.value("id")) || next.contains(id) || !r.value("scenes").isArray() ||
                scenes.isEmpty() || scenes.size() > P::room_scenes_most) { t->retry(); return; }
            QVariantMap rows;
            for (const auto &item : scenes) {
                const auto s = item.toObject(); const auto sid = s.value("id").toString(); const auto lights = s.value("lights").toArray();
                if (!item.isObject() || s.size() != 4 || !is(P::name_id_pattern, s.value("id")) || rows.contains(sid) || !s.value("fixed").isBool() ||
                    !s.value("undo").isBool() || !s.value("lights").isArray() || lights.isEmpty() || lights.size() > P::room_lights_most) { t->retry(); return; }
                QVariantList levels; QSet<QString> named;
                for (const auto &l : lights) {
                    const auto o = l.toObject(); const auto lid = o.value("id").toString(); const auto level = o.value("level"), tone = o.value("tone");
                    if (!l.isObject() || o.size() != 3 || !is(P::name_id_pattern, o.value("id")) || named.contains(lid) ||
                        !(level.isDouble() && level.toDouble() == level.toInt() && level.toInt() >= 0 && level.toInt() <= P::scene_level_most) ||
                        !(tone.isNull() || oneOf(P::tones, tone) || oneOf(P::scene_tones, tone))) { t->retry(); return; }
                    named.insert(lid);
                    levels.append(QVariantMap{{"id", lid}, {"level", level.toInt()}, {"tone", tone.isNull() ? QVariant::fromValue(nullptr) : QVariant(tone.toString())}});
                }
                rows.insert(sid, QVariantMap{{"fixed", s.value("fixed").toBool()}, {"undo", s.value("undo").toBool()}, {"lights", levels}});
            }
            next.insert(id, rows);
        }
        held = next; known = true;
        t->lastReceive.restart(); emit changed(); return;
    }
    if (type == "scene_save_result" && enabled() && m.size() == 4 && is(P::uuid_pattern, m.value("event_id")) && oneOf(P::scene_save_outcomes, m.value("outcome"))) {
        if (m.value("event_id").toString() == event && !event.isEmpty()) {
            if (!taken) { t->retry(); return; }                 // a result before its receipt
            asked["result"] = m.value("outcome").toString();
            event.clear(); ticking.stop();
            emit t->diagnostic({{"event", "scene_save_result"}, {"kind", asked.value("kind").toString()}, {"outcome", asked.value("result").toString()}});
        }
        t->lastReceive.restart(); t->changed(SurfaceTransport::LightingParts); emit changed(); return;
    }
    t->retry();
}
void SceneSaveCapability::lost() {
    // Whether it was carried out is not known, and it is not asked for again.
    if (!event.isEmpty()) asked["result"] = "unknown";
    event.clear(); ticking.stop(); known = false;
    emit changed();
}

// ---- the recipes ---------------------------------------------------------------------------------------------
RecipesCapability::RecipesCapability(SurfaceTransport *transport, const Switch &s) : Capability("recipes", {"recipes-v1"}, s, transport) {
    connect(t, &SurfaceTransport::statusChanged, this, &Capability::changed);
}
namespace { constexpr const char *recipeId = "\\Ar[0-9a-f]{16}\\z"; constexpr qint64 recipeNumberMost = 1000000000; }
bool RecipesCapability::ready() const { return t->ready && known; }
// The page runs beside the gateway (recipes/service.py, its port); a tablet reached over a cable knows only a loopback name.
QString RecipesCapability::page() const {
    const QHostAddress address(t->host);
    if (t->host.isEmpty() || t->host == "localhost" || (!address.isNull() && (address.isLoopback() || address.protocol() == QAbstractSocket::IPv6Protocol))) return {};
    return t->host + ":9459";
}
bool RecipesCapability::has(const QString &id) const {
    return std::any_of(rows.begin(), rows.end(), [&](const QVariant &r) { return r.toMap().value("id").toString() == id; });
}
bool RecipesCapability::fetch(const QString &id) {
    if (!ready() || !has(id)) return false;
    if (gone == id) { gone.clear(); emit changed(); }
    return t->send({{"v", 1}, {"type", "recipe_get"}, {"id", id}});
}
bool RecipesCapability::remove(const QString &id) {
    return ready() && has(id) && t->send({{"v", 1}, {"type", "recipe_remove"}, {"id", id}});
}
void RecipesCapability::frame(const QString &type, const QJsonObject &m) {
    const auto head = [](const QJsonObject &o) {
        return is(recipeId, o.value("id")) && whole(o.value("rev"), 1, recipeNumberMost) && text(o.value("name"), P::recipe_name_most) &&
            text(o.value("serves"), P::recipe_short_most, 0) && text(o.value("time"), P::recipe_short_most, 0);
    };
    if (type == "recipes" && enabled() && m.value("recipes").isArray() && m.size() == (m.contains("sent") ? 4 : 3)) {
        const auto list = m.value("recipes").toArray(); const auto s = m.value("sent").toObject();
        if (list.size() > P::recipes_most || (m.contains("sent") && !(m.value("sent").isObject() && s.size() == 3 && is(recipeId, s.value("id")) &&
            whole(s.value("n"), 1, recipeNumberMost) && whole(s.value("ago"), 0, P::recipe_ago_most)))) { t->retry(); return; }
        QVariantList next; QSet<QString> ids;
        for (const auto &entry : list) {
            const auto o = entry.toObject(); const auto id = o.value("id").toString();
            if (!entry.isObject() || o.size() != 8 || !head(o) || ids.contains(id) || !whole(o.value("ingredients"), 0, P::recipe_lines_most) ||
                !whole(o.value("steps"), 0, P::recipe_steps_most) || !is(P::utc_second_pattern, o.value("shown"))) { t->retry(); return; }
            ids.insert(id); next.append(o.toVariantMap());
        }
        rows = next; last = s.toVariantMap(); known = heard = true;
        for (const auto &id : QStringList(order)) if (!ids.contains(id)) { order.removeAll(id); held.remove(id); }
        emit changed(); return;
    }
    if (type == "recipe" && known && m.size() == 9 && head(m) && m.value("ingredients").isArray() && m.value("steps").isArray()) {
        const auto lines = m.value("ingredients").toArray(), steps = m.value("steps").toArray();
        const auto all = [](const QJsonArray &a, int most, int longest) {
            return a.size() <= most && std::all_of(a.begin(), a.end(), [=](const QJsonValue &v) { return text(v, longest); });
        };
        if (!all(lines, P::recipe_lines_most, P::recipe_line_most) || !all(steps, P::recipe_steps_most, P::recipe_step_most)) { t->retry(); return; }
        const auto id = m.value("id").toString();
        auto one = m.toVariantMap(); one.remove("v"); one.remove("type");
        held[id] = one; order.removeAll(id); order.append(id);
        while (order.size() > heldMost) held.remove(order.takeFirst());
        if (gone == id) gone.clear();
        emit changed(); return;
    }
    if (type == "recipe_none" && known && m.size() == 3 && is(recipeId, m.value("id"))) { gone = m.value("id").toString(); emit changed(); return; }
    t->retry();
}
void RecipesCapability::lost() { known = false; gone.clear(); emit changed(); }

// ---- the groceries -----------------------------------------------------------------------------------------
GroceriesCapability::GroceriesCapability(SurfaceTransport *transport, const Switch &s) : Capability("groceries", {"groceries-v1", "groceries-shops-v1", "groceries-cart-v1"}, s, transport) {
    ticking.setInterval(1000);
    connect(&ticking, &QTimer::timeout, this, [this] {
        if (asked.isEmpty()) { ticking.stop(); return; }
        if (t->uptime.elapsed() - askedAt > pictureMostMs) pictureDone(asked.first(), {});
    });
    connect(t, &SurfaceTransport::statusChanged, this, &Capability::changed);
}
GroceriesCapability::~GroceriesCapability() {
    for (const auto &url : std::as_const(files)) if (!url.toString().isEmpty()) QFile::remove(QUrl(url.toString()).toLocalFile());
}
bool GroceriesCapability::ready() const { return t->ready && known; }
QVariant GroceriesCapability::plan() const {
    if (!known && fetched.isEmpty()) return {};
    return hasPlan ? QVariant(planNow) : QVariant::fromValue(nullptr);
}
void GroceriesCapability::frame(const QString &type, const QJsonObject &m) {
    if (!enabled()) { t->retry(); return; }
    if (type == "groceries" && m.size() == 6 && oneOf(P::groceries_states, m.value("state")) && is(P::utc_second_pattern, m.value("fetched_at")) &&
        whole(m.value("waiting"), 0, P::groceries_waiting_most) && (m.value("plan").isNull() || m.value("plan").isObject())) {
        const auto p = m.value("plan").toObject();
        QVariantList items;
        if (m.value("plan").isObject() && (p.size() != 5 || !is(P::calendar_date_pattern, p.value("day")) || !oneOf(P::groceries_plan_states, p.value("state")) ||
            !shortText(p.value("headline"), P::groceries_headline_most) || !p.value("listed").isBool() || !rows(p.value("items"), P::groceries_items_most, "id", planRow, items))) { t->retry(); return; }
        hasPlan = m.value("plan").isObject();
        planTold = hasPlan ? p.toVariantMap() : QVariantMap();
        if (hasPlan) planTold["items"] = items;
        planNow = planTold;
        isAway = m.value("state") == QJsonValue("away"); fetched = m.value("fetched_at").toString(); waitingCount = m.value("waiting").toInt();
        known = true; t->lastReceive.restart(); emit changed(); return;
    }
    QVariantList next;
    if (type == "groceries_list" && m.size() == 3 && rows(m.value("lines"), P::groceries_lines_most, "id", listRow, next)) {
        lines = linesTold = next; t->lastReceive.restart(); emit changed(); return;
    }
    if (type == "groceries_shops" && m.size() == 6 && (m.value("suggest").isNull() || m.value("suggest").isObject())) {
        const auto s = m.value("suggest").toObject();
        QVariantList later, when, orders;
        if ((m.value("suggest").isObject() && (s.size() != 2 || !is(P::calendar_date_pattern, s.value("day")) || !text(s.value("why"), P::groceries_why_most))) ||
            !rows(m.value("later"), P::groceries_later_most, "day", laterRow, later) || !rows(m.value("when"), P::groceries_when_most, "id", whenRow, when) ||
            !rows(m.value("orders"), P::groceries_orders_most, "id", orderRow, orders)) { t->retry(); return; }
        shopsNow = shopsTold = {{"suggest", m.value("suggest").toVariant()}, {"later", later}, {"when", when}, {"orders", orders}};
        t->lastReceive.restart(); emit changed(); return;
    }
    if (type == "groceries_cart" && m.size() == 6 && oneOf(P::groceries_cart_states, m.value("state")) &&
        maybe(m.value("read_at"), [](const QJsonValue &v) { return is(P::utc_second_pattern, v); }) && rows(m.value("rows"), P::groceries_cart_rows_most, "id", cartRow, next)) {
        const auto listed = m.value("as_listed").toArray();
        if (!m.value("as_listed").isArray() || listed.size() > P::groceries_cart_listed_most ||
            !std::all_of(listed.begin(), listed.end(), [](const QJsonValue &v) { return is(groceryId, v); })) { t->retry(); return; }
        cartNow = cartTold = {{"state", m.value("state").toString()}, {"readAt", m.value("read_at").toVariant()}, {"rows", next}, {"asListed", listed.toVariantList()}};
        t->lastReceive.restart(); emit changed(); return;
    }
    if (type == "groceries_order" && m.size() == 4 && is(groceryId, m.value("id")) && rows(m.value("items"), P::groceries_bought_most, nullptr, boughtRow, next)) {
        t->lastReceive.restart();
        if (m.value("id").toString() != orderAsked) return;     // one closed meanwhile
        pastOrder = {{"id", orderAsked}, {"items", next}};
        emit orderChanged(); return;
    }
    if (type == "groceries_found" && m.size() == 5 && text(m.value("text"), P::groceries_find_most, P::groceries_find_least) && oneOf(P::groceries_find_states, m.value("state")) &&
        rows(m.value("products"), P::groceries_found_most, "product", foundRow, next)) {
        t->lastReceive.restart();
        if (m.value("text").toString() != finding) return;      // for words that have changed since
        answer = {{"text", finding}, {"state", m.value("state").toString()}, {"products", next}};
        emit foundChanged(); return;
    }
    if (type == "groceries_refused" && m.size() == 4 && is(P::uuid_pattern, m.value("id")) && oneOf(P::groceries_refusals, m.value("reason"))) {
        t->lastReceive.restart();
        planNow = planTold; lines = linesTold; shopsNow = shopsTold; cartNow = cartTold;
        emit changed(); emit refused(m.value("reason").toString()); return;
    }
    if (type == "groceries_picture" && m.size() == 6 && is(pictureId, m.value("picture")) && whole(m.value("part"), 0, P::groceries_picture_parts_most) &&
        whole(m.value("parts"), 0, P::groceries_picture_parts_most) && m.value("data").isString()) {
        const int part = m.value("part").toInt(), parts = m.value("parts").toInt();
        const auto encoded = m.value("data").toString().toLatin1();
        const auto decoded = QByteArray::fromBase64Encoding(encoded, QByteArray::AbortOnBase64DecodingErrors);
        const bool none = parts == 0;
        if (none ? (part != 0 || !encoded.isEmpty()) : (part >= parts || !decoded || decoded.decoded.isEmpty() || decoded.decoded.size() > P::groceries_part_bytes_most)) { t->retry(); return; }
        t->lastReceive.restart();
        const auto of = m.value("picture").toString();
        if (!asked.contains(of)) return;                        // a late part of one given up on
        askedAt = t->uptime.elapsed();
        if (none) { pictureDone(of, {}); return; }
        if (part == 0) { incoming.clear(); incomingPart = 0; incomingOf = of; }
        if (of != incomingOf || part != incomingPart) return;
        incoming += decoded.decoded; ++incomingPart;
        if (incomingPart == parts) { const auto all = incoming; incoming.clear(); incomingOf.clear(); pictureDone(of, all); }
        return;
    }
    t->retry();
}
bool GroceriesCapability::change(const QString &what, QJsonObject fields) {
    if (!ready()) return false;
    fields.insert("v", 1); fields.insert("type", "groceries_change"); fields.insert("id", QUuid::createUuid().toString(QUuid::WithoutBraces)); fields.insert("do", what);
    emit diagnostic({{"event", "groceries"}, {"stage", "change"}, {"kind", what}});
    emit changed();
    return t->send(fields);
}
namespace { double tenth(double q) { return std::round(q * 10) / 10; } }
bool GroceriesCapability::setItem(const QString &item, bool in, double amount) {
    amount = tenth(amount);
    if (!ready() || amount < 0.1 || amount > P::groceries_quantity_most) return false;
    auto items = planNow.value("items").toList();
    for (auto &entry : items) {
        auto row = entry.toMap();
        if (row.value("id").toString() != item) continue;
        row["in"] = in; row["quantity"] = amount; entry = row; planNow["items"] = items;
        return change("set", {{"item", item}, {"in", in}, {"quantity", amount}});
    }
    return false;
}
bool GroceriesCapability::swap(const QString &item, const QString &other) {
    return is(groceryId, item) && is(groceryId, other) && change("swap", {{"item", item}, {"product", other}});
}
bool GroceriesCapability::toList() {
    if (!ready() || !hasPlan) return false;
    planNow["listed"] = true;
    return change("to_list", {{"day", planNow.value("day").toString()}});
}
bool GroceriesCapability::setDay(const QString &day) {
    if (!ready() || !hasPlan || !QDate::fromString(day, Qt::ISODate).isValid() || !is(P::calendar_date_pattern, day)) return false;
    if (planNow.value("day").toString() != day) { planNow["day"] = day; planNow["state"] = "making"; }
    if (!shopsNow.isEmpty()) shopsNow["suggest"] = QVariant::fromValue(nullptr);
    emit diagnostic({{"event", "groceries"}, {"stage", "change"}, {"kind", "day"}});
    emit changed();
    return t->send({{"v", 1}, {"type", "groceries_day"}, {"id", QUuid::createUuid().toString(QUuid::WithoutBraces)}, {"day", day}});
}
bool GroceriesCapability::openOrder(const QString &id) {
    if (!is(groceryId, id)) return false;
    if (pastOrder.value("id").toString() != id) closeOrder();
    orderAsked = id;
    return ready() && t->send({{"v", 1}, {"type", "groceries_order_get"}, {"id", id}});
}
bool GroceriesCapability::setCart(const QVariantList &asked) {
    if (!ready() || cartNow.isEmpty() || asked.isEmpty() || asked.size() > P::groceries_cart_set_most) return false;
    QJsonArray changes;
    auto shown = cartNow.value("rows").toList();
    for (const auto &entry : asked) {
        const auto a = entry.toMap();
        const auto row = a.value("row").toString(), which = a.value("product").toString(), name = a.value("name").toString().simplified(), unit = a.value("unit").toString();
        const double amount = tenth(a.value("quantity").toDouble());
        if (!(row.isEmpty() || is(groceryId, row)) || !(which.isEmpty() || is(groceryId, which)) || !text(name, P::groceries_name_most) ||
            !oneOf(P::groceries_units, QJsonValue(unit)) || amount < 0 || amount > P::groceries_quantity_most) return false;
        const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
        changes.append(QJsonObject{{"id", id}, {"row", row.isEmpty() ? QJsonValue() : QJsonValue(row)}, {"product", which.isEmpty() ? QJsonValue() : QJsonValue(which)},
                                   {"name", name}, {"quantity", amount}, {"unit", unit}});
        // Shown at once: the row it is about, else the same thing added here, else a new one.
        int at = -1;
        for (int i = 0; i < shown.size() && at < 0; ++i) {
            const auto r = shown.at(i).toMap();
            if (row.isEmpty() ? (r.value("row").isNull() || r.value("row").toString().isEmpty()) && (which.isEmpty() ? r.value("name").toString() == name : r.value("product").toString() == which)
                              : r.value("row").toString() == row) at = i;
        }
        QVariantMap r = at >= 0 ? shown.at(at).toMap()
                                : QVariantMap{{"id", "w" + id.left(8)}, {"row", QVariant::fromValue(nullptr)}, {"product", which.isEmpty() ? QVariant::fromValue(nullptr) : QVariant(which)},
                                              {"name", name}, {"size", QVariant::fromValue(nullptr)}, {"held", 0}, {"unit", unit}, {"cents", QVariant::fromValue(nullptr)},
                                              {"regular", QVariant::fromValue(nullptr)}, {"sale_ends", QVariant::fromValue(nullptr)}, {"dated", false}, {"picture", QVariant::fromValue(nullptr)},
                                              {"keeps_days", QVariant::fromValue(nullptr)}, {"item", QVariant::fromValue(nullptr)}, {"line", QVariant::fromValue(nullptr)}};
        // A new one shows what the page knew of it (its price, picture, plan item), until the gateway's next frame.
        if (at < 0) for (const auto *key : {"size", "cents", "regular", "sale_ends", "dated", "picture", "keeps_days", "item", "line"}) {
            const auto v = a.value(QLatin1String(key));
            if (v.isValid() && !v.isNull() && !(v.typeId() == QMetaType::QString && v.toString().isEmpty())) r[QLatin1String(key)] = v;
        }
        r["quantity"] = amount; r["going"] = "going"; r["why"] = QVariant::fromValue(nullptr);
        if (at >= 0) shown[at] = r; else shown.append(r);
    }
    cartNow["rows"] = shown;
    emit diagnostic({{"event", "groceries"}, {"stage", "change"}, {"kind", "cart"}, {"count", int(changes.size())}});
    emit changed();
    return t->send({{"v", 1}, {"type", "groceries_cart_set"}, {"changes", changes}});
}
void GroceriesCapability::closeOrder() {
    orderAsked.clear();
    if (pastOrder.isEmpty()) return;
    pastOrder.clear(); emit orderChanged();
}
bool GroceriesCapability::want(const QString &which, const QString &name, double amount) {
    const auto words = name.simplified(); amount = tenth(amount);
    if (!text(words, P::groceries_name_most) || amount < 0.1 || amount > P::groceries_quantity_most || !(which.isEmpty() || is(groceryId, which))) return false;
    return change("want", {{"product", which.isEmpty() ? QJsonValue() : QJsonValue(which)}, {"name", words}, {"quantity", amount}});
}
bool GroceriesCapability::setLine(const QString &line, double amount) {
    amount = tenth(amount);
    if (!ready() || amount < 0 || amount > P::groceries_quantity_most) return false;
    for (int i = 0; i < lines.size(); ++i) {
        auto row = lines.at(i).toMap();
        if (row.value("id").toString() != line || row.value("waiting").toBool()) continue;
        if (amount > 0) { row["quantity"] = amount; lines[i] = row; } else lines.removeAt(i);
        return change("line", {{"line", line}, {"quantity", amount}});
    }
    return false;
}
bool GroceriesCapability::find(const QString &typed, bool store) {
    const auto words = typed.simplified();
    if (!ready() || !text(words, P::groceries_find_most, P::groceries_find_least)) return false;
    finding = words;
    return t->send({{"v", 1}, {"type", "groceries_find"}, {"text", words}, {"store", store}});
}
void GroceriesCapability::forget() {
    finding.clear();
    if (answer.isEmpty()) return;
    answer.clear(); emit foundChanged();
}

// Photos: four asked for at a time, in the order they were wanted.
bool GroceriesCapability::fetch(const QString &which) {
    if (!is(pictureId, which)) return false;
    if (files.contains(which) || asked.contains(which) || wanted.contains(which)) return true;
    if (!t->ready) return false;
    wanted.append(which);
    while (wanted.size() > filesMost) wanted.removeFirst();        // the longest wished for is the furthest scrolled past
    // After this turn: a page that asks for six asks in one go.
    QMetaObject::invokeMethod(this, &GroceriesCapability::nextPictures, Qt::QueuedConnection);
    return true;
}
void GroceriesCapability::nextPictures() {
    while (t->ready && asked.size() < askedMost && !wanted.isEmpty()) {
        const auto next = wanted.takeFirst();
        if (asked.isEmpty()) { askedAt = t->uptime.elapsed(); ticking.start(); }
        asked.append(next);
        if (!t->send({{"v", 1}, {"type", "groceries_picture_get"}, {"picture", next}})) return;
    }
}
void GroceriesCapability::pictureDone(const QString &which, const QByteArray &data) {
    asked.removeAll(which);
    QString url;
    const bool jpeg = data.startsWith("\xff\xd8\xff"), png = data.startsWith("\x89PNG\r\n\x1a\n");
    if (jpeg || png || (data.startsWith("RIFF") && data.mid(8, 4) == "WEBP")) {
        if (directory.isEmpty()) directory = QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
        if (directory.isEmpty()) directory = QDir::tempPath();
        QSaveFile file(directory + "/rupert-grocery-" + which + (jpeg ? ".jpg" : png ? ".png" : ".webp"));
        if (file.open(QIODevice::WriteOnly) && file.setPermissions(QFile::ReadOwner | QFile::WriteOwner) && file.write(data) == data.size() && file.commit())
            url = QUrl::fromLocalFile(file.fileName()).toString();
    }
    files.insert(which, url); fileOrder.removeAll(which); fileOrder.append(which);
    while (fileOrder.size() > filesMost) {
        const auto old = fileOrder.takeFirst();
        QFile::remove(QUrl(files.take(old).toString()).toLocalFile());
    }
    emit diagnostic({{"event", "groceries"}, {"stage", "picture"}, {"bytes", int(data.size())}, {"held", !url.isEmpty()}});
    emit picturesChanged(); nextPictures();
}
void GroceriesCapability::lost() {
    ticking.stop(); wanted.clear(); asked.clear(); incoming.clear(); incomingOf.clear();
    // One that had no answer may have one next time.
    for (const auto &which : files.keys()) if (files.value(which).toString().isEmpty()) { files.remove(which); fileOrder.removeAll(which); }
    // A change that went out may or may not have arrived: the next session's first frame says.
    planNow = planTold; lines = linesTold; shopsNow = shopsTold; cartNow = cartTold; known = false;
    if (answer.value("state") == "looking") { answer["state"] = "failed"; emit foundChanged(); }
    emit changed();
}
