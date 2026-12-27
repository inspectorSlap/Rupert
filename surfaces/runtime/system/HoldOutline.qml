import QtQuick
// The outline that fills round a held scene tile (the family room and bedroom tiles): from
// the top left, clockwise, as far as `progress`. Drawn only while a finger holds the tile.
Canvas {
    id: line
    property real progress: 0
    property real radius: 18
    property color color: "#E0558F"
    property real thickness: 2
    visible: progress > 0
    onProgressChanged: requestPaint()
    onPaint: {
        var c = getContext("2d"), t = thickness / 2, w = width - thickness, h = height - thickness, r = Math.min(radius, w / 2, h / 2)
        c.reset()
        if (progress <= 0) return
        var length = 2 * (w + h - 4 * r) + 2 * Math.PI * r
        c.lineWidth = thickness; c.strokeStyle = color; c.lineCap = "round"
        c.setLineDash([length * Math.min(1, progress) / thickness, length / thickness])
        c.beginPath()
        c.moveTo(t + r, t)
        c.lineTo(t + w - r, t); c.arcTo(t + w, t, t + w, t + r, r)
        c.lineTo(t + w, t + h - r); c.arcTo(t + w, t + h, t + w - r, t + h, r)
        c.lineTo(t + r, t + h); c.arcTo(t, t + h, t, t + h - r, r)
        c.lineTo(t, t + r); c.arcTo(t, t, t + r, t, r)
        c.stroke()
    }
}
