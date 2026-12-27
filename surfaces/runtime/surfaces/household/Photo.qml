import QtQuick
import "."
// A product's photo, on white as the store shows it; a plain bag while there is none, never initials.
Rectangle {
    id: photo
    property var shop                       // GroceriesPresenter
    property var handle: null
    property real bag: 26
    property real inset: 2
    property bool faded: false             // left out: a veil over it, as one
    readonly property string url: shop.photo(handle)
    function ask() { if (visible) shop.want(handle) }
    onHandleChanged: ask()
    onVisibleChanged: ask()
    Component.onCompleted: ask()
    // Lost with the link before it came: asked for again.
    Connections { target: photo.shop; function onPicturesChanged() { photo.ask() } function onUsableChanged() { photo.ask() } }
    width: 58; height: 58; radius: 12
    readonly property bool shown: picture.status === Image.Ready
    color: shown ? "#FFFFFF" : Tokens.well
    border.width: shown && Tokens.light ? 1 : 0; border.color: Tokens.hair
    Pic { visible: !photo.shown; anchors.centerIn: parent; name: "bag"; size: photo.bag; opacity: 0.45 }
    Image {
        id: picture
        anchors.fill: parent; anchors.margins: photo.inset + photo.radius / 5
        source: photo.url; asynchronous: true; cache: false; fillMode: Image.PreserveAspectFit
        sourceSize.width: photo.width * 2; sourceSize.height: photo.height * 2
    }
    Rectangle { visible: photo.faded; anchors.fill: parent; radius: photo.radius; color: Tokens.bg; opacity: 0.6 }
}
