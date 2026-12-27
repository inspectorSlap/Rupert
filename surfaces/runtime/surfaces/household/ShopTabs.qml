import QtQuick
import "."
// The groceries' three places, at the foot of each.
Item {
    id: tabs
    property string here: ""
    property string first: "Next shop"      // "List" once the list is the Instacart cart
    signal opened(string page)
    y: 576; width: 400; height: 64
    Rectangle { y: -28; width: 400; height: 28; gradient: Gradient { GradientStop { position: 0; color: Tokens.fade(Tokens.bg, 0) } GradientStop { position: 1; color: Tokens.bg } } }
    Rectangle { anchors.fill: parent; color: Tokens.bg }
    Rectangle { width: 400; height: 1; color: Tokens.hair }
    Repeater {
        model: [["groceries", "cart", tabs.first], ["schedule", "cal", "Schedule"], ["orders", "receipt", "Past orders"]]
        Tap {
            id: tab
            required property var modelData
            required property int index
            readonly property bool on: tabs.here === modelData[0]
            objectName: "shop-tab-" + modelData[0]
            x: index * 133.3; width: 133; height: 64; radius: 16; reaches: false; says: modelData[2]; onTapped: if (!on) tabs.opened(modelData[0])
            Pic { anchors.horizontalCenter: parent.horizontalCenter; y: 11; name: tab.modelData[1]; tone: tab.on ? "accent" : "text"; size: 22; opacity: tab.on ? 1 : tab.pressed ? 0.9 : 0.6 }
            T { y: 37; width: parent.width; height: 18; horizontalAlignment: Text.AlignHCenter; text: tab.modelData[2]; size: 13; wght: tab.on ? 500 : 400; color: tab.on ? Tokens.text : Tokens.textMuted }
        }
    }
}
