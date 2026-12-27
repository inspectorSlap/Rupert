import QtQuick
import "."
// A key with words on it. `sure`: what it does reaches the whole house, so the first tap asks and the second does it.
Tap {
    id: key
    property string words: ""
    property string look: "line"           // hot | line | soft
    property real wordSize: 16
    property string pic: ""
    property bool sure: false
    property bool asking: false
    property bool busy: false
    signal done()
    height: 52; radius: height / 2
    opacity: enabled || busy ? 1 : 0.42
    says: asking ? words + ". Tap again" : words
    onTapped: if (!sure || asking) { asking = false; done() } else { asking = true; calm.restart() }
    onEnabledChanged: if (!enabled) asking = false
    Timer { id: calm; interval: 4000; onTriggered: key.asking = false }
    Rectangle {
        anchors.fill: parent; radius: key.radius
        color: key.asking ? Tokens.fade(Tokens.amber, key.pressed ? 0.28 : 0.14) : key.look === "hot" ? (key.pressed ? Qt.darker(Tokens.accent, 1.15) : Tokens.accent)
             : Tokens.fade(Tokens.text, key.pressed ? 0.14 : key.look === "soft" ? 0.07 : 0)
        border.width: key.look === "line" || key.asking ? 1 : 0; border.color: key.asking ? Tokens.amber : Tokens.fade(Tokens.text, 0.28)
    }
    Row {
        anchors.centerIn: parent; spacing: 8
        Pic { visible: key.pic !== ""; name: key.pic; tone: key.asking ? "amber" : "text"; size: 22; anchors.verticalCenter: parent.verticalCenter }
        T {
            objectName: "key-words"
            anchors.verticalCenter: parent.verticalCenter
            text: key.asking ? "Tap again" : key.words; size: key.wordSize; wght: key.look === "hot" ? 600 : 500
            color: key.asking ? Tokens.amber : key.look === "hot" ? Tokens.inkOnAccent : Tokens.text
        }
    }
}
