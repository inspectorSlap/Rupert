import QtQuick
import "."
import "../../presenters"
import "../../system/frame"
// Rupert.Home: the household's tablet: the groceries, and every room's lights with its TV's off; the home's inventory
// later. The shell, the wake screen, settings and the doorbell are every surface's (system/frame/SurfaceFrame.qml).
// Home leads to the pages, and each page leads back.
SurfaceFrame {
    id: root
    theme: Tokens
    assets: Qt.resolvedUrl("assets/")
    backdrop: Tokens.bg
    surfaceName: "RUPERT.HOME"
    caps: abilities
    tabs: []
    defaultTab: "home"
    navTop: 640; navLine: "transparent"
    badge.liveColor: Tokens.teal; badge.tracking: 0.04
    markShown: root.doorbell.bannerShown            // the wordmark makes room for the pill
    sheetMargin: Tokens.margin
    // The scene-save sheet in the tablet's light or dark look.
    saveCard: Tokens.surface; saveEdge: Tokens.line; saveYes: Tokens.accent; saveYesText: Tokens.inkOnAccent
    saveEyebrow: Tokens.rose; saveLine: Tokens.line
    saveVeil: Tokens.light ? Qt.rgba(0.07, 0.07, 0.09, 0.38) : Qt.rgba(0, 0, 0, 0.55)
    idleScreen: Component { RestScreen { clock: root.clock; shop: groceries; house: everywhere; outside: root.weather } }
    wakeScreen: Component { WakeScreen { clock: root.clock } }

    Capabilities { id: abilities }
    GroceriesPresenter { id: groceries; clock: root.clock }
    HousePresenter { id: everywhere; link: root.connection.state }
    readonly property alias shop: groceries
    readonly property alias house: everywhere
    readonly property string openedPage: tab
    property string roomId: ""
    property string item: ""
    readonly property var shopping: ["groceries", "add", "schedule", "orders", "order"]
    function go(page) {
        settingsOpen = false; item = ""
        groceries.hold(shopping.indexOf(page) >= 0)
        if (tab === "order" && page !== "order") groceries.closeOrder()
        if (tab === "add" && page !== "add") addPage.end()
        tab = page
        if (page === "add") addPage.begin()
    }
    // Back to Home after a rest, so the next person starts there.
    Connections { target: root.power; function onCoveredChanged() { if (root.power.covered) root.item = "" } }
    Timer { running: root.power.covered && root.tab !== "home"; interval: 300000; onTriggered: root.go("home") }

    Wordmark { objectName: "wordmark"; parent: root; z: 6; visible: !root.doorbell.bannerShown }
    HomePage { objectName: "home"; anchors.fill: parent; visible: root.tab === "home"; shop: groceries; house: everywhere; clock: root.clock; outside: root.weather; onOpened: (page) => root.go(page) }
    GroceriesPage { id: groceriesPage; objectName: "groceries"; anchors.fill: parent; visible: root.tab === "groceries"; shop: groceries; link: root.connection; onBack: root.go("home"); onOpened: (id) => root.item = id; onAdding: root.go("add"); onWent: (page) => root.go(page) }
    SchedulePage { objectName: "schedule-page"; anchors.fill: parent; visible: root.tab === "schedule"; shop: groceries; onBack: root.go("groceries"); onOpened: (page) => root.go(page) }
    OrdersPage { objectName: "orders-page"; anchors.fill: parent; visible: root.tab === "orders"; shop: groceries; onBack: root.go("groceries"); onOpened: (page) => root.go(page); onPicked: (id) => { groceries.openOrder(id); root.go("order") } }
    OrderPage { objectName: "order-page"; anchors.fill: parent; visible: root.tab === "order"; shop: groceries; onBack: root.go("orders"); onOpened: (page) => root.go(page) }
    AddPage { id: addPage; objectName: "add"; anchors.fill: parent; visible: root.tab === "add"; shop: groceries; onBack: root.go("groceries") }
    HousePage { objectName: "house"; anchors.fill: parent; visible: root.tab === "house"; house: everywhere; link: root.connection; sheet: root.saveSheet; onBack: root.go("home"); onOpened: (id) => { root.roomId = id; root.go("room") } }
    RoomPage { objectName: "room"; anchors.fill: parent; visible: root.tab === "room"; house: everywhere; roomId: root.roomId; onBack: root.go("house"); sheet: root.saveSheet; caps: abilities }
    ItemSheet { objectName: "sheet"; parent: root; z: 7; anchors.fill: parent; visible: root.item !== "" && x_ !== null; shop: groceries; item: root.item; onDone: root.item = "" }
}
