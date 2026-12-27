import QtQuick
// The page navigation at the foot of every surface: one item per page, the current one in
// full text colour with a dot under it, a focus ring for keyboard use. A pick is reported with
// `picked(tab)`; the pack switches the page (and closes the settings sheet). In a pack's look
// (`theme`), with its spacing: `inset` from each side of `span` (the screen width), item height,
// label tracking and the colour of the pages not shown.
Row {
    id: nav
    property var theme
    property var tabs: []
    property string current: ""
    property real span: 0
    property real inset: 12
    property real itemHeight: 56
    property real tracking: 0.18
    property color idleColor: theme.fade(theme.text, 0.55)
    signal picked(string tab)
    x: inset
    Repeater {
        model: nav.tabs
        delegate: Item {
            id: item
            required property string modelData
            readonly property bool current: nav.current === modelData
            objectName: "nav-" + modelData
            width: (nav.span - 2 * nav.inset) / nav.tabs.length; height: nav.itemHeight
            activeFocusOnTab: true
            Accessible.role: Accessible.PageTab; Accessible.name: modelData.toUpperCase()
            Keys.onSpacePressed: nav.picked(modelData)
            Keys.onReturnPressed: nav.picked(modelData)
            FrameMono {
                theme: nav.theme
                anchors.horizontalCenter: parent.horizontalCenter; y: 15; height: 16
                text: item.modelData.toUpperCase(); tracking: nav.tracking
                color: item.current ? nav.theme.text : nav.idleColor
            }
            Rectangle {
                anchors.horizontalCenter: parent.horizontalCenter; y: 37; width: 4; height: 4; radius: 2
                color: item.current ? nav.theme.accent : "transparent"
            }
            Rectangle {
                visible: item.activeFocus
                anchors.fill: parent; anchors.margins: 4; radius: 12
                color: "transparent"; border.width: 2; border.color: nav.theme.accent
            }
            MouseArea { anchors.fill: parent; onClicked: nav.picked(item.modelData) }
        }
    }
}
