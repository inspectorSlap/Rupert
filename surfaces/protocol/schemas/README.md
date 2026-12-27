# Protocol schemas

One schema per contract. Each `<contract>.json` is the wire contract of one document in
`protocol/`; `constants.json` holds every shared id pattern, set and limit, written once.

| Schema | Contract | Messages and documents |
|---|---|---|
| `transport-v1.json` | `development-transport.md` | hello, snapshot (interface), capabilities, health, ping, pong, interaction, ack |
| `light-actions-v1.json` | `light-actions-v1.md` | lighting, lamp interaction, action_result (+ `attempts`) |
| `light-groups-v1.json` | `light-groups-v1.md` | light_groups, light_set, light_set_result |
| `room-scenes-v1.json` | `room-scenes-v1.md` | the `--room-scenes` file; light_groups and light_set with a ceiling group |
| `room-lights-v1.json` | `room-lights-v1.md` | room_lights, room_light_set, room_light_result; the `--room-lights` file |
| `tv-keys-v1.json` | `tv-keys-v1.md` | tv, tv_key, tv_result, tv_apps, tv_recent_remove; the `--tv-recents` file |
| `tv-text-v1.json` | `tv-text-v1.md` | tv_keyboard, tv_text, tv_text_state, tv_text_result (designed 2026-12-10, not wired: `x-validated-by` is empty, so no side is compared yet) |
| `tv-grid-v1.json` | `tv-grid-v1.md` | tv_grid, tv_grid_cancel, tv_grid_state, tv_grid_progress, tv_grid_result; the grid map files `gateway/tv-grids/*.json` (designed 2026-12-10, not wired: `x-validated-by` is empty and `tv-grid-v1` is not in the capability order) |
| `tv-titles-v1.json` | `tv-titles-v1.md` | tv_title_search, tv_title_open, tv_title_remove, tv_title_keep, tv_title_thumb_get, tv_titles, tv_title_results, tv_title_result, tv_title_thumb; the launch table file `gateway/tv-titles/launch-table.json` (wired into the gateway 2026-12-10: the tablet's five messages and the capability lists are checked by the gateway; the four frames the gateway sends have an empty `x-validated-by` until the runtime's decoder exists) |
| `doorbell-v1.json` | `doorbell-v1.md` | doorbell, doorbell_event, doorbell_clip, doorbell_clip_get; the `--doorbell` file's shape |
| `doorbell-call-v1.json` | `doorbell-call-v1.md` | doorbell_call_ready, doorbell_call, video, audio, start, end |
| `comms-v1.json` | `comms-v1.md` | comms_page, comms_send, comms_part, comms_again, comms_seen, comms_media_get, comms, comms_messages, comms_message, comms_refused, comms_media |
| `home-data-v1.json` | `home-data-v1.md` | home_data: the weather, from the gateway to a tablet (what RupertHome sends the gateway is `home-data/weather-calendar-v1.md`, checked by `home-data/validate.py`) |
| `groceries-v1.json` | `groceries-v1.md` | groceries, groceries_list, groceries_found, groceries_picture, groceries_refused; groceries_change, groceries_find, groceries_picture_get (RupertHome's side is `groceries/house-groceries-v1.md`, checked by `groceries/validate.py`) |
| `groceries-shops-v1.json` | `groceries-v1.md` | groceries_shops, groceries_order; groceries_order_get, groceries_day: the suggested day, later shops and past orders, for a tablet that also takes groceries-v1 |
| `groceries-cart-v1.json` | `groceries-v1.md` | groceries_cart; groceries_cart_set: the shopping service's cart as it will be, and a person's changes to it, for a tablet that also takes groceries-v1 |
| `house-v1.json` | `house-v1.md` | house, house_set, house_result: every room's lights, each TV off |
| `scene-save-v1.json` | `scene-save-v1.md` | scene_saves, scene_save, scene_save_result: a held scene saved as the room is, UNDO |
| `recipes-v1.json` | `recipes-v1.md` | recipes, recipe, recipe_none; recipe_get, recipe_remove: what the family sent to the kitchen |
| in `light-groups-v1`, `room-scenes-v1`, `tv-keys-v1` and `room-v1` | `room-names-v1.md` | the fields a tablet that takes the room's names is sent beside its rows, and the settings they come from |
| `rupert-surface-integration-v1.json` | `rupert-surface-integration-v1.md` | the upstream status document |
| `room-v1.json` | `room-v1.md` | the `--room` file: a gateway instance's capabilities and their settings |

Every limit is taken from the code the live gateway runs; where the gateway, the runtime and the
docs disagree, the gateway's check wins and the difference is in `DISAGREEMENTS.md` and
`known-disagreements.json`.

## Generate and test

```sh
python3 tools/codegen/generate.py            # write everything below
python3 tools/codegen/generate.py --check    # exit 1 if anything generated is stale
python3 -m unittest discover -s tools/codegen/tests -v
```

Standard library only. The runtime comparison runs the runtime's own `protocol-frames-check`
target (`runtime/tests/frames_check.cpp`, linked with the tablet binary's `surface-core`):
`RUPERT_FRAMES_CHECK` names one already built, else it configures `runtime/` against Qt 6
(`RUPERT_QT_PREFIX`, else the repository's local `work/ruperthome/qt/6.12.0/macos`) into
`work/protocol-frames-check` and builds that target only; without cmake or Qt it is skipped
(`RUPERT_SKIP_RUNTIME=1` skips it).

Generated, never edited by hand:

- `generated/protocol_validators.py` — the Python validators: `tools/codegen/schemalib.py` and the
  schemas in one importable file. `check(contract, message, value, context)` raises `Invalid`.
- `generated/protocol_limits.h` — every constant, set and pattern for C++ (`rupert_protocol::`),
  patterns anchored `\A(?:...)\z` (see R2 in DISAGREEMENTS.md). `runtime/transport.cpp` and
  `runtime/model.cpp` include it (`runtime/CMakeLists.txt` finds it here); a build from an
  archive of `runtime/` must carry `generated/` too, as `build-bundle.sh` and
  `tools/ops/qt-cross-check.sh` do.
- `generated/fake_responses.js` — a QML library: one valid frame of every gateway-to-tablet
  message, the rooms of `gateway/examples`, the shared names. The simulator's
  `FakeTransport.qml` imports it (`qrc:/simulator/fake_responses.js`) for all its room data.
- `frames/<contract>.json` — the shared test frames: each example, each hand-written invalid
  example, and deterministic variants of each example (a field dropped or added, a type swapped,
  a bound crossed, a pattern broken), each with the schema's verdict in its context.

## What the tests prove

- `test_gateway_equivalence` — every frame a tablet sends goes through the live
  `server.Gateway.client` (hello, capabilities, the frame, a ping; taken if the ping is answered),
  every file through the gateway function that reads it. The verdicts match the generated
  validators on every frame (G1 and G2 fixed 2026-12-10). Since the wiring the gateway's verdict
  is the generated validators' plus who may send what; the test still runs every frame through
  the live `Gateway.client` and loaders, and checks that `server.Gateway.context` builds the same
  context as the test's own description of each gateway. Nothing reaches the network: Home Assistant and TV
  requests are stubbed after the gateway's own validation, and sockets refuse to connect.
- `test_runtime_equivalence` — every frame the gateway sends goes to the real
  `SurfaceTransport::message()` (and interfaces to `SurfaceModel::validate()`), on a synchronized
  transport with the context's features and the state the frame needs. Matches except R1 and
  R4–R8 (R2 and R3 fixed 2026-12-10).
- `test_gateway_output` — frames written by the gateway's own code (summarize, LightGroups.frame,
  RoomLights.frame, Lighting.read_states, Tv.row and apps_frame, Doorbell, DoorbellCalls) are
  valid by the schemas and taken by the runtime (O1 and O2 fixed 2026-12-10).
- `test_fake_data` — the simulator fake imports the generated room data, carries no copy of it,
  and defaults to no room.
- `test_generator` — generated files are current and stand alone; frames files hold the
  generated validators' verdicts; the header compiles.

## The schema language

JSON Schema 2020-12 keywords, with the gateway's semantics where they differ from the standard:
`integer` is a JSON integer literal (never `true`, never `5.0`); `const` and `enum` compare with
types; `pattern` matches the whole string; lengths count code points. `{"$const": "name"}`
anywhere is replaced by `constants.json`'s `x-constants.name` when the schemas are loaded, so a
limit is written once. Added keywords:

| Keyword | Meaning |
|---|---|
| `x-length-unit: "utf16"` | min/maxLength count UTF-16 units, as the tablet counts |
| `x-text` | `printable` (Python `str.isprintable`), `no-c0` (no U+0000–U+001F, U+007F), `ascii-printable` |
| `x-format` | `utc-second` (a real date and time), `iso-zoned` (Python ISO-8601 with a zone), `season-date` |
| `x-base64` | standard base64 with `minBytes`, `maxBytes`, `evenBytes`, `prefixHex` |
| `x-unique-by` | items of an array of objects are unique by this field |
| `x-rules` | named checks one field cannot express, implemented in `schemalib.py` `RULES` |
| `x-in-context` | the value is one of a configured set, when the context gives it |
| `x-needs` | the gateway must have these (`context`) and the session must have advertised these (`capabilities`) |
| `x-fields-need-capability` | these fields only to a session that advertised the capability |
| `x-direction`, `x-validated-by`, `x-context` | what a message is, who checks it today, its test context |
| `examples`, `x-invalid-examples`, `x-raw-examples`, `x-example-files` | the frames' sources |

A **context** is what a check depends on beyond the message: the gateway's configuration
(`lamps`, `groups`, `room_lights`, `tv`, `doorbell`, `calls`, `controls`, `devices`) and the
session's `capabilities`. Without one, only the static checks run. Each schema's `x-contexts`
names its test contexts, with how to build that gateway (`gateway`) and which runtime features to
enable (`runtime`). Session state (one request at a time, an action id used twice, clips
outstanding) is not part of a message's validity and stays in the code.

## Wiring

Steps 1 to 4 are done (2026-12-10). Each shipped with `--update` and rollback:

1. Done: O1, R3/O2 and G2 fixed in the gateway; their entries are gone from
   `known-disagreements.json`.
2. Done: the gateway checks with the generated validators. `gateway/protocol_validators.py` is a
   link to `generated/protocol_validators.py`, so anything that copies `gateway/*.py` copies the
   module; `refresh_gateway.sh` installs it beside `server.py` (adds it where it is missing, puts
   it back or removes it on restore), `install_room_instance.sh` refuses an installed `server.py`
   that needs it without it, and `install_home_gateway.sh` installs it. `server.Gateway.context`
   builds each session's context from the configuration and the advertised capabilities;
   `Gateway.client` checks every message with `check(...)` by its type (`server.MESSAGES`) and
   keeps only authorization (which tablets a part of the configuration serves) and session state
   (one light request at a time, an id used twice, clips outstanding) in code. The interface
   (`--interface`, every snapshot) and the TV recents file are checked by the validators alone;
   the room-lights and room-scenes files, the doorbell configuration and the upstream status are
   parsed by their own code first (its messages say what to fix in words) and then checked by the
   validators, whose verdict is final. Wiring fixed G1.
3. Done 2026-12-10. Runtime: `transport.cpp` and `model.cpp` include `protocol_limits.h` for
   every pattern and limit (R2 fixed; R3 counts UTF-16 units against the generated limits, as the gateway and the schemas do),
   keeping the hand-written decoders; `test_runtime_equivalence` runs the runtime's own
   `protocol-frames-check` target.
4. Done 2026-12-10. Simulator: `FakeTransport.qml` loads `fake_responses.js` for its room data
   (C14); `test_fake_data.py` checks the wiring instead of parsing literals. The room comes from
   the simulator's `--surface` (or `--room`); nothing defaults to the bedroom.
5. CI: `generate.py --check` and these tests in `tools/test-all.sh`.
