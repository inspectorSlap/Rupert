import QtQuick
import "../seasonal" as Seasonal
// The family room: the layout with seasonal scenes and this room's own names, for a gateway whose settings do not
// carry them. Same ids as manifest.json; what each scene sets is gateway/examples/familyroom-scenes.json.
Seasonal.Surface {
    preset: ({
        name: "FAMILY ROOM", tv: "FAMILY ROOM TV", tvId: "familyroom_tv",
        lights: [{ id: "familyroom_left", label: "LEFT" }, { id: "familyroom_right", label: "RIGHT" }, { id: "familyroom_main", label: "CEILING" }],
        lamps: [{ id: "familyroom_left", label: "LEFT" }, { id: "familyroom_right", label: "RIGHT" }], ceiling: "familyroom_main",
        lampGroup: "familyroom", ceilingGroup: "familyroom_ceiling",
        scenes: [{ id: "chill", label: "Chill", bars: [60, 50] }, { id: "movie", label: "Movie", bars: [25, 0] },
                 { id: "project", label: "Project", bars: [80, 100] }, { id: "all_off", label: "All off", bars: [0, 0] }],
        seasonal: [{ id: "xmas_red_green", label: "Red · Green" }, { id: "xmas_white", label: "White" }, { id: "xmas_green_red", label: "Green · Red" }]
    })
}
