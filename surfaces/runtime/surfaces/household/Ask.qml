import QtQuick
import "."
// Rupert suggests another day, in his own words. Nothing moves until a person says so.
Rectangle {
    id: ask
    property var shop
    objectName: "suggestion"
    visible: shop.suggested !== ""
    width: 360; height: visible ? Math.max(64, words.height) + 76 : 0; radius: 18
    color: "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.rose, 0.55)
    Text { x: 15; y: 12; text: "R"; font.family: Tokens.mark; font.pixelSize: 30; color: Tokens.rose; renderType: Tokens.renderType }
    Column {
        id: words
        x: 48; y: 12; width: 296; spacing: 3
        T { objectName: "suggestion-day"; width: 296; wrapMode: Text.Wrap; text: "How about " + ask.shop.suggested + " instead?"; size: 17 }
        T { objectName: "suggestion-why"; width: 296; wrapMode: Text.Wrap; maximumLineCount: 5; elide: Text.ElideRight; text: ask.shop.suggestWhy; size: 14; lineHeight: 1.15; color: Tokens.textMuted }
    }
    Key { objectName: "move-shop"; x: 14; y: ask.height - 60; width: 161; height: 48; look: "hot"; wordSize: 15; words: "Move to " + ask.shop.suggested; enabled: ask.shop.usable; onDone: ask.shop.move(ask.shop.suggest.day) }
    Key { objectName: "keep-shop"; x: 185; y: ask.height - 60; width: 161; height: 48; wordSize: 15; words: "Keep " + ask.shop.shortDay; enabled: ask.shop.usable; onDone: ask.shop.move(ask.shop.plan.day) }
}
