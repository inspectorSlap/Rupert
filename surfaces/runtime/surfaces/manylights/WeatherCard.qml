import QtQuick
import "."
// The weather report: now on the left, the next three days beside it, with icons. On Home and on
// the resting screen. Two heights: `tall` stacks a day's high over its low; the low one, where the
// TV strip needs the room, puts them side by side. Nothing here takes a touch.
Rectangle {
    id: card
    property var weather        // WeatherPresenter
    readonly property bool tall: height >= 130
    readonly property bool forecast: weather.days.length > 0
    width: 360; height: 138
    radius: 20; color: Tokens.surface; border.width: 1; border.color: Tokens.border
    Accessible.role: Accessible.StaticText
    Accessible.name: "Weather: " + [weather.temp, weather.word, weather.age].filter(function(p) { return p !== "" }).join(", ")

    Item {
        x: 10; width: 164; height: 86
        anchors.verticalCenter: parent.verticalCenter
        Image {
            objectName: "weather-icon"
            visible: card.weather.icon !== ""
            y: 11; width: 64; height: 64
            source: card.weather.icon !== "" ? "assets/wx-" + card.weather.icon + ".png" : ""
        }
        T {
            objectName: "weather-temp"
            x: 70; y: 0; height: 46
            text: card.weather.temp; size: 44; wght: 200; tracking: -0.04
        }
        T {
            objectName: "weather-word"
            x: 72; y: 48; height: 18; width: 92; elide: Text.ElideRight
            text: card.weather.word; size: 13; wght: 500
        }
        // Its age in place of today's range, once it is not current.
        Mono {
            objectName: "weather-range"
            x: 72; y: 67; height: 16; size: 11; tracking: 0
            text: card.weather.age !== "" ? card.weather.age
                : [card.weather.high !== "" ? "H " + card.weather.high : "", card.weather.low !== "" ? "L " + card.weather.low : ""].filter(function(p) { return p !== "" }).join(" ")
            color: card.weather.age !== "" ? Tokens.amber : Tokens.textMuted
        }
    }
    Rectangle { visible: card.forecast; x: 180; y: 16; width: 1; height: parent.height - 32; color: Tokens.border }
    Repeater {
        model: card.weather.days
        delegate: Item {
            id: day
            required property var modelData
            required property int index
            objectName: "weather-day-" + index
            readonly property string said: [modelData.label, modelData.icon, modelData.high, modelData.low].join(" ")
            x: 182 + index * width; width: 58; height: card.height
            Mono { anchors.horizontalCenter: parent.horizontalCenter; y: card.tall ? 14 : 9; height: 14; size: 11; tracking: 0.08; text: day.modelData.label; color: Tokens.textMuted }
            Image {
                anchors.horizontalCenter: parent.horizontalCenter; y: card.tall ? 36 : 28; width: 32; height: 32
                visible: day.modelData.icon !== ""
                source: day.modelData.icon !== "" ? "assets/wx-" + day.modelData.icon + "-small.png" : ""
            }
            Grid {
                objectName: "weather-day-range"
                anchors.horizontalCenter: parent.horizontalCenter; y: card.tall ? 78 : 67
                columns: card.tall ? 1 : 2; columnSpacing: 5; rowSpacing: 2
                horizontalItemAlignment: Grid.AlignHCenter
                T { height: 20; text: day.modelData.high; size: card.tall ? 17 : 13; wght: 500 }
                T { height: 20; text: day.modelData.low; size: card.tall ? 15 : 13; color: Tokens.textMuted }
            }
        }
    }
}
