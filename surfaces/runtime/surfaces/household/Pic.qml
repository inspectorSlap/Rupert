import QtQuick
import "."
// An icon in a tone of the look that is on (assets/generate.py).
Image {
    property string name: ""
    property string tone: "text"
    property real size: 24
    width: size; height: size
    source: name === "" ? "" : Qt.resolvedUrl("assets/" + name + "-" + tone + (Tokens.light ? "-light" : "") + ".png")
}
