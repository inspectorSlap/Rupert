import QtQuick
import "."
// One thing of the next shop, up close: a photo big enough to be sure, how many, its price against the best you've paid,
// and what could take its place. Its − and + are the list's own: they act at once.
Item {
    id: sheet
    property var shop
    property string item: ""                // its key
    readonly property var x_: item !== "" ? shop.byKey[item] || null : null
    readonly property var plan: x_ !== null ? x_.item : null
    signal done()
    // Here, not on the key: the plan changes at once and takes the key with it.
    function take(product) { if (shop.swap(item, product)) done() }
    onX_Changed: if (item !== "" && x_ === null) done()
    readonly property string was: x_ === null ? "" : shop.before(x_)
    readonly property string why: plan === null ? "" : [shop.lasts(plan), plan.weeks ? "Enough for " + plan.weeks + " weeks" : ""].filter(function(w) { return w }).join(". ")
    MouseArea { anchors.fill: parent; onClicked: sheet.done() }
    Rectangle { anchors.fill: parent; color: Tokens.light ? "#16181D" : "#000000"; opacity: 0.55 }
    Rectangle {
        objectName: "sheet-body"
        y: 56; width: 400; height: 610; radius: 26; color: Tokens.surface; border.width: 1; border.color: Tokens.line
        MouseArea {
            anchors.fill: parent; property real from: 0
            onPressed: (m) => from = m.y
            onReleased: (m) => { if (m.y - from > 60) sheet.done() }
        }
        Rectangle { x: 180; y: 12; width: 40; height: 4; radius: 2; color: Tokens.fade(Tokens.text, 0.3) }
        Photo { x: 107; y: 30; width: 186; height: 158; radius: 20; inset: 4; bag: 48; shop: sheet.shop; handle: sheet.x_ ? sheet.x_.picture : null; border.width: shown && Tokens.light ? 1 : 0 }
        Column {
            x: 24; y: 198; width: 352; spacing: 4
            T { objectName: "sheet-name"; width: 352; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; text: sheet.x_ ? sheet.x_.name : ""; size: 20; lineHeight: 1.05 }
            T { visible: text !== ""; width: 352; elide: Text.ElideRight; text: sheet.x_ ? [sheet.x_.size, sheet.x_["new"] ? "new to you" : sheet.plan === null ? "you added it" : "", sheet.was !== "" ? "usually " + sheet.was : ""].filter(function(w) { return w }).join(" · ") : ""; size: 14; color: Tokens.textMuted }
            T { objectName: "sheet-why"; visible: text !== ""; width: 352; elide: Text.ElideRight; text: sheet.why; size: 14; color: sheet.plan !== null && sheet.plan.keeps_days ? Tokens.amber : Tokens.textMuted }
        }
        Item {
            y: 302; width: 400; height: 60
            component Round: Tap { id: round; property string pic: ""; width: 56; height: 56; radius: 28; opacity: enabled ? 1 : 0.4; Rectangle { anchors.fill: parent; radius: 28; color: round.pressed ? Tokens.well : "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.text, 0.28) } Pic { anchors.centerIn: parent; name: round.pic } }
            readonly property bool on: sheet.x_ !== null && sheet.x_.on
            readonly property bool able: sheet.shop.usable && sheet.x_ !== null && !sheet.x_.coming
            Round { objectName: "less"; x: 64; pic: "minus"; says: "One less"; enabled: parent.able && parent.on; onTapped: sheet.shop.less(sheet.item) }
            T { objectName: "sheet-amount"; x: 120; width: 160; height: 56; horizontalAlignment: Text.AlignHCenter; text: !parent.on ? "Not on the list" : sheet.shop.amount(sheet.x_); size: !parent.on ? 17 : sheet.x_.unit === "lb" ? 30 : 42; wght: parent.on ? 200 : 400; color: parent.on ? Tokens.text : Tokens.textMuted }
            Round { objectName: "more"; x: 280; pic: "plus"; says: "One more"; enabled: parent.able; onTapped: sheet.shop.more(sheet.item) }
        }
        Rectangle { x: 24; y: 372; width: 352; height: 1; color: Tokens.hair }
        Row {
            x: 24; y: 380
            Repeater {
                model: sheet.plan === null ? [] : [[sheet.shop.price(sheet.x_) || "—", sheet.was !== "" ? sheet.shop.saleWords(sheet.x_).toLowerCase().replace(/ ([a-z])(?=[a-z]{2} \d)/, function(m, c) { return " " + c.toUpperCase() }) : sheet.x_.dated ? "last paid" : "today"],
                                                 [sheet.shop.money(sheet.plan.best, sheet.x_.unit) || "—", "best you’ve paid"], [sheet.plan.bought + " of " + sheet.plan.of, "weeks bought"]]
                Item { required property var modelData; width: 117; height: 46; T { height: 24; text: parent.modelData[0]; size: 18; wght: 500 } T { y: 25; height: 18; text: parent.modelData[1]; size: 13; color: Tokens.textMuted } }
            }
        }
        Rectangle { x: 24; y: 434; width: 352; height: 1; color: Tokens.hair }
        // What could take its place: what lasts longer, else the others of its kind you buy.
        Item {
            x: 24; y: 440; width: 352; height: 60
            readonly property var others: sheet.plan === null ? [] : sheet.plan.swap ? [sheet.plan.swap] : sheet.plan.kin
            T { height: 60; visible: parent.others.length > 0; text: sheet.plan !== null && sheet.plan.swap ? "Or take" : "Others you buy"; size: 14; color: Tokens.textMuted }
            T { objectName: "sheet-reason"; visible: parent.others.length === 0 && text !== ""; y: 6; width: 352; wrapMode: Text.Wrap; maximumLineCount: 3; elide: Text.ElideRight; text: sheet.plan !== null && sheet.plan.why ? sheet.plan.why : ""; size: 14; lineHeight: 1.1; color: Tokens.textMuted }
            ListView {
                objectName: "sheet-others"
                x: 112; width: 240; height: 60; orientation: ListView.Horizontal; clip: true; spacing: 8; boundsBehavior: Flickable.StopAtBounds
                model: parent.others
                delegate: Tap {
                    id: other
                    required property var modelData
                    objectName: "swap-" + modelData.product
                    y: 6; width: ListView.view.count > 1 ? 180 : 240; height: 48; radius: 24; enabled: sheet.shop.usable; says: "Take " + modelData.name + " in its place"; onTapped: sheet.take(modelData.product)
                    Rectangle { anchors.fill: parent; radius: 24; color: other.pressed ? Tokens.well : "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.4) }
                    T { x: 14; width: parent.width - 28; height: 48; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; horizontalAlignment: Text.AlignHCenter; text: other.modelData.name; size: 13; lineHeight: 1.05; color: Tokens.accent }
                }
            }
        }
        Key { objectName: "sheet-done"; x: 24; y: 512; width: 352; look: "hot"; words: "Done"; onDone: sheet.done() }
    }
}
