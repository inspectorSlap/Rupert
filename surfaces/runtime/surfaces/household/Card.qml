import QtQuick
import "."
// Rupert says something about the list as a whole: a rose ring, his R, a line and a few words.
Item {
    id: card
    property string title: ""
    property string words: ""
    width: 360; height: body.height + 34
    Rectangle { y: 8; width: 360; height: card.height - 16; radius: 18; color: "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.rose, 0.55) }
    Text { x: 15; y: 18; text: "R"; font.family: Tokens.mark; font.pixelSize: 30; color: Tokens.rose; renderType: Tokens.renderType }
    Column {
        id: body
        x: 48; y: 20; width: 296; spacing: 4
        T { objectName: "card-title"; width: 296; wrapMode: Text.Wrap; text: card.title; size: 16.5 }
        T { objectName: "card-words"; width: 296; wrapMode: Text.Wrap; text: card.words; size: 14; lineHeight: 1.15; color: Tokens.textMuted }
    }
}
