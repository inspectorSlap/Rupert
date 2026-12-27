import QtQuick
import "frame"
// The doorbell's ring card, one
// file for every surface that gets the doorbell. A pack passes its tokens as `theme` and the few
// colours its tokens name differently; it never re-implements the card.
//
// It covers the whole screen and takes every touch that lands on it: the mark and the link
// word, the bell, the door and "now", the clip strip, Answer and Dismiss. Answer (the live call,
// doorbell-call-v1, listening and watching) is drawn only where the runtime has the call binding,
// and dimmed while it cannot start one (the doorbell or the link down, a call still ending);
// without the binding Dismiss is the one button and runs full width.
// The clip plays once when it arrives; a tap on the strip plays it again. Any touch keeps the
// card up for another minute (DoorbellPresenter); nothing here sends anything anywhere.
//
// Rounded corners on the clip come from a frame drawn over it in the backdrop colour, not from a
// mask or shader.
Item {
    id: card
    property var theme             // the pack's Tokens: text, textMuted, accent, fade(), fonts, renderType
    property var doorbell          // DoorbellPresenter
    property color backdrop: "white"
    property color panel: "white"  // the Dismiss button
    property color line: "#E3E5EB" // its outline
    property string linkWord: ""   // LIVE / SYNCING / OFFLINE, from the pack's ConnectionPresenter
    property color linkColor: "green"

    Accessible.role: Accessible.Dialog
    Accessible.name: doorbell.cardTitle

    component Mono: FrameMono { theme: card.theme; tracking: 0.14 }
    component Words: FrameText { theme: card.theme; wght: 400 }

    // Every touch stops here, and keeps the card up.
    MouseArea { anchors.fill: parent; preventStealing: true; onPressed: card.doorbell.touched() }
    Rectangle { anchors.fill: parent; color: card.backdrop }

    // The top bar as the pack draws it: the mark, and the link.
    Rectangle {
        x: 20; y: 18; width: 30; height: 30; radius: 15
        color: card.panel; border.width: 1; border.color: card.line
        Text {
            anchors.centerIn: parent; anchors.verticalCenterOffset: 1.5
            text: "R"; textFormat: Text.PlainText; renderType: card.theme.renderType; color: card.theme.accent
            font.family: card.theme.mark; font.pixelSize: 17; font.weight: 600
            font.variableAxes: ({ "wght": 600 })
        }
    }
    Row {
        anchors.right: parent.right; anchors.rightMargin: 20; y: 18; height: 30; spacing: 8
        Rectangle { anchors.verticalCenter: parent.verticalCenter; width: 6; height: 6; radius: 3; color: card.linkColor }
        Mono { objectName: "doorbell-link"; height: 30; text: card.linkWord; size: 11 }
    }

    // The bell: two still rings round a disc. Nothing moves.
    Rectangle {
        x: 100; y: 38; width: 200; height: 200; radius: 100; opacity: 0.6
        color: "transparent"; border.width: 2; border.color: card.theme.fade(card.theme.accent, 0.25)
    }
    Rectangle {
        x: 120; y: 58; width: 160; height: 160; radius: 80
        color: "transparent"; border.width: 2; border.color: card.theme.fade(card.theme.accent, 0.25)
    }
    Rectangle {
        objectName: "doorbell-bell"
        x: 150; y: 88; width: 100; height: 100; radius: 50; color: card.theme.accent
        Image { anchors.centerIn: parent; width: 44; height: 44; source: "assets/bell.png" }
    }

    Mono {
        objectName: "doorbell-eyebrow"
        x: 0; width: parent.width; y: 254; height: 24; horizontalAlignment: Text.AlignHCenter
        text: card.doorbell.eyebrow; color: card.theme.accent
    }
    Words {
        objectName: "doorbell-title"
        x: 20; width: parent.width - 40; y: 278; height: 52; horizontalAlignment: Text.AlignHCenter
        text: card.doorbell.cardTitle; size: 34; tracking: -0.02; fontSizeMode: Text.HorizontalFit; minimumPixelSize: 24
    }

    // The clip strip.
    Item {
        id: strip
        objectName: "doorbell-clip"
        x: 20; y: 350; width: 360; height: 150
        readonly property string clipState: card.doorbell.cardClipState
        readonly property bool ready: clipState === "ready" && card.doorbell.cardClipUrl !== ""
        readonly property bool playing: ready && clip.playing
        Accessible.role: Accessible.Animation
        Accessible.name: badge.text
        Rectangle {
            anchors.fill: parent
            gradient: Gradient {
                GradientStop { position: 0; color: "#3A4250" }
                GradientStop { position: 1; color: "#1B1F27" }
            }
        }
        AnimatedImage {
            id: clip
            objectName: "doorbell-clip-image"
            anchors.fill: parent
            visible: strip.ready && status === AnimatedImage.Ready
            source: strip.ready ? card.doorbell.cardClipUrl : ""
            fillMode: Image.PreserveAspectCrop
            cache: false
            // Once through, then still on its last frame: no endless loop.
            onStatusChanged: if (status === AnimatedImage.Ready) { currentFrame = 0; playing = true }
            onCurrentFrameChanged: if (frameCount > 1 && currentFrame === frameCount - 1) playing = false
        }
        // The rounded corners: a frame in the backdrop colour, drawn over the picture.
        Rectangle {
            x: -12; y: -12; width: parent.width + 24; height: parent.height + 24; radius: 22 + 12
            color: "transparent"; border.width: 12; border.color: card.backdrop
        }
        Rectangle {
            x: 14; y: 12; height: 18; radius: 5; width: badge.implicitWidth + 14
            color: Qt.rgba(0, 0, 0, 0.45)
            Mono {
                id: badge
                objectName: "doorbell-clip-badge"
                x: 7; height: 18; size: 9; color: "white"
                text: strip.clipState === "none" ? "NO CLIP"
                    : !strip.ready || clip.status !== AnimatedImage.Ready ? "CLIP · LOADING"
                    : strip.playing ? "CLIP" : "CLIP · TAP TO REPLAY"
            }
        }
        MouseArea {
            objectName: "doorbell-replay"
            anchors.fill: parent
            enabled: strip.ready && clip.status === AnimatedImage.Ready
            onPressed: card.doorbell.touched()
            onClicked: { clip.currentFrame = 0; clip.playing = true }
        }
    }

    // Answer, beside Dismiss (board 1), where the runtime can call.
    Rectangle {
        id: answer
        objectName: "doorbell-answer"
        visible: card.doorbell.canCall
        x: 20; y: 528; width: 174; height: 64; radius: 32
        color: answerArea.pressed ? Qt.darker(card.theme.accent, 1.1) : card.theme.accent
        opacity: card.doorbell.answerable ? 1 : 0.45
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button
        Accessible.name: "Answer"
        Keys.onSpacePressed: card.doorbell.answer()
        Keys.onReturnPressed: card.doorbell.answer()
        Words { anchors.centerIn: parent; text: "Answer"; size: 17; wght: 500; color: "white" }
        Rectangle {
            visible: answer.activeFocus
            anchors.fill: parent; anchors.margins: -4; radius: 36
            color: "transparent"; border.width: 2; border.color: card.theme.accent
        }
        MouseArea { id: answerArea; anchors.fill: parent; enabled: card.doorbell.answerable; onClicked: card.doorbell.answer() }
    }
    // Dismiss: full width when there is no Answer.
    Rectangle {
        id: dismiss
        objectName: "doorbell-dismiss"
        x: answer.visible ? 206 : 20; y: 528; width: answer.visible ? 174 : 360; height: 64; radius: 32
        color: area.pressed ? Qt.darker(card.panel, 1.04) : card.panel
        border.width: 1; border.color: card.line
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: "Dismiss"
        Keys.onSpacePressed: card.doorbell.dismiss()
        Keys.onReturnPressed: card.doorbell.dismiss()
        Words { anchors.centerIn: parent; text: "Dismiss"; size: 17; wght: 500 }
        Rectangle {
            visible: dismiss.activeFocus
            anchors.fill: parent; anchors.margins: -4; radius: 36
            color: "transparent"; border.width: 2; border.color: card.theme.accent
        }
        MouseArea { id: area; anchors.fill: parent; onClicked: card.doorbell.dismiss() }
    }
}
