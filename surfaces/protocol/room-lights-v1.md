# Room lights (`room-lights-v1`)

For a room with several independent lights, such as an open kitchen, living and dining space with one
controller: it works largely by scenes, with fine tuning beside them; off is not a scene but a switch
of its own; and a fixture may have two modes (bright for cooking, dimmer for the evening).

It is separate from `light-state-v1`, `light-group-v1` and `light-room-v1`: a gateway that uses it
sends neither `lighting` nor `light_groups` frames, and the bedroom and family room gateways are
unchanged. A tablet negotiates it by advertising `room-lights-v1` in `actions`, after
`light-state-v1` and last of the list (after `tv-key-v1` and `tv-app-v1` when it has the TV), for
example `["light-state-v1", "tv-key-v1", "tv-app-v1", "room-lights-v1"]`; `room-lights-v1` alone is
refused. A room-lights gateway sends no `lighting` frame to it. A gateway without the option never
sends these frames and closes the session on a request; a gateway older than this contract refuses
the list and closes the session, so **the gateway is upgraded first and rolled back last**.

## Gateway options

| Option | What it is |
|---|---|
| `--room-lights FILE` | The room's lights, areas, labels and scenes. Not secret: ids, labels, levels and names only. |
| `--home-assistant-config FILE` | The private Home Assistant connection, as today. For a room-lights gateway its `bindings` map each light id of FILE to its Home Assistant light (1 to 12), and its optional `modes` map a light id to `{"select": "input_select.<x>", "script": "script.<y>"}`. |

The private file keeps today's fields (`base_url`, `token`, `bindings`, `labels`, `allowed_devices`,
`allow_local_http`; `labels` are checked but the tablet is shown FILE's) plus `modes`. `bindings`
name exactly FILE's lights, each a light of its own; `modes` name exactly FILE's lights with modes,
and no select or script serves two lights. Other rooms keep their limit of three bound lights.

`--room-lights` is not taken with `--light-group` or any of its options, nor with `--light-scenes`,
`--room-scenes` or `--light-min-interval` (every request is answered before the next leaves; there
is no pacing to add). `--light-second-attempt` changes nothing here: nothing is ever sent twice.
Both files are read when the gateway starts, the private one against FILE before the ledger is
opened; anything not understood stops it with one line. For a room instance they are `instance.env`
lines (`ROOM_LIGHTS=room-lights.json`, not with `LIGHT_GROUP_ENTITY`, `LIGHT_GROUP_MEMBERS`,
`LIGHT_SCENES`, `ROOM_SCENES` or `LIGHT_CEILING_GROUP`), the file installed root-owned, mode 644.
`home-assistant/refresh_gateway.sh` adds `gateway/room_lights.py` to an installed gateway when it is
staged, and its rollback removes it again.

## The file

Strict JSON, at most 16384 bytes, a plain file nobody but its owner may write.

```json
{
  "version": 1,
  "lights": [
    {"id": "kitchen", "label": "Kitchen", "area": "Kitchen", "modes": ["bright", "evening"]},
    {"id": "counter", "label": "Counter", "area": "Kitchen"},
    {"id": "table", "label": "Table", "area": "Eating"},
    {"id": "corner_lamp", "label": "Corner lamp", "area": "Sitting", "tones": true},
    {"id": "hall", "label": "Hall", "area": "Hall"}
  ],
  "scenes": [
    {"id": "morning", "label": "Morning", "lights": {
      "kitchen": {"level": 15, "mode": "evening"}, "counter": {"level": 10},
      "table": {"level": 0}, "corner_lamp": {"level": 10, "tone": "warm"}, "hall": {"level": 0}}}
  ]
}
```

- `lights`: 1 to 12 (8 until 2026-12-20), in the order a tablet shows them. `id` matches `^[a-z][a-z0-9_]{0,23}$`,
  unique, and is not `room` (that target is every light). `label` 1 to 24 characters and `area`
  1 to 16, printable, no control characters; lengths are counted as the tablet counts them, in
  UTF-16 units, so a character outside the basic plane (an emoji) counts two.
  `modes` (optional): 2 to 4 mode names (`^[a-z][a-z0-9_]{0,15}$`) of a fixture that changes mode
  on each power-on; such a light must have an entry in the private `modes`. `tones` (optional,
  `true`): the light takes the room tones (`candle`, `warm`, `neutral`, `daylight`, `red`,
  `green`, `blue`, `purple`, as in `light-group-v1`).
- `scenes`: 1 to 8, in the order a tablet shows them. `id` and `label` as for lights. `lights`
  names **every** light of the room: `level` 0 (off) to 100; `tone` only for a light with tones and
  a level above 0; `mode` required for a light with modes and a level above 0, one of its modes.
  There is no "off" scene: the room switch turns everything off. "On" from the switch brings each
  light back as it was; every light at full is a scene like any other (`full_on`, every level 100; `tools/ops/add-room-scene.py` adds one to a live
  room). Example with the kitchen's five scenes: `gateway/examples/kitchen-room-lights.json`.

## Gateway to tablet: `room_lights`

