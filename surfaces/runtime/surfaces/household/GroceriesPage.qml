import QtQuick
import "."
// Groceries: the next shop, one list. A number means it is bought. Its tabs are here once RupertHome has sent what is
// behind them. With the Instacart cart the list is the cart: a number means it is in the cart; Rupert's ideas are
// below it, off until +.
Item {
    id: page
    property var shop                       // GroceriesPresenter
    property var link
    signal back()
    signal opened(string key)
    signal went(string page)
    signal adding()
    Head { title: page.shop.carted ? "The list" : page.shop.plan !== null ? page.shop.longDay : "Next shop"; sub: page.shop.present ? page.shop.sum : ""; onBack: page.back() }
    Tap {
        id: add
        objectName: "add-something"
        anchors.right: parent.right; anchors.rightMargin: 20; y: 58; width: 92; height: 44; radius: 22; enabled: page.shop.usable; opacity: enabled ? 1 : 0.5
        says: "Add something"; onTapped: page.adding()
        Rectangle { anchors.fill: parent; radius: 22; color: add.pressed ? Tokens.well : "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.5) }
        Pic { x: 13; y: 12; name: "plus"; tone: "accent"; size: 20 }
        T { x: 38; height: 44; text: "Add"; size: 16; wght: 500; color: Tokens.accent }
    }
    ListView {
        id: all
        objectName: "next-shop"
        visible: page.shop.rows.length > 0
        x: 20; y: 112; width: 360; height: page.shop.tabbed ? 464 : 528; clip: true; boundsBehavior: Flickable.StopAtBounds; cacheBuffer: 300
        model: page.shop.rows
        header: Item {
            width: 360; height: top.height > 0 ? top.height + 4 : 0
            Column {
                id: top
                width: 360; spacing: 4
                T { objectName: "making"; visible: page.shop.making && !page.shop.carted; height: visible ? 22 : 0; text: "Rupert is fitting the list to the day"; size: 14; color: Tokens.accent }
                Ask { shop: page.shop; visible: page.shop.suggested !== "" && !page.shop.carted }
                Item { visible: page.shop.suggested !== "" && !page.shop.carted; width: 1; height: 4 }
                T { objectName: "note"; visible: text !== ""; height: visible ? 20 : 0; text: page.shop.note; size: 13; color: Tokens.amber }
                // Before the gateway sends the cart: the list as before, and why it is not the cart.
                T { objectName: "cart-unread"; visible: page.shop.present && !page.shop.carted; width: 360; height: visible ? 20 : 0; elide: Text.ElideRight; text: "The Instacart cart hasn’t been read here yet"; size: 13; color: Tokens.textMuted }
                Item {
                    visible: page.shop.headline !== "" && !page.shop.carted; width: 360; height: visible ? says.height + 6 : 0
                    Text { text: "R"; font.family: Tokens.mark; font.pixelSize: 28; color: Tokens.rose; renderType: Tokens.renderType }
                    T { id: says; objectName: "headline"; x: 29; y: 3; width: 331; wrapMode: Text.Wrap; maximumLineCount: 5; elide: Text.ElideRight; text: page.shop.headline; size: 14; lineHeight: 1.2; color: Tokens.textMuted }
                }
            }
        }
        // What Rupert says comes first, also when it arrives after the rows: until a finger has moved the page.
        property bool moved: false
        onMovementStarted: moved = true
        onVisibleChanged: if (!visible) moved = false
        function toTop() { if (!moved) positionViewAtBeginning() }
        onHeaderItemChanged: Qt.callLater(toTop)
        onCountChanged: Qt.callLater(toTop)
        Connections { target: all.headerItem; function onHeightChanged() { Qt.callLater(all.toTop) } }
        footer: Item {
            width: 360; height: page.shop.carted ? 110 : 56
            Column {
                y: 8; spacing: 2
                T { objectName: "unpriced"; visible: page.shop.carted && text !== ""; width: 360; height: visible ? 20 : 0; elide: Text.ElideRight; text: page.shop.unpricedWords; size: 13; color: Tokens.textMuted }
                T { objectName: "asterisk"; visible: page.shop.asterisk; height: visible ? 20 : 0; text: "* the last price paid, not today’s"; size: 13; color: Tokens.textMuted }
            }
        }
        delegate: Loader {
            id: part
            required property var modelData
            width: 360
            sourceComponent: ({ head: head, notice: notice, emptied: emptied, mast: mast, send: send })[modelData.kind] || line
            Component {
                id: head
                Item {
                    width: 360; height: 38
                    T { objectName: "head-" + part.modelData.spot; y: 12; height: 20; text: page.shop.title(part.modelData.spot)[0]; size: 14; wght: 600; color: Tokens.accent }
                    T { objectName: "head-word-" + part.modelData.spot; anchors.right: parent.right; y: 12; height: 20; text: part.modelData.spot === "cart" ? page.shop.readWords : page.shop.title(part.modelData.spot)[1]; size: 13
                        color: part.modelData.spot === "cart" && page.shop.cartState === "failed" ? Tokens.amber : Tokens.textMuted }
                }
            }
            Component {
                id: line
                ProductRow {
                    objectName: "item-" + part.modelData.key
                    tag: part.modelData.key
                    shop: page.shop; entry: page.shop.byKey[part.modelData.key] || null
                    faded: entry !== null && !entry.on && entry.spot !== "suggest" && entry.kind !== "idea" && entry.going !== "failed"
                    remark: entry !== null ? page.shop.remark(entry) : ["", "muted"]
                    choices: page.shop.choices(entry)
                    onTapped: page.opened(part.modelData.key)
                    onChose: (word) => page.shop.chose(part.modelData.key, word)
                }
            }
            // The cart has never been read: what is added here goes to it all the same.
            Component {
                id: notice
                Card {
                    objectName: "cart-never"
                    title: "Instacart’s cart hasn’t been read yet."
                    words: "Rupert reads it about once an hour. What you add here goes to it all the same."
                }
            }
            // The cart is empty: the order went in, or it was cleared. Either way the next list starts here or there.
            Component {
                id: emptied
                Card {
                    objectName: "cart-emptied"
                    title: page.shop.newest !== "" ? "The last order went in " + (page.shop.newest === "today" || page.shop.newest === "yesterday" ? page.shop.newest + "." : "on " + page.shop.newest + ".") : "The cart on Instacart is empty."
                    words: "Start the next list here or on Instacart. It’s the same list."
                }
            }
            Component {
                id: mast
                Item {
                    objectName: "ideas"
                    width: 360; height: 54
                    Text { y: 12; text: "R"; font.family: Tokens.mark; font.pixelSize: 28; color: Tokens.rose; renderType: Tokens.renderType }
                    T { x: 25; y: 16; height: 26; text: "Rupert’s ideas"; size: 18 }
                    T { anchors.right: parent.right; y: 19; height: 20; text: "not in the cart"; size: 13; color: Tokens.textMuted }
                }
            }
            // Everything on this tablet's list, into the cart in one go.
            Component {
                id: send
                Item {
                    width: 360; height: 76
                    Key {
                        objectName: "send-listed"
                        y: 12; width: 360; look: "hot"; pic: ""; enabled: page.shop.usable && page.shop.listed.length > 0
                        words: page.shop.listed.length === 1 ? "Add it to the cart" : "Add these " + page.shop.listed.length + " to the cart"
                        onDone: page.shop.sendListed()
                    }
                }
            }
        }
        // Where Rupert's ideas begin, and whether they are below what is in view.
        readonly property int mastAt: { for (var i = 0; i < page.shop.rows.length; ++i) if (page.shop.rows[i].kind === "mast") return i; return -1 }
        readonly property int seen: { contentY; contentHeight; height; return indexAt(10, contentY + height - 40) }
    }
    Tap {
        id: jump
        objectName: "jump-to-ideas"
        visible: page.shop.carted && all.visible && all.mastAt >= 0 && all.seen >= 0 && all.seen < all.mastAt && page.shop.said === ""
        x: 20; y: page.shop.tabbed ? 516 : 576; width: 360; height: 46; radius: 23; says: "Rupert’s ideas, " + page.shop.ideaWords
        onTapped: { all.moved = true; all.positionViewAtIndex(all.mastAt, ListView.Beginning) }
        Rectangle { anchors.fill: parent; radius: 23; color: jump.pressed ? Tokens.well : Tokens.surface; border.width: 1; border.color: Tokens.fade(Tokens.rose, 0.6) }
        Text { x: 18; y: 7; text: "R"; font.family: Tokens.mark; font.pixelSize: 26; color: Tokens.rose; renderType: Tokens.renderType }
        T { objectName: "jump-words"; x: 42; height: 46; text: page.shop.ideaWords; size: 16 }
        Pic { anchors.right: parent.right; anchors.rightMargin: 16; y: 13; name: "down"; tone: "rose"; size: 20 }
    }
    Column {
        objectName: "no-plan"
        visible: page.shop.rows.length === 0
        x: 40; y: 240; width: 320; spacing: 8
        Text { anchors.horizontalCenter: parent.horizontalCenter; text: "R"; font.family: Tokens.mark; font.pixelSize: 52; color: Tokens.rose; renderType: Tokens.renderType }
        T { width: 320; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap; size: 17; text: !page.shop.present ? (page.link.state === "live" ? "Nothing here from Rupert yet." : "Not connected to home.") : page.shop.making ? "Rupert is working out the next shop." : "No plan for the next shop yet." }
        T { visible: page.shop.note !== ""; width: 320; horizontalAlignment: Text.AlignHCenter; text: page.shop.note; size: 13; color: Tokens.amber }
    }
    Rectangle {
        visible: !page.shop.tabbed; y: 612; width: 400; height: 28
        gradient: Gradient { GradientStop { position: 0; color: Tokens.fade(Tokens.bg, 0) } GradientStop { position: 1; color: Tokens.bg } }
    }
    ShopTabs { visible: page.shop.tabbed; here: "groceries"; first: page.shop.carted ? "List" : "Next shop"; onOpened: (to) => page.went(to) }
    Said { y: page.shop.tabbed ? 512 : 572; shop: page.shop }
}
