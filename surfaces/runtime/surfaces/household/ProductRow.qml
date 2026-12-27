import QtQuick
import "."
// A product on a line: its photo, its whole name, its size and price, one more thing worth knowing, and how many.
Item {
    id: row
    property var shop
    property var entry: null                // what is drawn: a thing of the shop's, or something found
    property var thing: entry               // what its number is of, or null
    property string tag: ""
    property var remark: ["", "muted"]      // [words, muted | amber | teal | accent]
    property string detail: ""             // in place of its size and price
    property bool faded: false
    property bool touchable: true
    property var choices: []                // words to act on under its remark (a change to the cart that is going, or did not go)
    signal tapped()
    signal wanted()
    signal chose(string word)
    width: 360; height: Math.max(80, words.height + 18)
    Tap { visible: row.touchable; width: row.width - many.width - 4; height: row.height; says: row.entry ? row.entry.name + ", details" : ""; onTapped: row.tapped() }
    Photo { y: (row.height - 58) / 2; shop: row.shop; handle: row.entry ? row.entry.picture : null; faded: row.faded }
    Column {
        id: words
        x: 71; anchors.verticalCenter: parent.verticalCenter; width: row.width - 71 - 10 - many.width; spacing: 1
        T { objectName: "product-name"; width: parent.width; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; text: row.entry ? row.entry.name : ""; size: 15.5; lineHeight: 0.98; opacity: row.faded ? 0.5 : 1 }
        T { objectName: "product-detail"; visible: text !== ""; width: parent.width; height: 17; elide: Text.ElideRight; text: row.detail; size: 13; color: Tokens.textMuted }
        Price { shop: row.shop; entry: row.detail === "" ? row.entry : null; sized: true; opacity: row.faded ? 0.6 : 1 }
        T { objectName: "product-remark"; width: parent.width; elide: Text.ElideRight; visible: text !== ""; text: row.remark[0]; size: 13; wrapMode: row.remark[1] === "red" ? Text.Wrap : Text.NoWrap; maximumLineCount: 2
           color: row.remark[1] === "amber" ? Tokens.amber : row.remark[1] === "accent" ? Tokens.accent : row.remark[1] === "teal" ? Tokens.teal : row.remark[1] === "red" ? Tokens.red : Tokens.textMuted }
        Row {
            visible: row.choices.length > 0; height: visible ? 40 : 0; spacing: 8; topPadding: 6
            Repeater {
                model: row.choices
                Tap {
                    id: choice
                    required property var modelData
                    objectName: "choice-" + row.tag + "-" + modelData.toLowerCase().replace(" ", "-")
                    width: label.implicitWidth + 28; height: 32; radius: 16; reaches: false; says: modelData + ", " + (row.entry ? row.entry.name : ""); onTapped: row.chose(modelData)
                    Rectangle { anchors.fill: parent; radius: 16; color: choice.pressed ? Tokens.well : "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.45) }
                    T { id: label; anchors.centerIn: parent; text: choice.modelData; size: 13; wght: 500; color: Tokens.accent }
                }
            }
        }
    }
    Step { id: many; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; shop: row.shop; entry: row.thing; tag: row.tag; name: row.entry ? row.entry.name : ""; onWanted: row.wanted() }
    Rectangle { y: row.height - 1; width: row.width; height: 1; color: Tokens.hair }
}