`{"v":1,"type":"room_lights","lights":[light],"scenes":[scene],"room":room}` after capabilities and
whenever any value changes. Home Assistant is read about every three seconds (never a TV).

- light: `{id, label, area, available, on, level, tone, tones, mode, modes}`. `available` false
  when Home Assistant does not report the light plainly on or off; then `on`, `level`, `tone` and
  `mode` are null. `level` 1 to 100 while on and reported, else null. `tone` a room tone name
  when the light reports exactly that value, else null; `tones` the names it takes, or `[]`.
  `mode` the tracked mode (from the private select), or null; `modes` the light's modes, or `[]`.
- scene: `{id, label, available, active, adjusted}`. `available`: at least one light the scene
  turns on (level above 0) is available, or, for a scene that only turns lights off, any light
  is. `active`: every light reports what the scene
  sets (off for level 0; on and within three points otherwise; the tone and mode when the scene
  names them). `adjusted`: for the scene this gateway last applied, the ids of the lights that
  no longer match it, in light order; `[]` for every other scene and once it matches again. A
  scene stops being the last applied one when another scene is applied or the room switched off
  (a request carried out, not one that ended `not-sent`); room on does not end it, nor does any
  single-light request. The gateway holds it in memory only: after a restart no scene is the last
  applied one and every `adjusted` is `[]`.
- room: `{available, any_on, all_on}`. `available`: at least one light is available; `any_on`:
  at least one light reports on; `all_on`: every light reports on.

Bounds the tablet enforces: at most 12 lights, 8 scenes, 8 tones and 4 modes, strings as above.
Anything else ends the session.

## Tablet to gateway: `room_light_set`

`{"v":1,"type":"room_light_set","event_id":"<uuid>","target":"<light id>"|"room","kind":K,"value":V}`

| Target | Kind | Value | What is sent to Home Assistant |
|---|---|---|---|
| light | `power` | `true` / `false` | `light.turn_on` (no level: it comes back as it was) / `light.turn_off` |
| light | `level` | 1 to 100 | `light.turn_on` with `brightness_pct`; turns an off light on |
| light | `tone` | a tone of the light | as `light-group-v1`, only while the light is on |
| light | `mode` | a mode of the light | the light's mode script with that mode and its level (100 if off) |
| light | `mode_is` | a mode of the light | nothing to the light: the tracked mode is set to what the fixture shows |
| `room` | `power` | `true` / `false` | `light.turn_on` / `light.turn_off` to every available light not already on / off, one request each |
| `room` | `scene` | a scene id | per light, in light order: off for level 0; the mode script for a light with a mode; otherwise `light.turn_on` with `brightness_pct` and the scene's tone |

A scene or the room switch sends each light's request in turn and waits for Home Assistant to
answer it (the reply to the service request, not the light reporting its new state) before the next
leaves (the Cync rule: never a burst). A request that fails is not sent again and does not stop the
next light's. A light already matching the scene, or already on (off) for room power, is skipped.
A light Home Assistant does not report plainly on or off is skipped and never sent to: one bulb that
has dropped off does not hold the room. A single light's `power` is sent as asked, whatever it
reports. The mode script does at most one off-on, only when the tracked mode differs; it is called
as `script.<y>` with `{"mode", "level"}`, so Home Assistant answers when it has run. A `mode`
request's level is the light's level while it is on and reports one, otherwise 100.

## Results

`ack` (`received`, `pending`), then `{"v":1,"type":"room_light_result","event_id","execution"}`,
with no other field:

- `state-confirmed`: every light of the request that is available reports the requested state
  within 15 seconds (a scene with a mode change takes about 6). A light that is unavailable (for
  example switched off at the wall) is skipped, never sent to, and does not hold the result; the
  frame shows it as unavailable. `mode_is` is confirmed when the select reports it.
- `unknown`: otherwise (an available light did not report the requested state in time).
- `not-sent`: nothing could be sent: the light unavailable, every light of the room unavailable,
  a tone to an off light, or `mode_is` while the select does not report one of the light's modes.

The 15 seconds count from when the gateway begins the request, its requests included. Each light
request waits at most 5 seconds for Home Assistant's answer, the mode script at most what is left;
once the time is spent no further light's request leaves. A result therefore comes within about
16 seconds, inside the 30 the tablet waits. Nothing is resent. One request at a time per tablet; a
second while one is outstanding closes the session. A request is outstanding until its result is
sent; the next may follow the result at once, while the gateway is still reading the room again. The durable ledger records each request before
anything is sent; a repeated event id returns the stored result and sends nothing.

## Tablet binding

`transport.roomLights`: `{lights, scenes, room}` plus `enabled`, `pending` (the target and kind of
the request in flight) and `outcome` (the last result, with its target and kind); undefined until
reported. `roomLightSet(target, kind, value)` sends one request, or returns false and sends nothing.

## Saved scenes

A scene held on a tablet becomes the room as it is: [`scene-save-v1.md`](scene-save-v1.md). With saved scenes the
`scenes` of a `room_lights` frame are the saved versions (each light's level, tone and mode as last saved), and a light
the saved version does not name takes the room file's.
