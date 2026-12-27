import QtQuick
import "frame"
import "TvApps.js" as TvApps
// One title's picture, for every place that draws one (a result row, the title sheet, a Recents
// tile, the TV page's card): the thumbnail the gateway sent, fitted in the box, or, where there
// is none (not arrived, the source has none, the tablet is offline), the mark of the service's app,
// as an app tile has. The box is drawn first, always: nothing waits for a picture, nothing changes
// size when one comes, and there is no spinner.
//
// The picture comes only from the presenter's map of pictures held (`titles.art(handle)`, an
// `image://tv-title/...` of the runtime's own provider): no address is ever given here, and the
// tablet fetches nothing. Wanting one (`titles.want`) leads to one bounded request to the room's
// gateway, never anything to the TV. It is wanted only while this box is shown and `near` (a row
// of a long list sets `near` only in or beside the part in view), and no longer wanted when it
// leaves: the presenter asks for a few at a time, each handle once.
Item {
    id: art
    property var theme                 // the pack's Tokens
    property var titles                // TvTitlesPresenter
    property var thumb: null           // the gateway's handle, or null / "" for none
    property string service: ""        // the app key whose mark stands in, or "" for a plain box
    property real markSize: 36         // the stand-in mark's side
    property bool badge: false         // with a picture: the service's mark on its lower right corner
    property real badgeSize: 22
    property real radius: 6
    property color fill: theme.fade(theme.text, 0.04)
    property color line: theme.fade(theme.text, 0.12)
    property color badgeRing: "transparent"
    property bool near: true           // in or beside the part of a list that is in view

    readonly property string url: titles ? titles.art(thumb) : ""
    readonly property bool shown: url !== "" && picture.status === Image.Ready
    readonly property var look: TvApps.app(service)

    // Wanted when it is about to be drawn, and again when the link returns. `wanting` is the
    // handle this box has said it wants, so each want is taken back exactly once.
    property string wanting: ""
    function ask() {
        var h = visible && near && titles && thumb && url === "" ? String(thumb) : ""
        if (h === wanting) return
        if (wanting !== "" && titles) titles.unwant(wanting)
        wanting = ""
        if (h !== "" && titles.want(h)) wanting = h
    }
    onThumbChanged: ask()
    onVisibleChanged: ask()
    onNearChanged: ask()
    onUrlChanged: ask()
    Component.onCompleted: ask()
    Component.onDestruction: if (wanting !== "" && titles) titles.unwant(wanting)
    // The presenter forgets every want when the link drops; it is said again when it returns.
    Connections { target: art.titles; function onUsableChanged() { art.wanting = ""; art.ask() } }

    Rectangle {
        objectName: "art-box"
        anchors.fill: parent; radius: art.radius
        color: art.fill; border.width: 1; border.color: art.line
    }
    Image {
        id: picture
        objectName: "art-picture"
        anchors.fill: parent; anchors.margins: 1
        visible: art.shown
        source: art.url
        fillMode: Image.PreserveAspectFit
        smooth: true; asynchronous: false; cache: true
    }
    // No picture: the service's mark, as the app rail draws it.
    Rectangle {
        objectName: "art-mark"
        visible: !art.shown && art.service !== ""
        anchors.centerIn: parent
        width: Math.min(art.markSize, art.width - 4); height: width; radius: width * 0.27
        color: art.look.bg; border.width: 1; border.color: art.theme.fade(art.theme.text, 0.12)
        FrameText {
            theme: art.theme
            anchors.centerIn: parent
            text: art.look.mark; size: Math.max(7, Math.round(art.look.size * parent.width / 44)); wght: 700; color: art.look.ink
        }
    }
    // With a picture: whose it is, on the corner.
    Rectangle {
        objectName: "art-badge"
        visible: art.badge && art.shown && art.service !== ""
        x: art.width - width + 5; y: art.height - height + 5
        width: art.badgeSize; height: art.badgeSize; radius: width * 0.3
        color: art.look.bg; border.width: 2; border.color: art.badgeRing
        FrameText {
            theme: art.theme
            anchors.centerIn: parent
            text: art.look.mark; size: Math.max(6, Math.round(art.look.size * parent.width / 44)); wght: 700; color: art.look.ink
        }
    }
}
