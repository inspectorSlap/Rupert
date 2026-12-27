# Where the gateway, the runtime and the docs disagree

Found while writing one schema per contract (2026-12-10). The schemas follow
what the live gateway enforces; where the gateway does not check something (what it sends), they
follow what the runtime takes, tightened to what the gateway can actually produce. Every
disagreement the shared frames show is listed in `known-disagreements.json` under the same id,
and the tests fail if one appears that is not listed, or if a listed one stops happening.

Severity: **bug** means a session ends, or would, on something one side produces; **lenient**
means one side accepts more than the other ever sends; **doc** means the prose is out of date.

## Found by the frames (tested)

### O1 — fixed 2026-12-10 — a kitchen light without tones could report a tone (gateway output)

`room_lights.RoomLights.frame` fills a light's `tone` with `tone_of(state)` whenever it is on, but
fills `tones` with `[]` for a light the room file gives no tones. A bulb on such a light that
reports `color_mode: color_temp` near 2000, 2700, 4000 or 6500 K is then sent as
`tone: "warm", tones: []`. The runtime (`transport.cpp`, `room_lights`) ends the session on a tone
that is not in `tones`, the tablet reconnects, the next poll sends the same frame: the kitchen
surface would loop every three seconds for as long as that light is on. Not seen live: the
kitchen's plain lights are dimmers that report brightness only. Frame:
`RoomLights.frame.white-bulb-without-tones` (tools/codegen/tests/test_gateway_output.py).
Fixed in the gateway: `'tone': tone_of(state) if on and light['tones'] else None`; the entry is
gone from `known-disagreements.json`, so the frame now proves it (and `test_room_lights.py`
`test_a_light_without_tones_never_reports_one`).

### R3 / O2 — fixed 2026-12-10 — label lengths: code points on the gateway, UTF-16 units on the tablet

| Label | Gateway takes | Runtime takes |
|---|---|---|
| interface title (`--interface` file, `server.valid_interface`) | 1–80 code points | 1–80 UTF-16 units (`model.cpp`) |
| interface control label | 1–160 code points | 1–160 UTF-16 units |
| lamp label (`lights.json` `labels`, `lighting.py`) | 1–80 code points | 1–80 UTF-16 units (`lighting` frame) |
| TV pin label (`--tv-recents` file, `tv.valid_recents`) | 1–40 code points | 1–40 UTF-16 units (`tv_apps`) |

A label with characters outside the basic plane (an emoji) that the gateway accepts can be too
long for the runtime, which then ends every session on that frame. The room-lights and doorbell
labels already count UTF-16 units on the gateway, as their docs say. RupertLife's projection clips
to 160 UTF-16 units, so only hand-written files are exposed. Fixed: the four gateway checks
count UTF-16 units (`server.units`, and the same count in `lighting.py` and `tv.valid_recents`;
a lone surrogate is refused), and the four schema fields say `x-length-unit: utf16`. A file the
tablet would refuse now stops the gateway at start (lamp labels, the interface) or is not
loaded (the recents file), instead of ending every session. Both entries are gone from
`known-disagreements.json`.
The runtime side was settled the same day: it counts UTF-16 units against the generated
`interface_title_most`, `interface_label_most`, `light_label_most` and `tv_pin_label_most`.

### R2 — fixed 2026-12-10 — `^...$` let a trailing newline through (runtime)

Every `QRegularExpression` in `transport.cpp` was anchored `^...$`; PCRE's `$` also matches before
a final `\n`. The runtime therefore took ids, scene and tone names, TV keys, app keys, UUIDs and
`at` times with a trailing newline (the `*.trailing-newline@*` frames). The gateway
never sends one, so nothing broke, but a group id taken this way would be echoed back in
`light_set` and refused by the gateway (Python `re.fullmatch`). Fixed: `transport.cpp` and
`model.cpp` now take every pattern and limit from the generated `protocol_limits.h`, whose
patterns are anchored `\A(?:...)\z`; the one pattern the runtime keeps of its own (the doorbell
`at`, R8) is anchored the same way. Entry removed from `known-disagreements.json`.

### R1 — lenient, by design of QJsonValue — integers written as floats (runtime)

`QJsonValue` cannot tell `1` from `1.0`, so the runtime takes `"v": 1.0`, `"level": 40.0`,
`"part": 0.0`, `"seq": 1e0` and so on; the gateway's reader (`type(v) is int`) and every
gateway check refuse them. The gateway only writes integers, so this is a semantic difference,
not a bug. The schemas say "integer" means a JSON integer literal.

### R4 — lenient — empty row lists (runtime)

The runtime takes a `light_groups` with no group row, a `lighting` with no lamp, a `tv` with no
row and a `room_lights` with no scene. The gateway always sends at least one; the schemas say so.

### R5 — lenient — label characters (runtime)

The gateway's room-lights and doorbell files take only `str.isprintable()` labels (no format
characters such as U+200B, no space other than U+0020, no line or paragraph separator). The
runtime refuses only control characters for room lights, and control and format characters for
the doorbell. Lamp labels (`lighting`) and interface labels have no character check on either
side. Four label rules in all.

### R6 — informational — `light-attempts-v1` is gateway-only

The gateway sends `attempts` (1 or 2) in `action_result` and `light_set_result` to a session that
advertised `light-attempts-v1` (comment in `server.py`; not in `light-actions-v1.md`). The runtime
never advertises it and refuses a frame with the extra field (`m.size() == 5`). Fine today; a
runtime that advertises it needs the field first.

### R7 — lenient — room fields without `light-room-v1` (runtime)

