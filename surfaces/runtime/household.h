#pragma once
#include "capabilities.h"
#include <QByteArray>
#include <QHash>
#include <QJsonObject>
#include <QTimer>

// The household's tablet: every room's lights with each TV's off (house-v1), and the groceries (groceries-v1).

// The whole house (protocol/house-v1.md).
//
//   rooms    undefined until the gateway has said so in this session, else a list: each room as roomLights gives
//            one ({ lights, scenes, room }, every row with `enabled` and `pending`), with id, label, tv ({ on } or
//            null) and `pending` (its own request is out)
//   request  null, or { room, target, kind, value, result }: the newest request of this session. `result` is sending,
//            received, confirmed, unknown or not-sent
//
// One request at a time, with the tablet's other light requests; nothing is sent twice or kept for later.
class HouseCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant rooms READ rooms NOTIFY changed)
    Q_PROPERTY(QVariant request READ request NOTIFY changed)
    Q_PROPERTY(bool enabled READ free NOTIFY changed)
public:
    HouseCapability(SurfaceTransport *, const Switch &);
    QVariant rooms() const;
    QVariant request() const { return asked.isEmpty() ? QVariant::fromValue(nullptr) : QVariant(asked); }
    bool free() const;
    // False: nothing was sent (no such room or light, another request out, the link down). The house (`room`
    // "house") takes only off: target "room" for every light, "tv" for every TV that is on.
    Q_INVOKABLE bool set(const QString &room, const QString &target, const QString &kind, const QVariant &value);
    bool busy() const { return !event.isEmpty(); }
    bool ack(const QString &id);
    void frame(const QString &type, const QJsonObject &);
    void lost();
private:
    friend class SurfaceBindingTests;
    bool known = false;
    QVariantList held;
    QString event; bool taken = false; qint64 since = 0;
    QVariantMap asked;
    QTimer ticking;
    // Every room in turn, each with up to fifteen seconds to be confirmed in.
    static constexpr qint64 receiptMostMs = 10000, resultMostMs = 100000;
};

// Saving a scene as the room is now, and UNDO (protocol/scene-save-v1.md). Advertised with any of the light contracts
// (room-lights, light-groups, house): a gateway that keeps no saved scenes sends nothing and the hold is not offered.
//
//   saves    undefined until the gateway has said so in this session, else { <room id>: { <scene id>: { fixed, undo,
//            lights: [{ id, level, tone }] } } }: the scenes a tablet may hold, each as it sets the room now. A room
//            tablet's own room is "room"; the household's are the house's ids
//   request  null, or { room, scene, kind, result }: the newest request of this session. `result` is sending, received,
//            saved, undone, refused, failed or unknown
//
// One request at a time, with the tablet's other light requests; never sent twice or kept for later.
class SceneSaveCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant saves READ saves NOTIFY changed)
    Q_PROPERTY(QVariant request READ request NOTIFY changed)
    Q_PROPERTY(bool enabled READ free NOTIFY changed)
public:
    SceneSaveCapability(SurfaceTransport *, const Switch &);
    QVariant saves() const { return known ? QVariant(held) : QVariant(); }
    QVariant request() const { return asked.isEmpty() ? QVariant::fromValue(nullptr) : QVariant(asked); }
    bool free() const;
    // kind "save" or "undo". False: nothing was sent (no such room or scene, a fixed scene to save, another light
    // request out, the link down).
    Q_INVOKABLE bool save(const QString &room, const QString &scene, const QString &kind);
    bool busy() const { return !event.isEmpty(); }
    bool ack(const QString &id);
    void frame(const QString &type, const QJsonObject &);
    void lost();
private:
    friend class SurfaceBindingTests;
    bool known = false;
    QVariantMap held;
    QString event; bool taken = false; qint64 since = 0;
    QVariantMap asked;
    QTimer ticking;
    static constexpr qint64 receiptMostMs = 10000, resultMostMs = 30000;
};

// The recipes a person sent to the kitchen (protocol/recipes-v1.md, recipes/README.md).
//
//   recipes   undefined until the gateway says; else [{ id, rev, name, serves, time, ingredients, steps, shown }], counts, newest first
//   sent      { id, n, ago }: the last one sent, `n` higher with each, `ago` in seconds when it was said; or {}
//   full      { <id>: { id, rev, name, serves, time, ingredients: [text], steps: [text] } }: those fetched
//   missing   the id last answered that it cannot be read now, or ""
//   enabled   the gateway is here and has recipes
//
// What was last known stays readable with the link down, the recipes fetched included.
class RecipesCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant recipes READ recipes NOTIFY changed)
    Q_PROPERTY(QVariantMap sent READ sent NOTIFY changed)
    Q_PROPERTY(QVariantMap full READ full NOTIFY changed)
    Q_PROPERTY(QString missing READ missing NOTIFY changed)
    Q_PROPERTY(QString page READ page NOTIFY changed)
    Q_PROPERTY(bool enabled READ ready NOTIFY changed)
public:
    RecipesCapability(SurfaceTransport *, const Switch &);
    QVariant recipes() const { return heard ? QVariant(rows) : QVariant(); }
    QVariantMap sent() const { return last; }
    QVariantMap full() const { return held; }
    QString missing() const { return gone; }
    QString page() const;                       // where a recipe is sent from: the gateway's own name, or ""
    bool ready() const;
    Q_INVOKABLE bool fetch(const QString &id);
    Q_INVOKABLE bool remove(const QString &id);
    void frame(const QString &type, const QJsonObject &);
    void lost();
