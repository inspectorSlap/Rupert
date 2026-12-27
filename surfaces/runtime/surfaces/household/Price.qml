import QtQuick
import "."
// A product's size and price on one line: a sale in green with the store's own price struck through beside it, an
// asterisk on a price that is not today's.
Row {
    id: price
    property var shop
    property var entry: null
    property bool sized: false
    readonly property string now: entry ? shop.price(entry) : ""
    readonly property string was: entry ? shop.before(entry) : ""
    spacing: 5; height: visible ? 17 : 0; visible: now !== "" || size.visible
    T { id: size; objectName: "product-size"; visible: price.sized && price.entry !== null && !!price.entry.size; height: 17; text: visible ? price.entry.size + (price.now !== "" ? " ·" : "") : ""; size: 13; color: Tokens.textMuted }
    T { objectName: "product-price"; height: 17; text: price.now; size: 13; wght: price.was !== "" ? 600 : 400; color: price.was !== "" ? Tokens.teal : Tokens.textMuted }
    T { objectName: "product-was"; visible: text !== ""; height: 17; text: price.was; size: 13; color: Tokens.textMuted; font.strikeout: true }
}
