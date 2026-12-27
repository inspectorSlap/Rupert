import QtQuick
import "../manylights" as ManyLights
// The kitchen: the layout of many lights with this room's own name and TV. Its lights and scenes are the gateway's; the
// ones here (same ids as manifest.json, gateway/examples/kitchen-nine-room-lights.json) are for before the first report.
ManyLights.Surface {
    preset: ({
        name: "KITCHEN", tv: "KITCHEN TV", tvId: "kitchen_tv",
        roomLights: [{ id: "kitchen", label: "Kitchen", area: "Kitchen" }, { id: "counter", label: "Counter", area: "Kitchen" },
                     { id: "table", label: "Table", area: "Eating" }, { id: "window_seat", label: "Window seat", area: "Eating" },
                     { id: "stove", label: "Wood stove", area: "Eating" }, { id: "sofa", label: "Sofa", area: "Sitting" },
                     { id: "shelves", label: "Shelves", area: "Sitting" }, { id: "corner_lamp", label: "Corner lamp", area: "Sitting" },
                     { id: "hall", label: "Hall", area: "Hall" }],
        roomScenes: [{ id: "morning", label: "Morning" }, { id: "cooking", label: "Cooking" },
                     { id: "dinner", label: "Dinner" }, { id: "evening", label: "Evening" }, { id: "full_on", label: "Full on" }]
    })
}
