import QtQuick
import "."
import "../../system"
// The recipes sent to this tablet: the open one, its ingredients to tick off and its steps with the current one
// large; or the list of all of them. Opened from Home's key or by one that arrives; there is no page name for it
// below.
Item {
    id: page
    property var recipes        // RecipesPresenter
    property var link           // ConnectionPresenter
    readonly property bool reading: recipes.openId !== ""
    readonly property bool cooking: recipes.view === "steps"

    component Tap: MouseArea { onPressed: page.recipes.used() }

    // ---- one recipe ---------------------------------------------------------------------------------------------
    Item {
        objectName: "recipe-back"
        visible: page.reading
        x: 58; y: 9; width: 130; height: 48
        T { x: 6; anchors.verticalCenter: parent.verticalCenter; anchors.verticalCenterOffset: -2; text: "‹"; size: 24; wght: 400; color: Tokens.textMuted }
        T { x: 22; anchors.verticalCenter: parent.verticalCenter; text: "All recipes"; size: 14; color: Tokens.textMuted }
        Tap { anchors.fill: parent; onClicked: page.recipes.close() }
    }
    T {
        id: title
        objectName: "recipe-title"
        visible: page.reading
        x: 20; y: 60; width: 360
        text: page.recipes.title; size: 25; wght: 400; tracking: -0.02
        wrapMode: Text.Wrap; maximumLineCount: 2; elide: Text.ElideRight; lineHeight: 30; lineHeightMode: Text.FixedHeight
    }
    T {
        id: meta
        objectName: "recipe-meta"
        visible: page.reading && text !== ""
        x: 20; y: title.y + title.height + 4; height: visible ? 20 : 0
        text: page.recipes.meta; size: 14; color: Tokens.textMuted
    }
    Rectangle {
        id: seg
        visible: page.reading
        x: 20; y: meta.y + meta.height + 8; width: 360; height: 48; radius: 24; color: "#E9EBF0"
        Repeater {
            model: [{ id: "ingredients", label: "Ingredients" }, { id: "steps", label: "Steps" }]
            delegate: Rectangle {
                required property var modelData
                required property int index
                readonly property bool on: page.recipes.view === modelData.id
                objectName: "recipe-" + modelData.id
                x: 4 + index * 176; y: 4; width: 176; height: 40; radius: 20
                color: on ? Tokens.dark : "transparent"
                T { anchors.centerIn: parent; text: parent.modelData.label; size: 16; wght: parent.on ? 600 : 500; color: parent.on ? "#FFFFFF" : Tokens.textMuted }
                Tap { anchors.fill: parent; anchors.margins: -4; onClicked: page.recipes.show(parent.modelData.id) }
            }
        }
    }
    readonly property real listTop: seg.y + seg.height + 8
    T {
        objectName: "recipe-waiting"
        visible: page.reading && text !== ""
        x: 20; y: page.listTop + 24; width: 360; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap
        size: 17; color: Tokens.textMuted
        text: page.recipes.waiting !== "" ? page.recipes.waiting : !page.cooking && page.recipes.ingredients.length === 0 ? "No ingredients came with this recipe."
            : page.cooking && page.recipes.steps.length === 0 ? "No steps came with this recipe." : ""
    }
    ListView {
        id: things
        objectName: "recipe-ingredient-list"
        visible: page.reading && !page.cooking
        x: 20; y: page.listTop; width: 360; height: page.height - y; clip: true
        boundsBehavior: Flickable.StopAtBounds
        model: page.recipes.ingredients
        onMovementStarted: page.recipes.used()
        footer: Item { width: 1; height: 16 }
        delegate: Item {
            id: thing
            required property string modelData
            required property int index
            readonly property bool heads: page.recipes.heading(modelData)
            readonly property bool got: page.recipes.mark.got[index] === true
            objectName: "ingredient-" + index
            width: 360; height: Math.max(heads ? 44 : 50, words.height + 22)
            Rectangle {
                visible: !thing.heads
                anchors.verticalCenter: parent.verticalCenter; width: 24; height: 24; radius: 12
                color: thing.got ? Tokens.dark : Tokens.surface; border.width: thing.got ? 0 : 1.5; border.color: Tokens.borderStrong
                // A check mark in two strokes: the pack's fonts have none.
                Item {
                    visible: thing.got; anchors.centerIn: parent; width: 12; height: 9; rotation: -45
                    Rectangle { x: 0; y: 0; width: 2; height: 6; color: "#FFFFFF" }
                    Rectangle { x: 0; y: 5; width: 11; height: 2; color: "#FFFFFF" }
                }
            }
            T {
                id: words
                x: thing.heads ? 0 : 38; width: 360 - x
                anchors.verticalCenter: parent.verticalCenter
                text: thing.modelData; wrapMode: Text.Wrap; size: thing.heads ? 15 : 18; wght: thing.heads ? 700 : 500
                color: thing.heads ? Tokens.accent2 : thing.got ? Tokens.textSubtle : Tokens.text
            }
            Rectangle { y: parent.height - 1; width: 360; height: 1; color: Tokens.border }
            Tap { anchors.fill: parent; enabled: !thing.heads; onClicked: page.recipes.tick(thing.index) }
        }
    }
    ListView {
        id: ways
        objectName: "recipe-step-list"
        visible: page.reading && page.cooking
        x: 20; y: page.listTop; width: 360; height: nextKey.y - 8 - y; clip: true
        boundsBehavior: Flickable.StopAtBounds
        model: page.recipes.steps
        onMovementStarted: page.recipes.used()
        // The current step at the top: a step in place is easier to find again than one that moves.
        function settle() { if (visible && count > 0) { forceLayout(); positionViewAtIndex(page.recipes.step, ListView.Beginning) } }
        readonly property string at: page.recipes.openId + " " + page.recipes.step + " " + count
        onAtChanged: Qt.callLater(settle)
        onVisibleChanged: if (visible) Qt.callLater(settle)
        delegate: Rectangle {
            id: way
            required property string modelData
            required property int index
            readonly property bool now: index === page.recipes.step
            objectName: "step-" + index
            width: 360; height: said.height + 28; radius: 18
            color: now ? Tokens.surface : "transparent"; border.width: now ? 1 : 0; border.color: Tokens.border
            T {
                x: 14; y: 14; width: 28; height: way.now ? 30 : 23
                text: way.index + 1; size: way.now ? 18 : 15; wght: 600; color: way.now ? Tokens.accent : Tokens.textSubtle
            }
            T {
                id: said
                x: 44; y: 14; width: 302; verticalAlignment: Text.AlignTop
                text: way.modelData; wrapMode: Text.Wrap; size: way.now ? 22 : 16; lineHeightMode: Text.FixedHeight; lineHeight: way.now ? 30 : 23
                color: way.now ? Tokens.text : way.index < page.recipes.step ? Tokens.textSubtle : Tokens.textMuted
            }
            Tap { anchors.fill: parent; onClicked: page.recipes.to(way.index) }
        }
    }
    Rectangle {
        id: nextKey
        objectName: "recipe-next"
        visible: page.reading && page.cooking && page.recipes.steps.length > 0
        x: 20; y: page.height - 64; width: 360; height: 54; radius: 27
        color: nextTap.pressed ? "#33353D" : Tokens.dark
        T { anchors.centerIn: parent; text: page.recipes.lastStep ? "Done" : "Next step"; size: 18; wght: 600; color: "#FFFFFF" }
        Tap { id: nextTap; anchors.fill: parent; onClicked: page.recipes.next() }
    }

    // ---- all of them ----------------------------------------------------------------------------------------------
    T { visible: !page.reading; x: 20; y: 58; height: 40; text: "Recipes"; size: 28; wght: 300; tracking: -0.02 }
    T {
        objectName: "recipes-empty"
        visible: !page.reading && page.recipes.rows.length === 0
        x: 20; y: 128; width: 360; wrapMode: Text.Wrap; size: 17; color: Tokens.textMuted; verticalAlignment: Text.AlignTop
        text: page.recipes.address !== "" ? "None yet. On your computer, open " + page.recipes.address + " and send one."
                                           : "None yet. On your computer, open the recipes page and send one."
    }
    ListView {
        objectName: "recipes-list"
        visible: !page.reading
        x: 20; y: 108; width: 360; height: page.height - y; clip: true; spacing: 10
        boundsBehavior: Flickable.StopAtBounds
        model: page.recipes.rows
        onMovementStarted: page.recipes.used()
        footer: Item { width: 1; height: 16 }
        delegate: Rectangle {
            id: card
            required property var modelData
            readonly property bool asked: page.recipes.asking === modelData.id
            objectName: "recipe-row-" + modelData.id
            width: 360; height: 76; radius: 18
            color: Tokens.surface; border.width: 1; border.color: Tokens.border
            T { x: 18; y: 14; width: card.asked ? 150 : 324; height: 24; text: card.modelData.name; size: 18; elide: Text.ElideRight }
            T { x: 18; y: 40; width: card.asked ? 150 : 324; height: 20; text: card.asked ? "Remove it?" : page.recipes.about(card.modelData); size: 13; color: Tokens.textMuted; elide: Text.ElideRight }
            // Held: the row fills, then asks.
            Rectangle { x: 18; y: 68; height: 2; radius: 1; width: 324 * holding.progress; color: Tokens.accent }
            HoldArea {
                id: holding
                anchors.fill: parent; enabled: !card.asked; holdable: page.recipes.usable
                onPressed: page.recipes.used()
                onTapped: page.recipes.open(card.modelData.id)
                onHeld: page.recipes.hold(card.modelData.id)
            }
            Repeater {
                model: card.asked ? [{ id: "keep", label: "Keep" }, { id: "remove", label: "Remove" }] : []
                delegate: Rectangle {
                    required property var modelData
                    required property int index
                    objectName: "recipe-" + modelData.id
                    x: 176 + index * 86; y: 14; width: 80 + index * 6; height: 48; radius: 24
                    color: index === 1 ? Tokens.dark : "#E9EBF0"
                    T { anchors.centerIn: parent; text: parent.modelData.label; size: 15; wght: 600; color: parent.index === 1 ? "#FFFFFF" : Tokens.text }
                    MouseArea { anchors.fill: parent; onClicked: parent.index === 1 ? page.recipes.remove() : page.recipes.keep() }
                }
            }
        }
    }
}
