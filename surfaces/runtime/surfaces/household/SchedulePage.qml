import QtQuick
import "."
// Schedule: the day of the next shop, which a tap moves; the shops after it, a guess; and what is only
// worth buying on sale.
Item {
    id: page
    property var shop
    signal back()
    signal opened(string page)
    Head { title: "Schedule"; sub: "About one shop a week"; onBack: page.back() }
    Flickable {
        objectName: "schedule"
        x: 20; y: 112; width: 360; height: 464; clip: true; contentHeight: all.height + 36; boundsBehavior: Flickable.StopAtBounds
        Column {
            id: all
            width: 360
            T { visible: page.shop.note !== ""; height: visible ? 24 : 0; text: page.shop.note; size: 13; color: Tokens.amber }
            Rectangle {
                width: 360; height: inside.height + 28; radius: 20; color: Tokens.light ? Tokens.surface : Tokens.fade(Tokens.accent, 0.06); border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.34)
                Column {
                    id: inside
                    x: 18; y: 13; width: 324
                    T { height: 18; text: "Next shop"; size: 13; wght: 600; color: Tokens.accent }
                    T { objectName: "schedule-day"; height: 30; text: page.shop.plan !== null ? page.shop.longDay : "No day yet"; size: 23; wght: 300 }
                    T { objectName: "schedule-sum"; height: 20; text: page.shop.making ? "Rupert is fitting the list to the day" : page.shop.sum; size: 14; color: page.shop.making ? Tokens.accent : Tokens.textMuted }
                    Item { width: 1; height: 12 }
                    ListView {
                        id: days
                        objectName: "days"
                        visible: page.shop.plan !== null
                        width: 324; height: visible ? 56 : 0; orientation: ListView.Horizontal; spacing: 7; clip: true; boundsBehavior: Flickable.StopAtBounds
                        model: page.shop.days
                        // The shop's day in the middle, so a day each way is one tap off.
                        readonly property string at: page.shop.plan !== null ? page.shop.plan.day : ""
                        function settle() { for (var i = 0; i < page.shop.days.length; ++i) if (page.shop.days[i].day === at) { positionViewAtIndex(i, ListView.Center); return } }
                        Component.onCompleted: settle()
                        onVisibleChanged: if (visible) Qt.callLater(settle)
                        delegate: Tap {
                            id: one
                            required property var modelData
                            readonly property bool on: modelData.day === days.at
                            readonly property bool suggested: page.shop.suggest !== null && page.shop.suggest.day === modelData.day
                            objectName: "day-" + modelData.day
                            width: 48; height: 56; radius: 14; reaches: false; enabled: page.shop.usable; opacity: enabled || on ? 1 : 0.5
                            says: (on ? "The shop is on " : "Shop on ") + modelData.words + (suggested ? ", Rupert suggests it" : "")
                            onTapped: if (!on || page.shop.suggest !== null) page.shop.move(modelData.day)
                            Rectangle { anchors.fill: parent; radius: 14; color: one.on ? Tokens.accent : one.pressed ? Tokens.fade(Tokens.text, 0.16) : Tokens.well; border.width: one.suggested ? 1.5 : 0; border.color: Tokens.rose }
                            T { y: 8; width: 48; height: 16; horizontalAlignment: Text.AlignHCenter; text: one.modelData.name; size: 12; color: one.on ? Tokens.inkOnAccent : Tokens.textMuted }
                            T { y: 25; width: 48; height: 24; horizontalAlignment: Text.AlignHCenter; text: one.modelData.number; size: 18; wght: 500; color: one.on ? Tokens.inkOnAccent : Tokens.text }
                        }
                    }
                    Item {
                        visible: page.shop.suggest !== null; width: 324; height: visible ? says.height + 12 : 0
                        Text { y: 9; text: "R"; font.family: Tokens.mark; font.pixelSize: 24; color: Tokens.rose; renderType: Tokens.renderType }
                        T { id: says; objectName: "schedule-suggestion"; x: 26; y: 12; width: 298; wrapMode: Text.Wrap; maximumLineCount: 6; elide: Text.ElideRight; text: page.shop.suggest !== null ? "Rupert suggests " + page.shop.suggested + ". " + page.shop.suggestWhy : ""; size: 14; lineHeight: 1.15 }
                    }
                }
            }
            component Part: Item {
                property string name: ""
                property string word: ""
                width: 360; height: visible ? 42 : 0
                T { y: 16; height: 20; text: parent.name; size: 14; wght: 600; color: Tokens.accent }
                T { anchors.right: parent.right; y: 16; height: 20; text: parent.word; size: 13; color: Tokens.textMuted }
            }
            Part { visible: page.shop.later.length > 0; name: "After that"; word: "a guess, it moves with you" }
            Repeater {
                model: page.shop.later
                Item {
                    id: guess
                    required property var modelData
                    objectName: "later-" + modelData.day
                    width: 360; height: Math.max(66, said.height + 18)
                    Rectangle {
                        anchors.verticalCenter: parent.verticalCenter; width: 56; height: 50; radius: 12; color: Tokens.well
                        T { y: 5; width: 56; height: 22; horizontalAlignment: Text.AlignHCenter; text: guess.modelData.number; size: 19; wght: 500 }
                        T { y: 27; width: 56; height: 16; horizontalAlignment: Text.AlignHCenter; text: guess.modelData.month; size: 12; color: Tokens.textMuted }
                    }
                    Column {
                        id: said
                        x: 69; anchors.verticalCenter: parent.verticalCenter; width: 291; spacing: 1
                        T { objectName: "later-day"; text: "About " + guess.modelData.words; size: 16; wght: 500 }
                        T { objectName: "later-due"; visible: text !== ""; width: 291; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; text: guess.modelData.due; size: 14; color: Tokens.textMuted }
                    }
                    Rectangle { y: guess.height - 1; width: 360; height: 1; color: Tokens.hair }
                }
            }
            Part { visible: page.shop.waits.length > 0; name: "Waiting for a sale" }
            Repeater {
                model: page.shop.waits.map(function(x) { return x.key })
                ProductRow {
                    required property string modelData
                    objectName: "wait-" + modelData
                    tag: "wait-" + modelData; touchable: false
                    shop: page.shop; entry: page.shop.byKey[modelData] || null
                    remark: entry !== null && entry.whenWhy ? [entry.whenWhy, "muted"] : ["", "muted"]
                }
            }
        }
    }
    ShopTabs { here: "schedule"; first: page.shop.carted ? "List" : "Next shop"; onOpened: (to) => page.opened(to) }
    Said { y: 512; shop: page.shop }
}
