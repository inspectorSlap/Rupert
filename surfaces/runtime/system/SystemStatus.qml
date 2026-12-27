import QtQuick
// The system end of every surface's top bar: the charging bolt, the battery and the settings
// gear, in that order from the left, placed by the pack just left of its own link badge.
// One file for every surface: the gear is always between the battery and the link badge. A pack
// passes its tokens as `theme`; it never re-implements these controls.
//
// The item has no width of its own: its children hang to the left of its right edge.
Item {
    id: bar
    property var theme             // the pack's Tokens: text, accent, amber, fade(), renderType
    property var battery           // BatteryPresenter
    property bool open: false      // the settings sheet is showing
    signal toggled()
    height: 30
    // White icons, or ink ones for a light pack (its Tokens say icons: "dark").
    readonly property string ink: theme && theme.icons === "dark" ? "-dark" : ""
    // How far the visible group reaches left of the right edge, so a pack can place something
    // beside it (the doorbell's person pill) without overlapping the bolt or the battery.
    readonly property real extent: 44 + (batteryMark.visible ? 27 : 0) + (charge.visible ? 14 : 0)

    // Settings gear: a 44 x 44 touch target around a 20 px gear.
    Item {
        id: gear
        objectName: "settings-gear"
        anchors.right: parent.right; y: -7; width: 44; height: 44
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: bar.open ? "Close settings" : "Settings"
        Keys.onSpacePressed: bar.toggled()
        Keys.onReturnPressed: bar.toggled()
        Rectangle {
            anchors.centerIn: parent; width: 34; height: 34; radius: 17
            color: bar.open ? bar.theme.fade(bar.theme.accent, 0.16) : "transparent"
            border.width: bar.open ? 1 : 0; border.color: bar.theme.fade(bar.theme.accent, 0.40)
        }
        Image {
            objectName: "settings-gear-icon"
            anchors.centerIn: parent; width: 20; height: 20
            source: "assets/gear" + bar.ink + ".png"
            opacity: bar.open || area.pressed ? 0.95 : 0.55
        }
        Rectangle {
            visible: gear.activeFocus
            anchors.fill: parent; anchors.margins: 2; radius: 20
            color: "transparent"; border.width: 2; border.color: bar.theme.accent
        }
        MouseArea { id: area; anchors.fill: parent; onClicked: bar.toggled() }
    }

    // Battery: an outline that fills with the level. No number; amber at 20% or less; absent
    // when the tablet reports no level.
    Item {
        id: batteryMark
        objectName: "battery"
        visible: bar.battery !== null && bar.battery !== undefined && bar.battery.present
        anchors.right: gear.left; anchors.rightMargin: 4; y: 10; width: 23; height: 10
        Accessible.role: Accessible.StaticText
        Accessible.name: visible ? "Battery " + bar.battery.percent + " percent" + (bar.battery.charging ? ", charging" : "") : ""
        Rectangle { width: 20; height: 10; radius: 3; color: "transparent"; border.width: 1; border.color: bar.theme.fade(bar.theme.text, 0.32) }
        Rectangle { x: 21; y: 3; width: 2; height: 4; radius: 1; color: bar.theme.fade(bar.theme.text, 0.32) }
        Rectangle {
            objectName: "battery-fill"
            x: 2; y: 2; height: 6; radius: 1.5
            width: batteryMark.visible ? Math.max(2, Math.round(16 * Math.max(0, bar.battery.percent) / 100)) : 2
            color: batteryMark.visible && bar.battery.low ? bar.theme.amber : bar.theme.fade(bar.theme.text, 0.55)
        }
    }
    // A small bolt left of the battery while current is flowing into it, and only then: a
    // charger that is plugged in but not charging, or a tablet that cannot say, shows none.
    Image {
        id: charge
        objectName: "charging"
        visible: batteryMark.visible && bar.battery.charging
        anchors.right: batteryMark.left; anchors.rightMargin: 5; y: 8; width: 9; height: 14
        source: "assets/bolt" + bar.ink + ".png"; opacity: 0.62
    }
}
