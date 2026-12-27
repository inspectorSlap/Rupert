import QtQuick
import "."
import "../../system"
// Add something: what the house has bought or looked up before shows as it is typed, with its brand
// and size; the store is searched when asked; ADD puts the words themselves on the list.
Item {
    id: page
    property var shop
    signal back()
    readonly property string typed: keys.text
    function begin() { keys.text = ""; keys.page = "letters"; keys.shift = false; keys.open = true; shop.typed = "" }
    function put(text) { var words = text.replace(/\s+/g, " ").trim(); if (page.shop.add("", words)) { if (page.shop.said === "") page.shop.say(words + " is on the next shop"); keys.text = "" } }
    function end() { shop.typed = "" }
    Head { title: "Add something"; name: "add-back"; onBack: page.back() }
    Tap {
        x: 20; y: 108; width: 360; height: 54; radius: 27; says: "What to add"; onTapped: keys.open = true
        Rectangle { anchors.fill: parent; radius: 27; color: Tokens.light ? Tokens.surface : "transparent"; border.width: 1; border.color: Tokens.fade(Tokens.accent, 0.6) }
        Item {
            x: 20; width: 320; height: 54; clip: true
            T { id: line; objectName: "add-line"; x: Math.min(0, 314 - implicitWidth); height: 54; text: keys.text; size: 19 }
            Rectangle { x: line.x + line.implicitWidth + 2; y: 15; width: 2; height: 24; color: Tokens.accent }
            T { visible: keys.text === ""; x: 8; height: 54; text: "A product, or anything else"; size: 17; color: Tokens.textMuted }
        }
    }
    ListView {
        id: results
        objectName: "found"
        x: 20; y: 170; width: 360; height: (keys.open ? 340 : 592) - 170; clip: true; boundsBehavior: Flickable.StopAtBounds
        model: page.shop.found
        onMovementStarted: keys.open = false
        delegate: ProductRow {
            id: one
            required property var modelData
            objectName: "found-" + modelData.product
            shop: page.shop; entry: modelData; touchable: false; tag: modelData.product
            thing: { page.shop.things; return page.shop.known(modelData.product, modelData.name) }
            remark: thing !== null && thing.on ? [thing.coming ? "Adding" : "On the next shop", "accent"] : page.shop.onSale(modelData) ? [page.shop.saleWords(modelData), "teal"] : ["", "muted"]
            onWanted: page.shop.add(modelData.product, modelData.name)
        }
        // The store: one search, asked for here, up to a minute. After it, the words themselves: the store's list leaves
        // brands out, so a search can find nothing that is there.
        footer: Item {
            width: 360; height: page.typed.trim().length < 2 ? 0 : asWritten.visible ? 132 : 70; visible: height > 0
            Tap {
                id: look
                objectName: "look-at-store"
                y: 8; width: 360; height: 54; radius: 16
                enabled: page.shop.usable && page.shop.finding !== "looking" && page.shop.finding !== "done"
                says: storeWords.text; onTapped: if (page.shop.lookAtStore()) keys.open = false
                Rectangle { anchors.fill: parent; radius: 16; color: Tokens.fade(Tokens.text, look.pressed ? 0.14 : 0.06) }
                Pic { x: 16; y: 16; name: "search"; tone: "accent"; size: 22 }
                T {
                    id: storeWords
                    objectName: "store-words"
                    x: 50; width: 296; height: 54; elide: Text.ElideRight; size: 15; color: look.enabled ? Tokens.text : Tokens.textMuted
                    text: page.shop.finding === "looking" ? "Looking at the store, up to a minute" : page.shop.finding === "done" ? (page.shop.found.length > 0 ? "That is all the store has" : "The store has nothing like it")
                        : page.shop.finding === "failed" ? "The store did not answer. Try again" : "Look at the store"
                }
            }
            Tap {
                id: asWritten
                objectName: "add-as-written"
                visible: page.shop.finding === "done" || page.shop.finding === "failed"
                y: 70; width: 360; height: 54; radius: 16; enabled: page.shop.usable
                says: writtenWords.text; onTapped: page.put(page.typed)
                Rectangle { anchors.fill: parent; radius: 16; color: Tokens.fade(Tokens.text, asWritten.pressed ? 0.14 : 0.06) }
                Pic { x: 16; y: 16; name: "plus"; tone: "accent"; size: 22 }
                T { id: writtenWords; objectName: "written-words"; x: 50; width: 296; height: 54; elide: Text.ElideRight; size: 15; text: "Add “" + page.typed.replace(/\s+/g, " ").trim() + "” as written" }
            }
        }
    }
    Said { y: keys.open ? 276 : 528; shop: page.shop; z: 2 }
    TvKeyboard {
        id: keys
        objectName: "add-keyboard"
        mode: "find"; findWord: "ADD"; findLeast: 1; most: 80; rest: 48
        theme: Tokens; sheet: Tokens.light ? "#FFFFFF" : "#101117"
        online: page.shop.usable
        onTextChanged: page.shop.typed = text
        onFind: (text) => page.put(text)
        onHideRequested: open = false
        onRaiseRequested: open = true
    }
}
