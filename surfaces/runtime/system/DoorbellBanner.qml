import QtQuick
import "frame"
// The doorbell's person pill,
// in the top bar so that it covers nothing: scenes are the kitchen's main
// controls and a banner over the page hid them for up to 10 minutes. One file for every surface
// that gets the doorbell; the pack places it between its mark and the system group.
//
// A 22 px round thumbnail (the clip's first frame, or the bell until the clip arrives),
// "PERSON · FRONT DOOR" cut short if it must be, its age, and ✕. No sound, no takeover. A tap
// opens the clip on the ring card once it has arrived; ✕ clears it; it clears itself after 10
// minutes (DoorbellPresenter). Touch areas reach 44 px tall although the pill is 30.
//
// The thumbnail is made round by a frame in the pill's colour drawn over it, not a mask or shader.
Item {
    id: pill
    property var theme             // the pack's Tokens
    property var doorbell          // DoorbellPresenter
    property color fill: "white"   // the page colour
    property color line: "#E3E5EB"
    readonly property string ink: theme && theme.icons === "dark" ? "-dark" : ""
    height: 30

    Accessible.role: Accessible.Button
    Accessible.name: doorbell.bannerTitle + ", " + doorbell.bannerLine

    Rectangle { anchors.fill: parent; radius: 15; color: pill.fill; border.width: 1; border.color: pill.line }
    MouseArea {
        objectName: "doorbell-banner-open"
        x: 0; y: -7; width: parent.width - 30; height: 44
        onClicked: pill.doorbell.openPerson()
    }

    Item {
        objectName: "doorbell-banner-thumb"
        x: 4; y: 4; width: 22; height: 22
        // Until the clip arrives: the bell on the accent disc, as on the ring card.
        Rectangle {
            anchors.fill: parent; radius: 11; color: pill.theme.accent
            visible: !thumb.visible
            Image { anchors.centerIn: parent; width: 14; height: 14; source: "assets/bell.png" }
        }
        // The clip's first frame only: a still, so nothing in the bar moves.
        Image {
            id: thumb
            anchors.fill: parent
            visible: pill.doorbell.canOpen && status === Image.Ready
            source: pill.doorbell.canOpen ? pill.doorbell.personClipUrl : ""
            fillMode: Image.PreserveAspectCrop
            cache: false; asynchronous: true
        }
        Rectangle {
            visible: thumb.visible
            x: -6; y: -6; width: parent.width + 12; height: parent.height + 12; radius: width / 2
            color: "transparent"; border.width: 6; border.color: pill.fill
        }
    }
    component Label: FrameMono { theme: pill.theme; size: 9; tracking: 0.08; height: 30 }
    Label {
        objectName: "doorbell-banner-text"
        x: 32; width: Math.max(0, age.x - 32)
        text: pill.doorbell.pillText; elide: Text.ElideRight; color: pill.theme.text
    }
    Label {
        id: age
        objectName: "doorbell-banner-age"
        x: parent.width - 30 - width
        text: " · " + pill.doorbell.pillAge
    }
    // ✕: 30 wide at the right end, 44 tall.
    Item {
        objectName: "doorbell-banner-clear"
        anchors.right: parent.right; y: -7; width: 30; height: 44
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: "Clear"
        Keys.onSpacePressed: pill.doorbell.clearBanner()
        Keys.onReturnPressed: pill.doorbell.clearBanner()
        Image {
            anchors.centerIn: parent; anchors.horizontalCenterOffset: -2; width: 12; height: 12
            source: "assets/close" + pill.ink + ".png"; opacity: 0.5
        }
        MouseArea { anchors.fill: parent; onClicked: pill.doorbell.clearBanner() }
    }
}
