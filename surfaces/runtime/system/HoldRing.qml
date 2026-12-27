import QtQuick
// The ring that fills around a held key: a faint track and an arc from the top, clockwise,
// as far as `progress`. Drawn only while a finger holds the key.
Canvas {
    id: ring
    property real progress: 0
    property color color: "#D4377A"
    property color track: "#E3E5EB"
    property real line: 3
    visible: progress > 0
    onProgressChanged: requestPaint()
    onColorChanged: requestPaint()
    onPaint: {
        var c = getContext("2d"), r = Math.min(width, height) / 2 - line / 2
        c.reset(); c.lineWidth = line; c.lineCap = "round"
        c.strokeStyle = track; c.beginPath(); c.arc(width / 2, height / 2, r, 0, 2 * Math.PI); c.stroke()
        if (progress <= 0) return
        c.strokeStyle = color; c.beginPath(); c.arc(width / 2, height / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, progress)); c.stroke()
    }
}
