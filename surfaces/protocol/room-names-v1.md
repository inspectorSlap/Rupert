# The room's names (`room-names-v1`)

An opt-in extension of [light groups](light-groups-v1.md), [room scenes](room-scenes-v1.md) and
[TV keys](tv-keys-v1.md). A surface pack is a layout; what is on it is this room's. A tablet that
advertises `room-names-v1` is told, beside the rows it already gets, what the room calls things and
which light goes where. A room of many lights ([room lights](room-lights-v1.md)) already carries every
label in its own frame; this does the same for the other rooms.

A tablet that does not advertise it is sent exactly the frames it always was, so a gateway can be
updated first, and a pack that holds its room's names itself needs nothing here.

## What is told

| Where | Field | Meaning |
|---|---|---|
| `snapshot` | the interface's `title` | the room's name, for every tablet (the room file's `name`, or the title of the interface file) |
| `light_groups`, a group row | `lights` | the control ids of this group, in the order a tablet places them: left, then right |
| `light_groups`, a scene row | `label` | the scene's words, 1 to 24 characters; absent when the scenes file gives none |
| | `season` | the season the scene belongs to; absent for a scene of every day |
| | `levels` | what the scene leaves the lamps at and, in a room with a ceiling group, the ceiling: one or two whole numbers, 0 to 100 |
| `tv`, a TV row | `name` | what the room calls the TV, 1 to 24 characters; absent when the room file gives none |

A light's own label is where it always was, in the `lighting` frame's row.

A saved scene ([scene save](scene-save-v1.md)) has its saved levels. When only these words change the
frame is sent again to the tablets that take them and to no other.

## Settings

All in files that are not secret; no entity id, address or household name of a person belongs in them.

| File | Setting | Absent |
|---|---|---|
| the room file ([room-v1](room-v1.md)) | `name` (or `--room-name`) | the interface file's title |
| | `capabilities.tv.name` (or `--tv-name`) | a tablet shows the room's name and "TV" |
| | `capabilities.light-groups.members` | the lights in the order of the private configuration |
| the room-scenes file | a scene's `label` | a tablet words the id: `all_off` is "All off" |

`gateway/examples/den`, `studio` and `greatroom` are a whole invented house: one room for each general
layout.

## On the tablet

The unit feature `room-names` advertises it. It is off unless `unit.json` lists it: a gateway older than this
word ends the session of a tablet that sends it, so **the gateway is updated first and rolled back last**.

`runtime/presenters/RoomNames.qml` puts the names together for a pack. A pack that is one particular room gives its
own (`preset`), and what it gives is used as it is. The packs `bedroom`, `familyroom` and `kitchen` are such presets
of the layouts `twolamps`, `seasonal` and `manylights`, so a tablet assigned one of them needs neither the feature
nor a new setting. Without the feature a general layout still works: every light is a lamp, a scene is named by its
id and the lamps are LEFT and RIGHT where no label is known.

A row that carries one of these fields without the word having been advertised, or with a value outside
the bounds above, ends the session, as any malformed row does.
