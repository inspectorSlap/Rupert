import QtQuick
// The house's groceries, from the `groceries` capability (protocol/groceries-v1.md; runtime/household.h): Rupert's plan for
// the next shop and the list, the shops after it and the past orders, in the words a screen shows. Once the gateway sends the
// Instacart cart (groceries-cart-v1, 2026-12-20) the list is the cart, and Rupert's plan is his ideas below it
//. What was last known stays readable with the link down; a change
// can be made while the gateway is here, also when RupertHome itself is not (the Pi keeps it and sends it on).
QtObject {
    id: shop
    property var clock                  // ClockPresenter
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("groceries") : null
    readonly property var plan: source && source.plan ? source.plan : null
    readonly property var list: source && source.list ? source.list : []
    readonly property bool present: source !== null && source !== undefined && source.fetchedAt !== undefined && source.fetchedAt !== ""
    readonly property bool usable: present && source.enabled === true
    readonly property bool away: present && source.away === true
    readonly property int waiting: present ? source.waiting : 0
    readonly property var items: plan !== null ? plan.items : []
    readonly property bool making: plan !== null && plan.state === "making"
    readonly property string headline: plan !== null && plan.headline ? plan.headline : ""

    // ---- one list ------------------------------------------------------------------------------------------------
    // The plan's things and the lines people added are one list for the next shop: a thing is on it, with an amount, or not.
    // What is in both is one thing. Each: what the source says of it, and key, on, quantity, spot, item and line (or null).
    readonly property var titles: ({ mine: ["You added", ""], check: ["Check at home first", "− if you still have it"], fresh: ["Fresh, for the week", ""], usual: ["The usual", ""],
                                     ahead: ["Stock up, it keeps", ""], adds: ["Rupert added", ""], suggest: ["Rupert suggests", "not on the list"], off: ["Taken off", "+ puts it back"], wait: ["Waiting for a sale", ""],
                                     added: ["Added here", ""], cart: ["On Instacart", ""], listed: ["On this tablet’s list", ""], idea: ["Something new", ""] })
    readonly property var order: ["mine", "check", "fresh", "usual", "ahead", "adds", "suggest", "wait", "off"]
    // With the cart: what is in it, then Rupert's ideas, the ones on this tablet's list first (with the key that sends them all).
    readonly property var cartOrder: ["added", "cart", "listed", "check", "fresh", "usual", "ahead", "adds", "idea", "wait"]
    property var things: []
    property var byKey: ({})
    // What the page is made of, top to bottom: { kind: head | thing, ... }. It changes only when the rows do, and while the
    // page is open a thing keeps its place whatever becomes of it, so nothing moves under a finger and + puts it back.
    property var rows: []
    property bool held: false
    property var places: ({})
    property var kept: ({})             // things added by hand and taken off while the page is open
    function hold(on) { if (held === on) return; held = on; places = {}; kept = {}; take() }
    onItemsChanged: take()
    onListChanged: take()
    onWhensChanged: take()
    onDayChanged: { places = {}; kept = {}; take() }
    onCartRowsChanged: take()
    onCartedChanged: { places = {}; kept = {}; take() }
    onCartStateChanged: take()
    Component.onCompleted: take()
    function plain(name) { return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() }
    function settles(t) {
        if (t.item === null) return "mine"
        if (t.on) return t.section === "maybe" ? "usual" : t.section
        if (t.wait) return "wait"
        return t["new"] || t.section === "maybe" || t.section === "adds" ? "suggest" : "off"
    }
    function take() {
        var map = {}, all = [], used = {}, i, k, next = [], spots = {}
        function put(source_, more) { var t = {}; for (var n in source_) t[n] = source_[n]; for (n in more) t[n] = more[n]; if (map[t.key] !== undefined) t.key += " " + t.line.id; var w = (t.item && whens[t.item.id]) || (t.line && whens[t.line.id]) || null; t.by = w !== null && w.by ? w.by : null; t.wait = w !== null && w.wait; t.whenWhy = w !== null && w.why ? w.why : ""; map[t.key] = t; all.push(t) }
        if (carted) { takeCart(map, all, put); return }
        items.forEach(function(x) {
            var line = list.filter(function(l) { return !used[l.id] && (x.product && l.product ? l.product === x.product : plain(l.name) === plain(x.name)) })[0] || null
            if (line !== null) used[line.id] = true
            put(x, { key: x.id, item: x, line: line, on: x["in"] || line !== null, quantity: x["in"] || line === null ? x.quantity : line.quantity, coming: line !== null && line.waiting && !x["in"] })
        })
        list.forEach(function(l) { if (!used[l.id]) put(l, { key: "l:" + (l.product || plain(l.name)), item: null, line: l, on: true, coming: l.waiting, section: "mine" }) })
        for (k in kept) if (map[k] === undefined) put(kept[k], { line: null, on: false, coming: false })
        for (i = 0; i < all.length; ++i) {
            var t = all[i]
            t.spot = held && places[t.key] !== undefined ? places[t.key] : settles(t)
            spots[t.key] = t.spot
            if (held && t.item === null && t.on) kept[t.key] = t
        }
        if (held) places = spots
        byKey = map; things = all
        order.forEach(function(spot) {
            var mine = all.filter(function(x) { return x.spot === spot })
            if (mine.length > 0) next.push({ kind: "head", spot: spot })
            mine.forEach(function(x) { next.push({ kind: "thing", key: x.key }) })
        })
        if (JSON.stringify(next) !== JSON.stringify(rows)) rows = next
    }
    readonly property var taken: things.filter(function(x) { return x.on && (!carted || x.kind === "cart") })
    readonly property int count: taken.length
    // Whole things to look for before the shop: that is what waits for a person.
    readonly property int toCheck: carted ? 0 : taken.filter(function(x) { return x.section === "check" }).length
    readonly property string about: {
        var sum = 0, any = false
        taken.forEach(function(x) { if (x.cents !== null && x.cents !== undefined) { sum += x.cents * x.quantity; any = true } })
        return any ? "about $" + Math.round(sum / 100) : ""
    }
    // The sum leaves out what has no price, and says so.
    readonly property int unpriced: taken.filter(function(x) { return x.cents === null || x.cents === undefined }).length
    // The cart has not been read yet: never "nothing on it", and never "the order went in".
    readonly property bool unread: carted && (cart.state === "never" || !cart.readAt)
    readonly property string sum: count === 0 ? (unread ? "Not read yet" : carted && listed.length > 0 ? many(listed.length) + " to add to the cart" : "Nothing on it yet") : many(count) + (about !== "" ? ", " + about : "")
    readonly property string unpricedWords: unpriced === 0 || about === "" ? "" : unpriced === 1 ? "1 without a price is left out of the sum" : unpriced + " without a price are left out of the sum"
    readonly property string day: plan !== null ? dayWords(new Date(plan.day + "T12:00:00")) : ""
    readonly property string longDay: plan !== null ? week[new Date(plan.day + "T12:00:00").getDay()] + day.slice(3) : ""
    readonly property string line: !present ? "Not here yet" : sum + (toCheck > 0 ? " · " + toCheck + " to check at home" : "")
    // Why something here may be old, or not gone out yet.
    readonly property string note: !present ? "" : waiting > 0 ? (waiting === 1 ? "1 change waits to go out" : waiting + " changes wait to go out")
                                   : away ? "Rupert is away · as of " + ago(source.fetchedAt) : ""

    readonly property var week: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    readonly property var months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    function dayWords(d) { return week[d.getDay()].slice(0, 3) + ", " + months[d.getMonth()] + " " + d.getDate() }
    function ago(iso) {
        var d = new Date(iso), now = clock ? clock.now : new Date()
        var days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000)
        return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? week[d.getDay()] : months[d.getMonth()] + " " + d.getDate()
    }
    function at(day) { return new Date(day + "T12:00:00") }
    function longWords(day) { var d = at(day); return week[d.getDay()] + ", " + months[d.getMonth()] + " " + d.getDate() }
    // A day as it is said: Thursday within the week, else Thu, Dec 31.
    function near(day) { var d = at(day), days = Math.round((d - today) / 86400000); return days === 0 ? "today" : days > 0 && days < 7 ? week[d.getDay()] : dayWords(d) }
    readonly property date today: { var n = clock ? clock.now : new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate(), 12) }
    function many(n) { return n === 1 ? "1 item" : n + " items" }
    function money(cents, unit) { return cents === null || cents === undefined ? "" : "$" + (cents / 100).toFixed(2) + (unit === "lb" ? "/lb" : "") }
    // What it costs, as a row says it: an asterisk on a price that is the last one known and not today's, and the
    // store's own price beside a sale, struck through.
    function price(x) { var m = money(x.cents, x.unit); return m !== "" && x.dated ? m + "*" : m }
    function onSale(x) { return x.cents !== null && x.regular !== null && x.regular !== undefined && x.cents < x.regular }
    function before(x) { return onSale(x) ? money(x.regular, x.unit) : "" }
    function saleWords(x) { return !onSale(x) ? "" : x.sale_ends ? "On sale to " + months[+x.sale_ends.slice(5, 7) - 1] + " " + +x.sale_ends.slice(8) : "On sale" }
    readonly property bool asterisk: things.some(function(x) { return x.dated && x.cents !== null })
    function amount(x) { return x.unit === "lb" ? x.quantity + " lb" : String(x.quantity) }
    function lasts(x) { return x.keeps_days ? "Good for " + (x.keeps_days === 1 ? "1 day" : x.keeps_days + " days") : "" }
    // The last line of a row, with its colour: [words, muted | amber | teal | accent].
    function remark(x) {
        if (x.kind === "cart") return cartRemark(x)
        if (x.kind === "idea") return ideaRemark(x)
        if (x.coming) return ["Adding", "muted"]
        if (!x.on && x.wait) return [x.whenWhy || "Better on sale", "muted"]
        if (!x.on && x.spot !== "suggest") return ["Taken off", "muted"]
        if (x.on && x.by !== null) return ["Needed by " + near(x.by), "amber"]
        if (x["new"]) return ["New to you", "accent"]
        if (x.on && x.section === "check") return ["Still have some at home?", "amber"]
        if (x.keeps_days) return [lasts(x), "amber"]
        if (onSale(x)) return [saleWords(x), "teal"]
        if (x.weeks) return ["Enough for " + x.weeks + " weeks", "muted"]
        if (x.item === null) return [added(x.line), "muted"]
        return [x.why || "", "muted"]
    }
    function added(line) { return line.waiting ? "Added now" : "Added " + ago(line.added_at) }

    // ---- the other shops (groceries-shops-v1): nothing of it until RupertHome sends it --------------------------------
    readonly property var shops: source && source.shops && source.shops.later !== undefined ? source.shops : null
    readonly property bool tabbed: present && shops !== null
    readonly property var whens: { var m = {}; if (shops !== null) shops.when.forEach(function(w) { m[w.id] = w }); return m }
    readonly property var suggest: shops !== null && plan !== null && shops.suggest ? shops.suggest : null
    readonly property string suggested: suggest !== null ? near(suggest.day) : ""
    readonly property string suggestWhy: suggest !== null ? suggest.why : ""
    readonly property string shortDay: plan !== null ? near(plan.day) : ""
    // Today and the two weeks after it: what a shop can be moved to.
    readonly property int ahead: 14
    readonly property string todayIs: Qt.formatDate(today, "yyyy-MM-dd")
    readonly property var days: {
        var out = [], from = at(todayIs)
        for (var i = 0; i <= ahead; ++i) { var d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, 12); out.push({ day: Qt.formatDate(d, "yyyy-MM-dd"), name: week[d.getDay()].slice(0, 3), number: String(d.getDate()), words: dayWords(d) }) }
        return out
    }
    function move(day) { return usable && source.setDay(day) }
    // Which of what is bought before is usually due then. A name up to its first comma is enough to know it by.
    readonly property var later: shops === null ? [] : shops.later.map(function(s) {
        var d = at(s.day), names = s.due.map(function(p) { return p.name.split(",")[0] })
        return { day: s.day, number: String(d.getDate()), month: months[d.getMonth()], words: longWords(s.day), due: names.length > 0 ? "Usually due: " + names.join(", ") : "" }
    })
    readonly property var waits: things.filter(function(x) { return x.wait && !x.on })
    readonly property var orders: shops !== null ? shops.orders : []
    property string orderId: ""
    readonly property var opened: orderId === "" ? null : orders.filter(function(o) { return o.id === orderId })[0] || null
    readonly property bool orderHere: orderId !== "" && source !== null && source.order !== undefined && source.order.id === orderId
    readonly property var bought: orderHere ? source.order.items : []
    function openOrder(id) { orderId = id; source.openOrder(id) }
    function closeOrder() { orderId = ""; source.closeOrder() }
    onUsableChanged: if (usable && orderId !== "" && !orderHere) source.openOrder(orderId)      // the link was down
    function paid(x) { return (x.unit === "lb" ? x.quantity + " lb · " : (x.quantity !== 1 ? x.quantity + (x.size ? " × " : " · ") : "") + (x.size ? x.size + " · " : "")) + (x.paid === null ? "price not known" : "paid " + money(x.paid)) }
    // What an order came to: of the things that have a price, and nothing when none has.
    function cost(o) { return o.unpriced === o.count ? "" : fromCart(o) ? "about $" + Math.round(o.cents / 100) : money(o.cents) }
    function counted(o) { return many(o.count) + (o.unpriced > 0 && o.unpriced < o.count ? ", " + o.unpriced + " without a price" : "") }
    function orderLine(o) { return counted(o) + " · " + (fromCart(o) ? "as it was on the list" : o.store) }

    // Photos, asked for when something shows one. "" while it is not here, and for good when there is none.
    readonly property var pictures: source && source.pictures ? source.pictures : ({})
    function photo(handle) { return handle && pictures[handle] ? pictures[handle] : "" }
    function want(handle) { if (handle && source && pictures[handle] === undefined) source.fetch(handle) }

    // ---- changes ---------------------------------------------------------------------------------------------
    // One rule everywhere: a number is how many are bought; + puts a thing on or adds one, − takes one away and then the thing.
    property string said: ""            // a moment's answer at the foot of the page
    property Timer hush: Timer { interval: 5000; onTriggered: shop.said = "" }
    function say(words) { said = words; hush.restart() }
    function step(x) { return x.unit === "lb" ? 0.5 : 1 }
    function up(x) { return (Math.floor(x.quantity / step(x) + 0.001) + 1) * step(x) }
    function down(x) { return (Math.ceil(x.quantity / step(x) - 0.001) - 1) * step(x) }
    function more(key) { var x = byKey[key]; if (x !== undefined && x.kind) return cartMore(x); return x !== undefined && set(key, x.on ? up(x) : x.quantity) }
    function less(key) { var x = byKey[key]; if (x !== undefined && x.kind) return cartLess(x); return x !== undefined && x.on && set(key, down(x)) }
    function set(key, quantity) {
        var x = byKey[key]
        if (x === undefined || !usable || x.coming || quantity > 99) return false
        var item = x.item, line = x.line
        if (item !== null) {
            if (quantity > 0) { if (!source.setItem(item.id, true, quantity)) return false; return line === null || line.quantity === quantity || source.setLine(line.id, quantity) }
            if (item["in"] && !source.setItem(item.id, false, item.quantity)) return false
            return line === null || source.setLine(line.id, 0)
        }
        return line !== null ? source.setLine(line.id, Math.max(0, quantity)) : quantity > 0 && source.want(x.product || "", x.name, quantity)
    }
    function swap(id, product) { return usable && source.swap(id, product) }
    property Connections refusals: Connections {
        target: shop.source
        ignoreUnknownSignals: true
        function onRefused(reason) { shop.say(reason === "limit" ? (shop.searched ? "No more store searches today" : "That is more than the list holds") : reason === "busy" ? "Not now. Try again in a moment" : "That changed while you were looking") }
    }

    // ---- finding something to add --------------------------------------------------------------------------------
    property string typed: ""
    readonly property var answer: source && source.found && source.found.text !== undefined && source.found.text === typed.replace(/\s+/g, " ").trim() ? source.found : null
    readonly property var found: answer !== null ? answer.products : []
    readonly property string finding: answer !== null ? answer.state : ""
    property Timer pause: Timer { interval: 250; onTriggered: if (shop.usable) shop.source.find(shop.typed, false) }
    onTypedChanged: if (typed.trim().length >= 2) pause.restart(); else { pause.stop(); if (source && source.forget) source.forget() }
    property bool searched: false           // the last thing asked for was a store search: a "limit" is the day's
    function lookAtStore() { if (!usable || finding === "looking" || !source.find(typed, true)) return false; searched = true; return true }
    // The thing this is, when the house has it here already: by its product, or by its name.
    function known(product, name) { return things.filter(function(x) { return product && x.product ? x.product === product : plain(x.name) === plain(name) })[0] || null }
    function add(product, name) {
        searched = false
        var x = known(product, name)
        if (!usable) return false
        if (x !== null && x.on) { say(x.name + " is on it already"); return true }
        if (carted) return x !== null ? cartMore(x) : cartSet([{ row: "", product: product || "", name: name, quantity: 1, unit: "each" }])
        return x !== null ? set(x.key, x.quantity) : source.want(product || "", name, 1)
    }

    // ---- the Instacart cart (groceries-cart-v1, 2026-12-20) -------------------------------------------------------
    // The list is the cart, as RupertHome last read it, with what a person asked of it here shown at once ("going") until it
    // is done. Nothing of this until the gateway sends the cart: then the page is the one of before, and says so.
    readonly property var cart: source && source.cart && source.cart.state !== undefined ? source.cart : null
    readonly property bool carted: present && cart !== null
    readonly property var cartRows: cart !== null ? cart.rows : []
    readonly property string cartState: cart !== null ? cart.state : ""
    readonly property var asListed: cart !== null && cart.asListed ? cart.asListed : []
    function clockOf(iso) { var d = new Date(iso), h = d.getHours(); return (h % 12 === 0 ? 12 : h % 12) + ":" + ("0" + d.getMinutes()).slice(-2) + (h < 12 ? " am" : " pm") }
    // How fresh the list is: it is read from Instacart at most hourly.
    readonly property string readWords: cart === null ? "" : cart.state === "never" ? "not read yet" : !cart.readAt ? "could not be read yet"
                                        : (cart.state === "failed" ? "not read since " : "read ") + (ago(cart.readAt) === "today" ? (cart.state === "failed" ? "" : "at ") + clockOf(cart.readAt) : ago(cart.readAt) + ", " + clockOf(cart.readAt))
    readonly property var ideas: things.filter(function(x) { return x.kind === "idea" })
    readonly property var listed: ideas.filter(function(x) { return x.listed && !x.coming })
    readonly property int onSaleCount: ideas.filter(function(x) { return onSale(x) }).length
    readonly property string ideaWords: ideas.length === 0 ? "" : (ideas.length === 1 ? "1 idea" : ideas.length + " ideas") + (onSaleCount > 0 ? ", " + onSaleCount + " on sale" : "")
    readonly property string newest: { var o = orders.length > 0 ? orders[0] : null; return o !== null && asListed.indexOf(o.id) >= 0 ? gone(o.day) : "" }
    // A day gone by as it is said: yesterday, Saturday within the week, else Sat, Dec 5.
    function gone(day) { var d = at(day), days = Math.round((today - d) / 86400000); return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? week[d.getDay()] : dayWords(d) }
    // The heads of Rupert's ideas say nothing of taking a thing off: nothing of them is on the list.
    function title(spot) { return carted && spot === "check" ? ["Check at home first", ""] : titles[spot] }
    function takeCart(map, all, put) {
        var inCart = {}, linesIn = {}, used = {}, next = [], spots = {}, i
        cartRows.forEach(function(r) {
            // A failed change leaves the cart as it was: that is the number shown, with what was asked beside it.
            var shown = r.going === "failed" ? r.held : r.quantity
            put(r, { key: "c:" + r.id, kind: "cart", planItem: r.item || "", lineId: r.line || "", item: null, line: null, on: shown > 0, quantity: shown > 0 ? shown : (r.held > 0 ? r.held : r.quantity),
                     asked: r.quantity, coming: false, section: r.held > 0 ? "cart" : "added" })
            if (r.item) inCart[r.item] = true
            if (r.line) linesIn[r.line] = true
        })
        items.forEach(function(x) {
            if (inCart[x.id]) return
            var line = list.filter(function(l) { return !used[l.id] && !linesIn[l.id] && (x.product && l.product ? l.product === x.product : plain(l.name) === plain(x.name)) })[0] || null
            if (line !== null) used[line.id] = true
            put(x, { key: x.id, kind: "idea", item: x, line: line, on: false, listed: x["in"] || line !== null, quantity: x["in"] || line === null ? x.quantity : line.quantity, coming: line !== null && line.waiting && !x["in"] })
        })
        list.forEach(function(l) { if (!used[l.id] && !linesIn[l.id]) put(l, { key: "l:" + (l.product || plain(l.name)), kind: "idea", item: null, line: l, on: false, listed: true, coming: l.waiting, section: "mine" }) })
        for (i = 0; i < all.length; ++i) {
            var t = all[i]
            t.spot = held && places[t.key] !== undefined ? places[t.key] : t.kind === "cart" ? t.section : t.listed ? "listed" : t.wait ? "wait" : t["new"] || t.section === "maybe" ? "idea" : t.section
            spots[t.key] = t.spot
        }
        if (held) places = spots
        byKey = map; things = all
        if (unread) next.push({ kind: "notice" })
        cartOrder.forEach(function(spot) {
            var mine = all.filter(function(x) { return x.spot === spot })
            if (spot === "listed" && all.some(function(x) { return x.kind === "idea" })) next.push({ kind: "mast" })
            if (mine.length > 0 || spot === "cart" && !unread) next.push({ kind: "head", spot: spot })
            if (spot === "cart" && mine.length === 0 && !unread) next.push({ kind: "emptied" })
            mine.forEach(function(x) { next.push({ kind: "thing", key: x.key }) })
            if (spot === "listed" && mine.length > 0) next.push({ kind: "send" })
        })
        if (JSON.stringify(next) !== JSON.stringify(rows)) rows = next
    }
    function cartSet(asked) {
        if (!usable || !carted || asked.length === 0) return false
        for (var i = 0; i < asked.length; i += 80) if (!source.setCart(asked.slice(i, i + 80))) return false
        return true
    }
    // What a change says, and what the tablet shows of it until the gateway's next frame.
    function ask(x, quantity) {
        return { row: x.kind === "cart" && x.row ? x.row : "", product: x.product || "", name: x.name, quantity: quantity, unit: x.unit,
                 item: x.kind === "cart" ? x.planItem : x.item ? x.item.id : "", line: x.kind === "cart" ? x.lineId : x.line ? x.line.id : "",
                 size: x.size || null, cents: x.cents === undefined ? null : x.cents, regular: x.regular === undefined ? null : x.regular, sale_ends: x.sale_ends || null,
                 dated: x.dated === true, picture: x.picture || null, keeps_days: x.keeps_days || null }
    }
    function cartMore(x) {
        if (x.kind === "idea") return cartSet([ask(x, x.quantity)])
        if (!x.on) return cartSet([ask(x, x.held > 0 ? x.held : x.asked > 0 ? x.asked : step(x))])
        if (x.quantity >= 99) return false
        return cartSet([ask(x, up(x))])
    }
    // − at one takes a thing off the cart once the row has said so: a second − within four seconds.
    property string armed: ""
    property Timer disarm: Timer { interval: 4000; onTriggered: shop.armed = "" }
    function cartLess(x) {
        if (x.kind !== "cart" || !x.on) return false
        var q = down(x)
        if (q > 0 || x.held === 0) { armed = ""; return cartSet([ask(x, Math.max(0, q))]) }
        if (armed !== x.key) { armed = x.key; disarm.restart(); return true }
        armed = ""; disarm.stop()
        return cartSet([ask(x, 0)])
    }
    function retry(key) { var x = byKey[key]; return x !== undefined && x.kind === "cart" && cartSet([ask(x, x.asked)]) }
    function takeBack(key) { var x = byKey[key]; return x !== undefined && x.kind === "cart" && cartSet([ask(x, x.held)]) }
    // Everything on this tablet's list goes to the cart in one go.
    function sendListed() {
        var all = listed.slice()
        if (all.length === 0 || !cartSet(all.map(function(x) { return ask(x, x.quantity) }))) return false
        say(all.length === 1 ? "1 thing is going to Instacart" : all.length + " things are going to Instacart")
        return true
    }
    function cartRemark(x) {
        if (x.going === "failed") return ["Didn’t reach Instacart" + (x.why ? ". " + x.why : ""), "red"]
        if (x.going === "going") return [x.asked === 0 ? (x.held > 0 ? "Coming off Instacart" : "Taking it back") : x.held === 0 || x.asked > x.held ? "Going to Instacart" : "Going to Instacart · was " + amountOf(x.held, x.unit), "muted"]
        if (armed === x.key) return ["− again takes it off Instacart", "amber"]
        if (x.keeps_days) return [lasts(x), "amber"]
        if (onSale(x)) return [saleWords(x), "teal"]
        if (x.cents === null || x.cents === undefined) return ["Price not known", "muted"]
        return ["", "muted"]
    }
    function ideaRemark(x) {
        if (x.coming) return ["Adding", "muted"]
        if (x.wait) return [x.whenWhy || "Better on sale", "muted"]
        if (x.by !== null) return ["Needed by " + near(x.by), "amber"]
        if (x["new"]) return ["New to you", "accent"]
        if (x.item === null) return [added(x.line), "muted"]
        if (x.listed && x.section === "check") return ["Still have some at home?", "amber"]
        if (x.keeps_days) return [lasts(x), "amber"]
        if (onSale(x)) return [saleWords(x), "teal"]
        if (x.weeks) return ["Enough for " + x.weeks + " weeks", "muted"]
        return [x.why || "", "muted"]
    }
    function amountOf(q, unit) { return unit === "lb" ? q + " lb" : String(q) }
    // Each row's words to act on, when one is going or did not go.
    function choices(x) { return x === null || x.kind !== "cart" ? [] : x.going === "failed" ? ["Try again", "Take back"] : x.going === "going" ? ["Take back"] : [] }
    function chose(key, word) { return word === "Try again" ? retry(key) : takeBack(key) }
    // A past order that is the cart as it was when it emptied.
    function fromCart(o) { return asListed.indexOf(o.id) >= 0 }
}
