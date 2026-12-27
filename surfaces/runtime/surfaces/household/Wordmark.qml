import QtQuick
import "."
Row {
    x: 22; y: 13
    Accessible.role: Accessible.StaticText; Accessible.name: "Rupert.Home"
    component Slab: Text { font.family: Tokens.mark; font.pixelSize: 30; renderType: Tokens.renderType; textFormat: Text.PlainText }
    Slab { text: "R"; color: Tokens.rose }
    Slab { text: "upert."; color: Tokens.text }
    Slab { text: "Home"; color: Tokens.accent }
}
