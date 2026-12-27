import QtQuick
import "frame"
// The doorbell call screen (protocol/doorbell-call-v1.md), one file for every surface that gets the doorbell. A pack passes
// its tokens as `theme`; it never re-implements the screen.
//
// Listening only: the door's picture full width, "LISTENING · m:ss", the sound's level bars and a
// large End. Google refuses sound sent to the doorbell, so talking is a note:
// "Talk: use the Google Home app". It covers the whole screen and takes every touch on it.
//
// The picture is two Images loaded in turn: the next picture loads (off the GUI thread) into the
// hidden one, which is shown only once it is ready, so the software renderer never draws a blank
// or a half-loaded frame. The rest of the screen is still: only the picture, the bars and the
// seconds change.
Item {
    id: screen
    property var theme             // the pack's Tokens: accent, fonts, renderType
    property var doorbell          // DoorbellPresenter
    readonly property string state_: doorbell.callState
    readonly property bool failed: state_ === "failed"

    Accessible.role: Accessible.Dialog
    Accessible.name: "Front door call, " + doorbell.callLine

    component Mono: FrameMono { theme: screen.theme; size: 10; tracking: 0.14; color: "#9AA1AD" }
    component Words: FrameText { theme: screen.theme; wght: 400; color: "white" }

    MouseArea { anchors.fill: parent; preventStealing: true }
    Rectangle { anchors.fill: parent; color: "#0D0F13" }

    // The door.
    Item {
        id: picture
        objectName: "doorbell-call-picture"
        x: 0; y: 0; width: parent.width; height: 420
        clip: true
        property int front: 0                         // which image is shown
        readonly property bool showing: (front === 0 ? one : two).status === Image.Ready && screen.doorbell.frame !== ""
        Rectangle {
            anchors.fill: parent
            gradient: Gradient {
                GradientStop { position: 0; color: "#3A4250" }
                GradientStop { position: 1; color: "#1B1F27" }
            }
        }
        function next(url) {
            if (url === "") return
            var back = front === 0 ? two : one
            back.source = url
        }
        Connections {
            target: screen.doorbell
            function onFrameChanged() { picture.next(screen.doorbell.frame) }
        }
        Component.onCompleted: next(screen.doorbell.frame)
        Image {
            id: one
            objectName: "doorbell-call-image-0"
            anchors.fill: parent
            visible: picture.front === 0 && status === Image.Ready && screen.doorbell.frame !== ""
            fillMode: Image.PreserveAspectCrop
            asynchronous: true; cache: false; smooth: true
            onStatusChanged: if (status === Image.Ready && picture.front !== 0) picture.front = 0
        }
        Image {
            id: two
            objectName: "doorbell-call-image-1"
            anchors.fill: parent
            visible: picture.front === 1 && status === Image.Ready && screen.doorbell.frame !== ""
            fillMode: Image.PreserveAspectCrop
            asynchronous: true; cache: false; smooth: true
            onStatusChanged: if (status === Image.Ready && picture.front !== 1) picture.front = 1
        }
        // Before the first picture: what is happening, in the middle of the dark frame.
        Mono {
            objectName: "doorbell-call-waiting"
            anchors.centerIn: parent
            visible: !picture.showing && !screen.failed
            color: "#CFD3DA"
            text: screen.state_ === "connecting" ? "WAKING THE DOORBELL" : "SOUND ONLY · NO PICTURE YET"
        }
        Column {
            anchors.centerIn: parent
            visible: screen.failed
            spacing: 10
            Words { objectName: "doorbell-call-failed"; anchors.horizontalCenter: parent.horizontalCenter; text: "Couldn't connect"; size: 26 }
            Mono { objectName: "doorbell-call-reason"; anchors.horizontalCenter: parent.horizontalCenter; text: screen.doorbell.failure; color: "#CFD3DA" }
        }
        Rectangle {
            x: 20; y: 20; height: 18; radius: 5; width: badge.implicitWidth + 14
            color: Qt.rgba(0, 0, 0, 0.45)
            Mono { id: badge; objectName: "doorbell-call-badge"; x: 7; height: 18; size: 9; color: "white"; text: screen.doorbell.callBadge }
        }
    }

    Mono { objectName: "doorbell-call-line"; x: 20; y: 434; height: 24; text: screen.doorbell.callLine }

    // The sound's level: five still bars whose heights follow the last 100 ms.
    Row {
        objectName: "doorbell-call-bars"
        anchors.right: parent.right; anchors.rightMargin: 20; y: 436; height: 16; spacing: 4
        visible: screen.state_ === "live"
        Repeater {
            model: [0.38, 0.75, 1.0, 0.56, 0.25]
            Rectangle {
                anchors.bottom: parent.bottom
                width: 5; radius: 3; color: screen.theme.accent
                height: Math.max(4, Math.round(16 * modelData * screen.doorbell.level))
                opacity: screen.doorbell.level > 0 ? 1 : 0.4
            }
        }
    }

    // End (Close once it has failed): one large key.
    Rectangle {
        id: end
        objectName: "doorbell-call-end"
        x: 20; y: 494; width: parent.width - 40; height: 64; radius: 32
        color: endArea.pressed ? "#353A44" : "#2A2E36"
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: screen.failed ? "Close" : "End"
        Keys.onSpacePressed: screen.doorbell.closeCall()
        Keys.onReturnPressed: screen.doorbell.closeCall()
        Words { anchors.centerIn: parent; text: screen.failed ? "Close" : "End"; size: 17; wght: 500; color: screen.failed ? "#CFD3DA" : "#FF6B6B" }
        Rectangle {
            visible: end.activeFocus
            anchors.fill: parent; anchors.margins: -4; radius: 36
            color: "transparent"; border.width: 2; border.color: screen.theme.accent
        }
        MouseArea { id: endArea; anchors.fill: parent; onClicked: screen.doorbell.closeCall() }
    }

    // In place of Tap to talk: Google does not allow talking from here.
    Mono {
        objectName: "doorbell-call-talk-note"
        x: 0; width: parent.width; y: 578; height: 24; horizontalAlignment: Text.AlignHCenter
        color: "#CFD3DA"; text: "TALK: USE THE GOOGLE HOME APP"
    }
}
