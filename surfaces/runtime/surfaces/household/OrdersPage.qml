import QtQuick
import "."
// Past orders, the newest first. One opens to be bought from again.
Item {
    id: page
    property var shop
    signal back()
    signal opened(string page)
    signal picked(string order)
    Head { title: "Past orders"; sub: page.shop.orders.length > 0 ? "Tap one to buy from it again" : ""; onBack: page.back() }
    ListView {
        objectName: "orders"
        x: 20; y: 112; width: 360; height: 464; clip: true; boundsBehavior: Flickable.StopAtBounds; cacheBuffer: 300
        model: page.shop.orders
        delegate: Tap {
            id: one
            required property var modelData
            objectName: "order-" + modelData.id
            width: 360; height: modelData.pictures.length > 0 ? 138 : 70; radius: 12; reaches: false
            says: page.shop.longWords(modelData.day) + ", " + page.shop.orderLine(modelData) + ", " + page.shop.cost(modelData); onTapped: page.picked(modelData.id)
            Rectangle { visible: one.pressed; anchors.fill: parent; radius: 12; color: Tokens.well }
            T { objectName: "order-day"; y: 12; height: 24; text: page.shop.longWords(one.modelData.day); size: 17; wght: 500 }
            T { objectName: "order-cents"; anchors.right: next.left; anchors.rightMargin: 4; y: 12; height: 24; text: page.shop.cost(one.modelData); size: 16 }
            Pic { id: next; anchors.right: parent.right; y: 15; name: "next"; size: 18; opacity: 0.55 }
            T { objectName: "order-count"; y: 36; height: 20; text: page.shop.orderLine(one.modelData); size: 14; color: Tokens.textMuted }
            Row { y: 66; spacing: 10; Repeater { model: one.modelData.pictures; Photo { required property var modelData; shop: page.shop; handle: modelData } } }
            Rectangle { y: one.height - 1; width: 360; height: 1; color: Tokens.hair }
        }
        footer: Item { width: 360; height: 60; T { visible: page.shop.orders.length > 0; y: 8; height: 20; text: "Items only, without tax, tip or fees"; size: 13; color: Tokens.textMuted } }
    }
    T { objectName: "no-orders"; visible: page.shop.orders.length === 0; x: 40; y: 260; width: 320; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap; text: "No past orders here yet."; size: 17 }
    ShopTabs { here: "orders"; first: page.shop.carted ? "List" : "Next shop"; onOpened: (to) => page.opened(to) }
}