private:
    bool has(const QString &id) const;
    bool known = false, heard = false;          // said in this session; ever
    QVariantList rows;
    QVariantMap last, held;
    QStringList order;                          // of `held`, the oldest first
    QString gone;
    static constexpr int heldMost = 12;
};

// The groceries (protocol/groceries-v1.md: groceries-v1, groceries-shops-v1 for shops, order and setDay/openOrder/closeOrder,
// and groceries-cart-v1 for cart and setCart).
//
//   plan      undefined until anything is known; null without a plan; else { day, state, headline, listed, items }
//   list      the lines that are needed
//   shops     what goes with the plan: { suggest: null | { day, why }, later, when, orders }, or {} until it is known
//   order     { id, items }: the answer to the newest openOrder(), or {}
//   cart      the Instacart cart as it will be: { state, readAt, rows, asListed }, or {} until the gateway sends it
//   away, fetchedAt, waiting   how the Pi stands with RupertHome
//   found     { text, state, products }: the answer to the newest find()
//   pictures  { <handle>: url | "" }: asked for and here, or "" when there is none
//   enabled   the gateway is here: a change can be made
//
// What was last known stays readable with the link down. A change is shown at once; the gateway's next frame
// is the truth, and a change it refuses is put back as it was. Photos are files in the session's own runtime
// directory (memory, not the disk), the newest `filesMost` of them, gone when the surface ends.
class GroceriesCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant plan READ plan NOTIFY changed)
    Q_PROPERTY(QVariantList list READ list NOTIFY changed)
    Q_PROPERTY(QVariantMap shops READ shops NOTIFY changed)
    Q_PROPERTY(QVariantMap order READ order NOTIFY orderChanged)
    Q_PROPERTY(QVariantMap cart READ cart NOTIFY changed)
    Q_PROPERTY(bool away READ away NOTIFY changed)
    Q_PROPERTY(QString fetchedAt READ fetchedAt NOTIFY changed)
    Q_PROPERTY(int waiting READ waiting NOTIFY changed)
    Q_PROPERTY(bool enabled READ ready NOTIFY changed)
    Q_PROPERTY(QVariantMap found READ found NOTIFY foundChanged)
    Q_PROPERTY(QVariantMap pictures READ pictures NOTIFY picturesChanged)
public:
    GroceriesCapability(SurfaceTransport *, const Switch &);
    ~GroceriesCapability() override;
    QVariant plan() const;
    QVariantList list() const { return lines; }
    QVariantMap shops() const { return shopsNow; }
    QVariantMap order() const { return pastOrder; }
    QVariantMap cart() const { return cartNow; }
    bool away() const { return isAway; }
    QString fetchedAt() const { return fetched; }
    int waiting() const { return waitingCount; }
    bool ready() const;
    QVariantMap found() const { return answer; }
    QVariantMap pictures() const { return files; }
    Q_INVOKABLE bool setItem(const QString &item, bool in, double quantity);
    Q_INVOKABLE bool swap(const QString &item, const QString &product);
    Q_INVOKABLE bool toList();
    // `product` "" for a name only.
    Q_INVOKABLE bool want(const QString &product, const QString &name, double quantity);
    Q_INVOKABLE bool setLine(const QString &line, double quantity);
    Q_INVOKABLE bool find(const QString &text, bool store);
    Q_INVOKABLE void forget();                                 // the answer to the last find()
    Q_INVOKABLE bool setDay(const QString &day);               // yyyy-mm-dd; the plan's own day keeps it
    Q_INVOKABLE bool openOrder(const QString &id);
    Q_INVOKABLE void closeOrder();
    // Make the cart hold this many of each: [{ row ("" for a thing not in it), product ("" for a name only), name, quantity
    // (0 takes it off), unit }], at most groceries_cart_set_most, in one frame. Shown at once as going.
    Q_INVOKABLE bool setCart(const QVariantList &changes);
    Q_INVOKABLE bool fetch(const QString &picture);
    void setDirectory(const QString &path) { directory = path; }
    void frame(const QString &type, const QJsonObject &);
    void lost();
signals:
    void foundChanged();
    void picturesChanged();
    void orderChanged();
    void refused(const QString &reason);
    void diagnostic(const QJsonObject &event);
private:
    bool change(const QString &what, QJsonObject fields);
    void nextPictures();
    void pictureDone(const QString &picture, const QByteArray &);
    bool known = false, isAway = false, hasPlan = false;
    QVariantMap planNow, planTold, shopsNow, shopsTold, cartNow, cartTold, pastOrder; QString orderAsked;
    QVariantList lines, linesTold;
    QString fetched; int waitingCount = 0;
    QVariantMap answer; QString finding;
    QVariantMap files; QStringList fileOrder;                  // oldest first
    QStringList wanted, asked;
    QByteArray incoming; QString incomingOf; int incomingPart = 0; qint64 askedAt = 0;
    QTimer ticking;
    QString directory;
    static constexpr int filesMost = 120, askedMost = 4;
    static constexpr qint64 pictureMostMs = 30000;
};
