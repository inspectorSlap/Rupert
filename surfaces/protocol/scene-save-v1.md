# scene-save-v1: a scene becomes the room as it is

Status: 2026-12-20. Pressing and holding a scene sets it to what the lights are now, after a confirmation ("Do you want to
save this as the new setting?"), so light settings are changed from the wall. Schema: [`schemas/scene-save-v1.json`](schemas/scene-save-v1.json).

For every room with whole-room scenes: a room-lights room (room-lights-v1, the kitchen), a room of lamps and a ceiling
(light-groups-v1 with room-scenes-v1, the family room and the bedroom), and each room on the household's tablet (house-v1).
Its own frames, so no frame of those contracts changes.

- **Negotiation:** `scene-save-v1` in the tablet's `actions`, after `house-v1`. A tablet advertises it with any light
  contract (it is not a manifest feature: a pack that shows scenes holds them); a gateway that keeps no saved scenes
  never answers it, and the tablet then shows no hint and takes no hold.
- **`scene_saves`** (gateway to tablet): `rooms`, 1 to 8 of `{"id", "scenes"}`, each scene `{"id", "fixed", "undo",
  "lights"}`. `id` is `room` for the tablet's own room, a house room's id on the household's tablet. `lights` is each part
  as the scene sets it now (`{"id", "level" 0 to 100, "tone" or null}`): a room-lights room's light ids; `lamps` and
  `ceiling` for a room of lamps and a ceiling. `fixed`: Full on and All off, which are never saved over. `undo`: the last
  thing that happened to the scene was a save from a tablet, so UNDO can take it back. Sent after the capabilities, after
  every save or undo, and when the file changes (read every 3 seconds).
- **`scene_save`** (tablet to gateway): `event_id`, `room`, `scene`, `kind` (`save` or `undo`). The room and scene must be
  in the last `scene_saves`; a fixed scene's save is valid and answered `refused`.
- Then `ack`, and **`scene_save_result`**: `event_id`, `outcome`: `saved`, `undone`, `refused` (a fixed scene, nothing to
  undo, nothing to read) or `failed` (the state file could not be read or written). One request at a time per tablet,
  shared with its light requests; a repeated `event_id` gets its first answer and changes nothing.

**What is saved** is the room as the gateway reads it from Home Assistant at that moment, never what a tablet says: each
light's level (0 when off, 100 when on without a level), its tone where it has tones, its mode where it has modes. A light
Home Assistant does not report (switched off at the wall) keeps the level it had in the scene. For lamps and a ceiling:
the lamps' level is the average of the lit lamps, one tone when every lit lamp has the same named tone, a tone for each
lamp when they differ. Saving sends nothing to any light; the next tap on the scene sets the room to it.

**UNDO** brings back the version before the last save (the room file's own scene when there was none). The tablet offers
it for ten seconds after a save, under the scenes: `DINNER SAVED · UNDO`.

## On the Pi

`--saved-scenes FILE` (an absolute path in the room's state directory), or `"saved_scenes": true` in a room file's
`room_lights` or `light_groups` (then `<state dir>/saved-scenes.json`). It needs whole-room scenes (`--room-lights` or
`--room-scenes`). The household's gateway names each room's file in `house.json` (`"saved"`, written by
`tools/ops/make-house.py` from the room's gateway), so one file per room is the one truth for that room: its own tablet
and the household's tablet read and write the same file, under an exclusive lock of `FILE.lock`, and each re-reads it when
it changes. Nothing in `/etc` is rewritten; the room file's scenes stay the base under every saved version.

The file: `{"version": 1, "scenes": {<scene>: [{"n", "at", "how", "lights"}, ...]}, "requests": [[event id, outcome], ...]}`,
owner-only, written whole and renamed into place. The last 20 versions of each scene are kept (`n` keeps counting); `how`
is `saved`, `undone` or `restored`. A file that cannot be read is never written over: saves are refused and the room shows
its file's scenes. The gateway logs `{"event": "scene_save", "kind", "outcome"}` for each request, and
`{"event": "saved_scenes", "state": "unreadable"}` once for a file it cannot read.

Further back than UNDO: `tools/ops/saved-scenes.py FILE list | history SCENE | restore SCENE N` (0: the room file's own),
run as the gateway's user. To stop saving altogether, take the option away and restart the gateway: the room's file
scenes come back, and the state file stays for a later return.
