import QtQuick
import "."
// Off for the whole house: every light, and every TV. The first tap asks, the second does it.
Row {
    id: keys
    property var house
    property string tag: "house"
    spacing: 8
    Key {
        objectName: keys.tag + "-lights-off"
        width: keys.house.hasTvs ? (keys.width - 8) / 2 : keys.width; sure: true; pic: "lamp"; wordSize: 15
        busy: keys.house.turningLightsOff; enabled: keys.house.usable && keys.house.lightsOn > 0
        words: busy ? "Turning off" : keys.house.lightsFlag !== "" ? keys.house.lightsFlag : keys.house.present && keys.house.usable && keys.house.lightsOn === 0 ? "Lights are off" : "All lights off"
        onDone: keys.house.lightsOff()
    }
    Key {
        objectName: keys.tag + "-tvs-off"
        visible: keys.house.hasTvs; width: (keys.width - 8) / 2; sure: true; pic: "tv"; wordSize: 15
        busy: keys.house.turningTvsOff; enabled: keys.house.usable && keys.house.tvsOn > 0
        words: busy ? "Turning off" : keys.house.tvsFlag !== "" ? keys.house.tvsFlag : keys.house.usable && keys.house.tvsOn === 0 ? "TVs are off" : "All TVs off"
        onDone: keys.house.tvsOff()
    }
}
