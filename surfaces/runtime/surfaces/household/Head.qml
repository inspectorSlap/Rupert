import QtQuick
import "."
// The head of a page: the way back, its name, and a word at the right.
Item {
    id: head
    property string title: ""
    property string word: ""
    property string sub: ""
    property string name: "back"
    signal back()
    y: 55; width: 400; height: 48
    Tap { objectName: head.name; x: 8; width: 48; height: 48; radius: 24; says: "Back"; onTapped: head.back(); Pic { anchors.centerIn: parent; name: "back"; opacity: 0.7 } }
    T { objectName: "page-title"; x: 54; y: head.sub !== "" ? 1 : 0; height: head.sub !== "" ? 30 : 48; text: head.title; size: head.sub !== "" ? 24 : 26; wght: 300; tracking: -0.02 }
    T { objectName: "page-sub"; visible: head.sub !== ""; x: 54; y: 30; width: 226; height: 20; elide: Text.ElideRight; text: head.sub; size: 14; color: Tokens.textMuted }
    T { objectName: "page-word"; anchors.right: parent.right; anchors.rightMargin: 20; height: 50; text: head.word; size: 14; color: Tokens.textMuted }
}