The runtime takes `switchable` and `all_on` in a group row whether or not it advertised
`light-room-v1`. It always advertises it together with `light-group-v1`, so this cannot happen.

### R8 — lenient — doorbell times (runtime)

`doorbell-v1.md` and the gateway say `at` is `YYYY-MM-DDTHH:MM:SSZ`; the runtime also takes
fractions of a second and `+00:00`.

### G1 — fixed 2026-12-10 — the recents file's version

`tv.valid_recents` checked `data['version'] != 1`, so `true` and `1.0` passed. The schema says a
JSON integer 1, as every other file and frame. Fixed by the wiring: `tv.valid_recents` is now the
generated validator; the entry is gone from `known-disagreements.json`.

### G2 — fixed 2026-12-10 — Unicode digits in the recents file

`tv.valid_recents` matches `at` with `\d`, which in Python takes any Unicode decimal digit. A
recents file with, say, Arabic-Indic digits is accepted at start and then sent in every
`tv_apps`, which the runtime (ASCII `\d`) refuses: the TV surface would reconnect in a loop.
The gateway itself writes ASCII times, so only a hand-edited file can do this. Fixed: the gateway
matches `[0-9]`, the schema's pattern; the entry is gone from `known-disagreements.json`.

## Found while reading (not a frame difference)

- **Doc** — `room-lights-v1.md` says `room-lights-v1` is advertised "last of the list"; the code
  puts `doorbell-v1` and `doorbell-call-v1` after it (`capability_optional_order` in `constants.json`, which the gateway now checks with).
- **Doc** — `tv-keys-v1.md` says `tv-app-v1` comes "after it and last"; the order is
  `tv-key-v1, light-attempts-v1, tv-app-v1, room-lights-v1, doorbell-v1, doorbell-call-v1`.
- **Doc** — `development-transport.md` still says capabilities carry "an empty `actions` array"
  and that the gateway rejects any non-empty one.
- **Doc** — `doorbell-call-v1.md` says an audio frame is 3,200 bytes (100 ms); the gateway sends
  any even number of bytes up to 4 × 3,200 and the runtime takes up to 12,800.
- **Doc vs gateway** — `room-scenes-v1.md` says `lamps.tones` names every lamp of the group and
  nothing else. The gateway collapses a `tones` whose values are all the same into `tone` before
  that check, so `{"familyroom_left": "red", "not_a_lamp": "red"}` is accepted. The schema
  follows the gateway.
- **Gateway vs gateway** — Home Assistant light entities: `light\.[a-z0-9_]+` (any length) for
  lamp bindings (`light_actions.py`), `light\.[a-z0-9_]{1,64}` for the room entity
  (`light_groups.py`) and room-light bindings (`room_lights.py`).
- **Gateway vs gateway** — strict JSON (no repeated key, no NaN) is enforced for the room-scenes
  and room-lights files only; private configuration files and the `--interface` file use plain
  `json.loads` (a repeated key's last value wins). On the wire both sides take a repeated key's
  last value (raw frames `ping.raw1`, `ping.raw2`, `pong.raw1`, `pong.raw2` agree).
- **Gateway vs runtime, harmless** — the interface's size limit is 49,152 bytes of
  `json.dumps` output on the gateway (with its default spaces), 65,536 bytes on the runtime.
- **Gateway vs runtime, harmless** — the runtime takes up to 16 tones in a group row, 2 TV rows
  and 32 keys a row; the gateway sends 8 tones, 1 TV and at most 30 keys.
- **Simulator** — `FakeTransport.qml` shows the family room's `xmas_white` scene as tone
  `daylight`. The gateway's scene sets the scene-only `white` (5000 K), which matches no room tone,
  so the real row reports `tone: null`. The scene ids and levels themselves come from the gateway's
  example file, through `generated/fake_responses.js` (since 2026-12-10).
- **Copies** — the UUID pattern is written 12 times today (6 in `gateway/*.py`, 6 in
  `transport.cpp`), the 32-character control id 12 times across gateway, runtime and installers;
  in the schemas each is written once, in `constants.json`.
- **Not compared yet** — `tv-text-v1` (2026-12-10) is a designed contract with no gateway or
  runtime code on the tablet side: its four messages have an empty `x-validated-by`, so the
  frames are written and checked against the schema but no side is compared, and nothing can be
  in `known-disagreements.json` for it. `gateway/tv_text.py` (the Samsung side, standalone) takes
  the same 1–200 UTF-16 units and no control characters as `tv_text`'s `text`
  (`gateway/test_tv_text.py` checks it against the generated validators). When it is wired
  (`protocol/tv-text-v1.md`, last section) the messages get their validators and the equivalence
  tests start covering them.
- **Not compared yet** — `tv-grid-v1` (2026-12-10, grid typing) is designed and not wired: its
  `x-validated-by` is empty, so its frames are written and checked against the schema and no side
  is compared; `gateway/tv_grid.py` (the engine, standalone) takes the same text bounds as
  `tv_grid`'s `text` and writes results and progress the schema accepts (`gateway/test_tv_grid.py`).
  The grid map document is read by `gateway/tv_grid.py`, which first asks the
  generated validators and then adds checks one file's shape cannot express (every key reachable,
  the home keys ending where they say); `gateway/test_tv_grid_map.py` checks that whatever the
  schema refuses, the loader refuses.
- **G-comms-1** (2026-12-13, kept) — `comms_part`: the schema says what a part looks like; that it is the
  next one (0, 1, 2, ...) of the message begun by `comms_send`, and exactly as long as it must be, only the
  session knows (`gateway/capabilities/comms.py` Upload).
