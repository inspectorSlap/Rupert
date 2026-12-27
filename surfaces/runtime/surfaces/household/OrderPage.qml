import QtQuick
import "."
// One past order. Its + and − are the next shop's.
Item {
    id: page
    property var shop
    signal back()
    signal opened(string page)
    readonly property var order: shop.opened
    Head { title: page.order !== null ? page.shop.longWords(page.order.day) : ""; sub: page.order !== null ? [page.shop.many(page.order.count), page.shop.cost(page.order)].filter(function(w) { return w }).join(", ") : ""; onBack: page.back() }
    ListView {
        objectName: "order-items"
        x: 20; y: 112; width: 360; height: 464; clip: true; boundsBehavior: Flickable.StopAtBounds; cacheBuffer: 300
        model: page.shop.bought
        delegate: ProductRow {
            id: one
            required property var modelData
            required property int index
            objectName: "bought-" + index
            shop: page.shop; entry: modelData; touchable: false; tag: "bought-" + index
            thing: { page.shop.things; return page.shop.known(modelData.product, modelData.name) }
            detail: page.shop.paid(modelData)
            remark: thing !== null && thing.on ? [thing.coming ? "Adding" : "On the next shop", "accent"] : ["", "muted"]
            onWanted: page.shop.add(modelData.product, modelData.name)
        }
        footer: Item { width: 360; height: 44 }
    }
    T { objectName: "order-waits"; visible: page.shop.bought.length === 0; x: 40; y: 260; width: 320; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap; text: !page.shop.usable ? "Not connected to home." : page.shop.orderHere ? "This order is not here any more." : "Getting it"; size: 17; color: Tokens.textMuted }
    ShopTabs { here: "orders"; first: page.shop.carted ? "List" : "Next shop"; onOpened: (to) => page.opened(to) }
    Said { y: 512; shop: page.shop }
}
