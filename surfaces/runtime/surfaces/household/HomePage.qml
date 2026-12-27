import QtQuick
import "."
// Home: the day, the groceries at a glance, and the house: each room's lights are one tap from here.
Item {
    id: home
    property var shop                       // GroceriesPresenter
    property var house                      // HousePresenter
    property var clock
    property var outside                    // WeatherPresenter
    signal opened(string page)
    readonly property var long: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    readonly property var months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    T { objectName: "home-day"; x: 22; y: 60; height: 42; text: home.clock.valid ? home.long[home.clock.now.getDay()] : "Hello"; size: 34; wght: 200; tracking: -0.02 }
    T { x: 22; y: 102; height: 20; text: home.clock.valid ? home.months[home.clock.now.getMonth()] + " " + home.clock.now.getDate() + " · " + home.clock.time + " " + home.clock.meridiem : ""; size: 15; color: Tokens.textMuted }
    Column {
        objectName: "home-weather"
        visible: home.outside.present && home.outside.age === ""
        anchors.right: parent.right; anchors.rightMargin: 22; y: 62
        T { anchors.right: parent.right; height: 38; text: home.outside.temp; size: 30; wght: 200 }
        T { anchors.right: parent.right; height: 20; text: home.outside.word; size: 15; color: Tokens.textMuted }
    }

    Tap {
        id: groceries
        objectName: "home-groceries"
        x: 20; y: 138; width: 360; height: 196; radius: 20; says: (home.shop.carted ? "The list. " : "Groceries. ") + home.shop.line
        onTapped: home.opened("groceries")
        Rectangle { anchors.fill: parent; radius: 20; color: Tokens.light ? (groceries.pressed ? Tokens.fade(Tokens.accent, 0.10) : Tokens.surface) : Tokens.fade(Tokens.accent, groceries.pressed ? 0.12 : 0.06); border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.34) }
        Pic { x: 18; y: 17; name: "cart"; tone: "accent"; size: 26 }
        T { x: 54; y: 14; height: 32; text: home.shop.carted ? "The list" : "Groceries"; size: 23; wght: 300 }
        // With the Instacart cart: what is in it, how fresh that is, and Rupert's ideas.
        Column {
            objectName: "home-cart"
            visible: home.shop.carted; x: 18; y: 50; width: 324; spacing: 1
            T { objectName: "home-cart-sum"; width: 324; height: 22; elide: Text.ElideRight; text: home.shop.sum; size: 16 }
            T { objectName: "home-cart-read"; width: 324; height: 19; elide: Text.ElideRight; text: "On Instacart, " + home.shop.readWords; size: 14; color: Tokens.textMuted }
            T { objectName: "home-cart-ideas"; visible: home.shop.ideaWords !== ""; width: 324; height: 19; elide: Text.ElideRight; text: "Rupert has " + home.shop.ideaWords; size: 14; wght: 500; color: Tokens.rose }
        }
        T { objectName: "home-shop-day"; x: 18; y: home.shop.suggested !== "" ? 47 : 54; width: 324; height: 24; elide: Text.ElideRight; visible: home.shop.plan !== null && !home.shop.carted; text: "Next shop " + home.shop.longDay; size: 17 }
        T { objectName: "home-groceries-line"; visible: !home.shop.carted; x: 18; y: home.shop.plan === null ? 56 : home.shop.suggested !== "" ? 70 : 79; width: 324; height: 20; elide: Text.ElideRight; text: home.shop.line; size: 14; color: Tokens.textMuted }
        T { objectName: "home-suggestion"; visible: home.shop.suggested !== "" && !home.shop.carted; x: 18; y: 90; width: 324; height: 20; elide: Text.ElideRight; text: "Rupert suggests " + home.shop.suggested; size: 14; wght: 500; color: Tokens.rose }
        Row {
            x: 18; y: home.shop.carted ? 120 : home.shop.suggested !== "" ? 120 : 114; spacing: 9
            Repeater {
                // Those with a photo first: they say more at a glance.
                model: {
                    var all = home.shop.taken.map(function(x) { return x.picture })
                    return all.filter(function(p) { return p !== null }).concat(all.filter(function(p) { return p === null })).slice(0, 5)
                }
                Photo { required property var modelData; shop: home.shop; handle: modelData }
            }
        }
        T { visible: home.shop.plan === null && !home.shop.carted; x: 18; y: 114; width: 324; height: 58; wrapMode: Text.Wrap; text: !home.shop.present ? "" : "Rupert’s plan for the next shop shows here."; size: 15; color: Tokens.textMuted }
    }

    Rectangle {
        id: rooms
        x: 20; y: 350; width: 360; height: 272; radius: 20; color: Tokens.card; border.width: 1; border.color: Tokens.line
        Tap {
            objectName: "home-house"
            width: 360; height: 62; radius: 20; says: "Lights and TVs. " + home.house.words; onTapped: home.opened("house")
            T { x: 18; y: 8; height: 28; text: "Lights and TVs"; size: 19; wght: 400 }
            T { objectName: "home-house-line"; x: 18; y: 35; height: 18; text: home.house.words; size: 14; color: Tokens.textMuted }
            Pic { x: 324; y: 20; name: "next"; size: 20; opacity: 0.55 }
        }
        readonly property int most: home.house.rooms.length > 3 ? 6 : 3
        Grid {
            x: 14; y: 68; columns: 3; spacing: 8
            Repeater {
                model: home.house.rooms.slice(0, rooms.most)
                Tap {
                    id: room
                    required property var modelData
                    objectName: "home-room-" + modelData.roomId
                    reaches: false
                    width: 105; height: rooms.most === 3 ? 120 : 56; radius: 16
                    enabled: modelData.reachable; opacity: enabled || modelData.roomState === "pending" ? 1 : 0.5
                    says: modelData.name + " lights, " + modelData.words; onTapped: modelData.toggleRoom()
                    Rectangle { anchors.fill: parent; radius: 16; color: room.modelData.lit ? Tokens.lamp : Tokens.well; border.width: room.pressed ? 1.5 : 0; border.color: Tokens.accent }
                    Pic { visible: rooms.most === 3; x: 12; y: 13; name: "lamp"; tone: room.modelData.lit ? "lit" : "text"; opacity: room.modelData.lit ? 0.9 : 0.5 }
                    Pic { objectName: "home-tv"; visible: room.modelData.tv === "on"; anchors.right: parent.right; anchors.rightMargin: 10; y: rooms.most === 3 ? 14 : 8; name: "tv"; tone: room.modelData.lit ? "lit" : "accent"; size: rooms.most === 3 ? 22 : 16 }
                    T { x: 12; y: room.height - (rooms.most === 3 ? 78 : 48); width: 88; height: rooms.most === 3 ? 40 : 22; verticalAlignment: Text.AlignBottom; wrapMode: rooms.most === 3 ? Text.Wrap : Text.NoWrap; maximumLineCount: rooms.most === 3 ? 2 : 1; lineHeight: 0.95; elide: Text.ElideRight; text: room.modelData.name; size: 15; wght: 600; color: room.modelData.lit ? Tokens.lampInk : Tokens.text }
                    T { objectName: "home-room-words"; x: 12; y: room.height - (rooms.most === 3 ? 36 : 27); width: 90; height: 18; elide: Text.ElideRight; text: room.modelData.words; size: 13; color: room.modelData.lit ? Tokens.fade(Tokens.lampInk, 0.75) : Tokens.textMuted }
                }
            }
        }
        HouseKeys { x: 14; y: 206; width: 332; house: home.house; tag: "home" }
    }
}
