import QtQuick
import "frame"
// The hold notice, one file for every surface (tv-titles-v1). After an open the gateway could not
// confirm, it holds every later open on that TV until a person who can see the TV says it works
// (the state's `held`, or an open that came back refused / held). This is that person's way out
// (without it nothing more opens until the TV is restarted): what happened, what to do, and one
// button, TV IS WORKING, which sends one tv_title_resume. The gateway then says its state without
// `held` and the notice goes.
//
// Shown by the Search page under its tabs (both tabs) and by the title sheet above its service
// rows; while it shows, no open is sent. Everything it means is the presenter's
// (presenters/TvTitlesPresenter.qml: `held`, `resume()`, `resumeSent`). Amber: it needs a hand.
Rectangle {
    id: hold
    property var theme             // the pack's Tokens
    property var titles            // TvTitlesPresenter
    property string tag: "hold"    // object names: <tag>-notice, <tag>-title, <tag>-words, <tag>-button

    // The button can be pressed: a hold, the link up, and not pressed for this hold yet.
    readonly property bool ready: titles.held && titles.usable && !titles.resumeSent

    objectName: tag + "-notice"
    implicitHeight: 84
    height: implicitHeight
    radius: 16
    color: theme.fade(theme.amber, 0.08)
    border.width: 1; border.color: theme.fade(theme.amber, 0.45)
    Accessible.role: Accessible.AlertMessage
    Accessible.name: heading.text + ". " + words.text

    FrameMono {
        id: heading
        objectName: hold.tag + "-title"
        theme: hold.theme
        x: 14; y: 12; height: 14; width: key.x - 14 - 8; elide: Text.ElideRight
        size: 9; tracking: 0.14
        text: "LAST OPEN WASN’T CONFIRMED"; color: hold.theme.amber
    }
    FrameText {
        id: words
        objectName: hold.tag + "-words"
        theme: hold.theme
        x: 14; y: 31; width: key.x - 14 - 10; height: 36
        text: "If the TV is working normally, carry on."
        size: 13; wght: 400; color: hold.theme.fade(hold.theme.text, 0.78)
        wrapMode: Text.WordWrap; maximumLineCount: 2; elide: Text.ElideRight; verticalAlignment: Text.AlignTop
        lineHeightMode: Text.FixedHeight; lineHeight: 17
    }
    // TV IS WORKING: one tv_title_resume, once for this hold. Dimmed once it has gone, and with
    // the link down.
    Rectangle {
        id: key
        objectName: hold.tag + "-button"
        x: hold.width - width - 12; y: (hold.height - height) / 2; width: 126; height: 52; radius: 16
        color: area.pressed ? hold.theme.fade(hold.theme.accent, 0.26) : hold.theme.fade(hold.theme.accent, 0.14)
        border.width: 1; border.color: hold.theme.fade(hold.theme.accent, 0.50)
        opacity: hold.ready ? 1 : 0.4
        activeFocusOnTab: true
        Accessible.role: Accessible.Button; Accessible.name: "TV is working"
        function fire() { hold.titles.resume() }
        Keys.onSpacePressed: fire()
        Keys.onReturnPressed: fire()
        FrameMono { theme: hold.theme; anchors.centerIn: parent; text: "TV IS WORKING"; size: 10; tracking: 0.10; color: hold.theme.text }
        Rectangle {
            visible: key.activeFocus
            anchors.fill: parent; anchors.margins: -3; radius: key.radius + 3
            color: "transparent"; border.width: 2; border.color: hold.theme.accent
        }
        MouseArea { id: area; anchors.fill: parent; enabled: hold.ready; onClicked: key.fire() }
    }
    // The notice itself takes its taps: nothing under it is reached through it.
    MouseArea { anchors.fill: parent; z: -1 }
}
