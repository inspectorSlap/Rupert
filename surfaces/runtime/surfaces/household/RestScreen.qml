import QtQuick
import "."
// The resting screen: the time, the day, and what the house and the next shop look like.
Item {
    id: rest
    property var clock
    property var shop
    property var house
    property var outside
    Rectangle { anchors.fill: parent; color: Tokens.bg }
    T { objectName: "rest-clock"; width: 400; y: 190; height: 110; horizontalAlignment: Text.AlignHCenter; text: rest.clock.time; size: 92; wght: 200; tracking: -0.03 }
    T { width: 400; y: 300; height: 26; horizontalAlignment: Text.AlignHCenter; text: rest.clock.valid ? rest.shop.week[rest.clock.now.getDay()] + ", " + rest.shop.months[rest.clock.now.getMonth()] + " " + rest.clock.now.getDate() + (rest.outside.present && rest.outside.age === "" ? " · " + rest.outside.temp : "") : ""; size: 18; color: Tokens.textMuted }
    Column {
        width: 400; y: 520; spacing: 8
        T { objectName: "rest-house"; width: 400; horizontalAlignment: Text.AlignHCenter; text: rest.house.present ? rest.house.words : ""; size: 16; color: Tokens.textMuted }
        T { objectName: "rest-shop"; width: 400; horizontalAlignment: Text.AlignHCenter; text: rest.shop.carted ? "The list: " + rest.shop.sum.toLowerCase() : rest.shop.plan !== null ? "Next shop " + rest.shop.day : ""; size: 16; color: Tokens.textMuted }
    }
}
