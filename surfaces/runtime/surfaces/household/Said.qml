import QtQuick
import "."
// A moment's answer.
Rectangle {
    id: said
    property var shop
    objectName: "said"
    visible: shop.said !== ""
    x: 14; width: 372; height: 56; radius: 18; color: Tokens.light ? "#16181D" : "#23252E"
    Accessible.role: Accessible.StaticText; Accessible.name: shop.said
    T { objectName: "said-words"; x: 18; width: 336; height: 56; wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; text: said.shop.said; size: 15; color: "#F2F3F6" }
}
