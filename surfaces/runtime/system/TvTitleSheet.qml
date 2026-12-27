import QtQuick
import "frame"
import "TvApps.js" as TvApps
// The title sheet, one file for every surface (tv-titles-v1): what a result is, and one row per
// household service that has it, each saying what a tap does on this room's TV. Placed by the
// frame over the Search page, down to the navigation (a page name is a way out too); closes on
// its ✕, on a tap outside it, when the panel dims, when the page is left and when a service is
// tapped.
//
// Every row opens its app; the offer's own `link` says whether at the title. A row that can only
// open the app has a small amber dot at its right, and the others say nothing. A title in a library
// server carries that server's name, and under it its `tags` (resolution, source, bit rate: what
// tells two servers' copies apart); other rows have nothing under the name. A tap sends one open,
// once, and the surface moves to the TV page. With the link down the rows are dimmed and send
// nothing. The TV's on / off label holds nothing back: the tap goes to the gateway, which asks the
// TV itself (the TV page's card says TV IS OFF if it is). While the gateway holds opens after one
// it could not confirm, the hold notice (TvTitleHold.qml) sits above the rows, which are dimmed and
// send nothing.
//
// The description: up to three lines; when the text is longer, MORE shows all of it and LESS folds
// it again. The picture, the title and the close mark stay put; what is under them (the
// description, the notice, the rows) scrolls when it is taller than the sheet, with a slim mark at
// the right. Titles and descriptions come from an outside catalogue: plain text, bounded by the
// runtime.
Item {
    id: sheet
    property var theme             // the pack's Tokens
    property var titles            // TvTitlesPresenter; titles.sheet is the title shown
    property string tvName: ""     // "BEDROOM TV"
    property color panel: theme && theme.icons === "dark" ? "#FFFFFF" : "#121016"
    property int margin: 22
    property real rise: 64         // where the sheet begins, under the pack's top bar

    readonly property var title: titles.sheet !== null ? titles.sheet : ({ title: "", year: null, kind: "", description: "", thumb: null, offers: [] })
    readonly property var offers: title.offers ? title.offers : []
    readonly property bool dark: !(theme && theme.icons === "dark")
    readonly property bool sendable: titles.usable && !titles.held && titles.opening === null
    readonly property real inner: width - 2 * margin
    clip: true
    // The description, unfolded by MORE. A new title starts folded.
    property bool expanded: false
    readonly property int foldedLines: 3
    onTitleChanged: expanded = false
    onExpandedChanged: if (!expanded) scroll.contentY = 0

    component Label: FrameMono { theme: sheet.theme; tracking: 0.12 }
    component Words: FrameText { theme: sheet.theme }

    // The page behind is dimmed; a tap on it closes the sheet and reaches nothing.
    Rectangle { anchors.fill: parent; color: sheet.dark ? Qt.rgba(0, 0, 0, 0.52) : Qt.rgba(17 / 255, 18 / 255, 23 / 255, 0.28) }
    MouseArea { objectName: "sheet-away"; anchors.fill: parent; preventStealing: true; onClicked: sheet.titles.hide() }

    Rectangle {
        id: body
        objectName: "sheet-body"
        y: sheet.rise; width: sheet.width; height: sheet.height - sheet.rise + 24; radius: 22
        color: sheet.panel
        border.width: 1; border.color: sheet.dark ? sheet.theme.fade(sheet.theme.accent, 0.28) : sheet.theme.fade(sheet.theme.text, 0.12)
        MouseArea { anchors.fill: parent }           // the sheet itself is not "outside"
        Rectangle { x: (parent.width - 36) / 2; y: 6; width: 36; height: 4; radius: 2; color: sheet.theme.fade(sheet.theme.text, 0.22) }

        Item {
            id: closeKey
            objectName: "sheet-close"
            x: sheet.width - sheet.margin - 38; y: 14; width: 48; height: 48
            activeFocusOnTab: true
            Accessible.role: Accessible.Button; Accessible.name: "Close"
            Keys.onSpacePressed: sheet.titles.hide()
            Keys.onReturnPressed: sheet.titles.hide()
            Rectangle {
                anchors.fill: parent; anchors.margins: 2; radius: 22
                color: closeArea.pressed ? sheet.theme.fade(sheet.theme.text, 0.10) : "transparent"
                border.width: 1; border.color: sheet.theme.fade(sheet.theme.text, 0.14)
            }
            Image { anchors.centerIn: parent; width: 16; height: 16; source: "assets/close" + (sheet.dark ? "" : "-dark") + ".png"; opacity: 0.7 }
            Rectangle {
                visible: closeKey.activeFocus
                anchors.fill: parent; anchors.margins: -1; radius: 25
                color: "transparent"; border.width: 2; border.color: sheet.theme.accent
            }
            MouseArea { id: closeArea; anchors.fill: parent; onClicked: sheet.titles.hide() }
        }

        TvTitleArt {
            objectName: "sheet-art"
            x: sheet.margin; y: 24; width: 80; height: 120; radius: 9
            theme: sheet.theme; titles: sheet.titles
            thumb: sheet.title.thumb; service: sheet.offers.length > 0 ? sheet.offers[0].service : ""; markSize: 48
        }
        Words {
            id: name
            objectName: "sheet-title"
            x: sheet.margin + 96; y: 26; width: sheet.inner - 96 - 44; height: Math.min(implicitHeight, 56)
            text: sheet.title.title; size: 22; wght: 300; tracking: -0.01
            wrapMode: Text.WordWrap; maximumLineCount: 2; elide: Text.ElideRight; verticalAlignment: Text.AlignTop
            lineHeightMode: Text.FixedHeight; lineHeight: 27
        }
        Label {
            objectName: "sheet-meta"
            x: sheet.margin + 96; y: name.y + name.height + 10; height: 14; size: 9
            text: sheet.titles.meta(sheet.title)
        }
        // Under the picture and the title: the description, the hold notice and the service rows.
        // Each is placed by what is above it; together they scroll when taller than the sheet.
        Flickable {
            id: scroll
            objectName: "sheet-scroll"
            y: 150; width: sheet.width; height: Math.max(0, sheet.height - sheet.rise - y)
            contentWidth: width; contentHeight: rows.y + sheet.offers.length * 70 + 6
            clip: true
            flickableDirection: Flickable.VerticalFlick
            boundsBehavior: Flickable.StopAtBounds
            interactive: contentHeight > height

            // The description: three lines, or all of it. The whole block is the control.
            Item {
                id: about
                objectName: "sheet-about"
                readonly property bool foldable: sheet.expanded || description.truncated
                visible: description.text !== ""
                x: sheet.margin; y: 8; width: sheet.inner
                height: visible ? description.height + (foldable ? 44 : 0) + 12 : 0
                Words {
                    id: description
                    objectName: "sheet-description"
                    width: parent.width
                    text: sheet.title.description ? sheet.title.description : ""; size: 13; wght: 400
                    color: sheet.theme.fade(sheet.theme.text, 0.78)
                    wrapMode: Text.WordWrap; verticalAlignment: Text.AlignTop
                    lineHeightMode: Text.FixedHeight; lineHeight: 19
                    maximumLineCount: sheet.expanded ? 1000 : sheet.foldedLines; elide: Text.ElideRight
                }
                Rectangle {
                    id: fold
                    objectName: "sheet-more"
                    visible: about.foldable
                    x: parent.width - width; y: description.height + 6; width: 76; height: 32; radius: 16
                    color: foldArea.pressed ? sheet.theme.fade(sheet.theme.accent, 0.14) : "transparent"
                    border.width: 1; border.color: sheet.theme.fade(sheet.theme.text, 0.22)
                    activeFocusOnTab: visible
                    Accessible.role: Accessible.Button; Accessible.name: sheet.expanded ? "Less of the description" : "More of the description"
                    Keys.onSpacePressed: sheet.expanded = !sheet.expanded
                    Keys.onReturnPressed: sheet.expanded = !sheet.expanded
                    Label { objectName: "sheet-more-word"; anchors.centerIn: parent; text: sheet.expanded ? "LESS" : "MORE"; size: 10; color: sheet.theme.text }
                    Rectangle {
                        visible: fold.activeFocus
                        anchors.fill: parent; anchors.margins: -3; radius: fold.radius + 3
                        color: "transparent"; border.width: 2; border.color: sheet.theme.accent
                    }
                }
                // A finger's worth: the text and the word under it.
                MouseArea {
                    id: foldArea
                    objectName: "sheet-more-area"
                    anchors.fill: parent; enabled: about.foldable
                    onClicked: sheet.expanded = !sheet.expanded
                }
            }
            // The gateway holds opens: what happened and the way out, above the rows it holds.
            Loader {
                id: holdNotice
                objectName: "sheet-hold"
                x: sheet.margin; y: about.y + about.height; width: sheet.inner; height: active ? 100 : 0
                active: sheet.titles.held
                opacity: sheet.titles.usable ? 1 : 0.5
                sourceComponent: TvTitleHold { theme: sheet.theme; titles: sheet.titles; tag: "sheet-hold"; width: sheet.inner }
            }
            Label {
                id: openOn
                objectName: "sheet-open-on"
                x: sheet.margin + 2; y: holdNotice.y + holdNotice.height; height: 14; size: 9
                text: "OPEN ON " + (sheet.tvName !== "" ? sheet.tvName : "TV"); color: sheet.theme.accent2
            }

            // One row per household service that has it, in the household's order (at most four).
            Item {
                id: rows
                x: sheet.margin; y: openOn.y + 22; width: sheet.inner
                Repeater {
                    model: sheet.offers
                    delegate: Rectangle {
                        id: offer
                        required property var modelData
                        required property int index
                        readonly property var look: TvApps.app(modelData.service)
                        readonly property bool linked: modelData.link === true
                        objectName: "offer-" + index
                        y: index * 70; width: sheet.inner; height: 64; radius: 18
                        color: offerArea.pressed ? sheet.theme.fade(sheet.theme.accent, 0.10) : sheet.theme.fade(sheet.theme.text, 0.04)
                        border.width: 1; border.color: offerArea.pressed ? sheet.theme.fade(sheet.theme.accent, 0.70) : sheet.theme.fade(sheet.theme.text, 0.12)
                        opacity: sheet.titles.usable && !sheet.titles.held ? 1 : 0.5
                        activeFocusOnTab: true
                        Accessible.role: Accessible.Button; Accessible.name: service.text + (tags.text !== "" ? ", " + tags.text : "") + (offer.linked ? "" : ", opens the app only")
                        Keys.onSpacePressed: if (sheet.sendable) sheet.titles.openOffer(index)
                        Keys.onReturnPressed: if (sheet.sendable) sheet.titles.openOffer(index)
                        Rectangle {
                            objectName: "offer-mark-" + offer.index
                            x: 9; y: 10; width: 44; height: 44; radius: 12
                            color: offer.look.bg
                            border.width: 1; border.color: sheet.theme.fade(sheet.theme.text, 0.12)
                            Words { anchors.centerIn: parent; text: offer.look.mark; size: offer.look.size; wght: 700; color: offer.look.ink }
                        }
                        Words {
                            id: service
                            objectName: "offer-name-" + offer.index
                            x: 66; y: tags.text !== "" ? 9 : 21; width: offer.width - 66 - 56; height: 22
                            // A title in a library server carries that server's name.
                            text: offer.look.name + (offer.modelData.label ? " · " + offer.modelData.label : ""); size: 16; wght: 500; elide: Text.ElideRight
                        }
                        Label {
                            id: tags
                            objectName: "offer-tags-" + offer.index
                            visible: text !== ""
                            x: 66; y: 36; width: offer.width - 66 - 56; height: 14; size: 8.5; elide: Text.ElideRight
                            text: offer.modelData.tags ? String(offer.modelData.tags) : ""
                        }
                        // Opens the app, not the title.
                        Rectangle {
                            objectName: "offer-app-only-" + offer.index
                            visible: !offer.linked
                            x: offer.width - 40; y: (offer.height - height) / 2; width: 8; height: 8; radius: 4
                            color: sheet.theme.amber
                        }
                        Words { x: offer.width - 16 - width; y: 17; height: 26; text: "›"; size: 22; wght: 300; color: sheet.theme.fade(sheet.theme.text, 0.50) }
                        Rectangle {
                            visible: offer.activeFocus
                            anchors.fill: parent; anchors.margins: 3; radius: offer.radius - 3
                            color: "transparent"; border.width: 2; border.color: sheet.theme.accent
                        }
                        MouseArea { id: offerArea; anchors.fill: parent; enabled: sheet.sendable; onClicked: sheet.titles.openOffer(offer.index) }
                    }
                }
            }
        }
        // Where in it the sheet is, only when there is more than fits.
        Rectangle {
            objectName: "sheet-scroll-mark"
            readonly property real span: scroll.contentHeight - scroll.height
            visible: span > 0
            x: sheet.width - 9; width: 3; radius: 1.5
            height: Math.max(24, scroll.height * scroll.height / Math.max(1, scroll.contentHeight))
            y: scroll.y + (scroll.height - height) * Math.max(0, Math.min(1, span > 0 ? scroll.contentY / span : 0))
            color: sheet.theme.fade(sheet.theme.text, 0.34)
        }
    }
}
