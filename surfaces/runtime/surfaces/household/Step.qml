import QtQuick
import "."
// How many are bought, the same everywhere: − number +, or only a + for a thing that is not on the list.
Item {
    id: step
    property var shop
    property var entry: null                // a thing of the shop's, or null
    property string tag: ""
    property string name: entry ? entry.name : ""
    readonly property bool on: entry !== null && entry.on
    signal wanted()                         // + on something the shop does not have here
    readonly property string many: on ? shop.amount(entry) : ""
    TextMetrics { id: wide; font: number.font; text: step.many }
    width: on ? Math.max(112, Math.ceil(wide.advanceWidth) + 92) : 44; height: 44
    opacity: enabled ? 1 : 0.5
    enabled: shop.usable && !(entry !== null && entry.coming)
    Rectangle { anchors.fill: parent; radius: 22; color: step.on ? Tokens.well : plus.pressed ? Tokens.well : "transparent"; border.width: step.on ? 0 : 1; border.color: Tokens.fade(Tokens.accent, 0.5) }
    Tap {
        id: minus
        objectName: "less-" + step.tag
        visible: step.on; width: 44; height: 44; radius: 22; reaches: false; says: "One less " + step.name
        onTapped: step.shop.less(step.entry.key)
        Pic { x: 13; y: 12; name: "minus"; size: 20; opacity: minus.pressed ? 0.5 : 1 }
    }
    T { id: number; objectName: "many-" + step.tag; visible: step.on; x: 44; width: step.width - 88; height: 44; horizontalAlignment: Text.AlignHCenter; text: step.many; size: 17; wght: 600 }
    Tap {
        id: plus
        objectName: "more-" + step.tag
        anchors.right: parent.right; width: 44; height: 44; radius: 22; reaches: !step.on; says: (step.on ? "One more " : "Add ") + step.name
        onTapped: if (step.entry !== null) step.shop.more(step.entry.key); else step.wanted()
        Pic { x: 11; y: step.on ? 12 : 11; name: "plus"; tone: step.on ? "text" : "accent"; size: step.on ? 20 : 22; opacity: plus.pressed && step.on ? 0.5 : 1 }
    }
}
