import QtQuick
import "../twolamps" as TwoLamps
// The bedroom: the two-lamp layout with this room's own names, for a gateway whose settings do not carry them.
// Same ids as manifest.json; what each scene sets is gateway/examples/bedroom-scenes.json.
TwoLamps.Surface {
    preset: ({
        name: "BEDROOM", tv: "BEDROOM TV", tvId: "bedroom_tv",
        lamps: [{ id: "bedroom_left", label: "LEFT" }, { id: "bedroom_right", label: "RIGHT" }], ceiling: "bedroom_main",
        lampGroup: "bedroom", ceilingGroup: "bedroom_ceiling",
        scenes: [{ id: "morning", label: "Morning", bars: [30, 40] }, { id: "evening", label: "Evening", bars: [70, 50] },
                 { id: "night", label: "Night", bars: [5, 0] }, { id: "all_off", label: "All off", bars: [0, 0] }],
        seasonal: []
    })
}
