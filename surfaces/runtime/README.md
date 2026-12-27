# Rupert Surface runtime prototype

Dedicated C++17 / Qt 6 executable with bundled, trusted QML. The same executable runs fullscreen on Wayland or as a desktop simulator with `--windowed`. It renders bounded definitions, persists local state, and optionally connects through authenticated TLS to the home gateway. The Rupert Surface integration displays read-only status and notifications. An explicitly configured, negotiated Home Assistant extension can control two allowlisted bedroom lights using a separate live-state/result path.

## Build and run

Requires Qt 6.5+ development packages for Core, Gui, Qml, Quick, QuickControls2 and Test, CMake 3.21+, and a C++17 compiler. The development tablet uses Qt 6.12.0; build against matching libraries for deployment. Build on a separate machine, not under sustained all-core tablet load.

```sh
cmake -S runtime -B work/runtime-build-native -DCMAKE_BUILD_TYPE=Release
cmake --build work/runtime-build-native -j2
ctest --test-dir work/runtime-build-native --output-on-failure
mkdir -p work/runtime-state
QT_QUICK_CONTROLS_STYLE=Basic work/runtime-build-native/rupert-surface \
  --windowed --interface runtime/examples/room.json \
  --cache work/runtime-state/interface.json
```

Use `--cache work/runtime-state/interface.json` without `--interface` to restore saved controls. Appliance startup uses `--prefer-cache` together with both paths: a valid saved display wins, while a missing or corrupt cache falls back to the packaged startup screen. A missing or invalid primary definition also falls back to a validated cache. The parent directory must already exist and be writable. `--quit-after-ms 1200` supports bounded smoke checks. The application exits nonzero if neither definition is usable. Headless smoke checks can set `QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software`; this does not qualify actual display or GPU behavior.

## Version 1 definition and events

See `examples/room.json`. Root fields are exactly `version` (1), `title` (1–80 characters) and `controls` (1–24 items). Maximum input is 64 KiB. Each control has a unique lowercase ID matching `[a-z][a-z0-9_-]{0,31}`, a label (1–160 characters), and a type:

| Type | Value | Interaction |
| --- | --- | --- |
| text | none | display only |
| button | none | local action event |
| toggle | boolean | persisted boolean |
| slider | number 0–100 | persisted value on release; keyboard changes supported |

Unknown fields/types, duplicate IDs, malformed input and out-of-range values are rejected before replacing the current state. Definitions contain no executable code, asset URLs or arbitrary property bindings. Text is rendered as plain text. This is a deliberately small first schema, not the final gateway protocol.

Events are newline-delimited JSON on stdout, for example:

```json
{"version":1,"event":"interaction","sequence":1,"id":"lamp","value":true,"delivery":"local-only"}
```

Sequence numbers restart with the process; they are not durable delivery IDs. Local UI feedback confirms local processing only. Without explicit mock mode there is no acknowledgement. Local mode has no gateway; authenticated transport is described below. No durable event queue or replay is implemented. Button events are not persisted. Toggle/slider state and the validated definition are saved with `QSaveFile` atomic replacement before an event is emitted; failed saves show an error and emit no success event. No direct-write fallback is enabled. On a write failure the UI resets controls to committed model state and shows the error.

## Temporary tablet check

`tablet-session.sh` is a **development-only root script** for the one authorized SM-T385. It verifies the model, requires an active normal greetd session and no existing benchmark override, copies staged inputs `/var/tmp/rupert-surface-prototype` and `/var/tmp/rupert-room.json`, and runs the app as the unprivileged greeter user. It arms an independent 180-second restoration timer before installing a temporary `/run` override. It does not change persistent boot configuration. Use the existing private transfer/access helpers; no credentials belong in this repository.

The normal greeter returns automatically. Manual restoration, if needed: `sh /var/tmp/rupert-runtime/restore.sh` as root. Prototype files and local state remain in `/var/tmp/rupert-runtime` for inspection; remove them only after restoring the greeter. Repeating a test supplies the example definition again and resets values; omit the primary interface argument when specifically testing saved-state startup.

## Remaining RS-0004 work

Additional bounded controls, durable action semantics, explicit display sleep/power policy, signed updates and longer operational qualification remain. Authenticated transport, health reporting and installed startup/watchdog implementation are available; measured results are not in this repository. Portrait controls passed the operator check on the tablet. Windowed mode is buildable from the same sources but has only been smoke-tested headlessly in the ARM64 builder, not interactively on macOS.

References: [Qt application engine](https://doc.qt.io/qt-6/qqmlapplicationengine.html), [QSaveFile commit semantics](https://doc.qt.io/qt-6/qsavefile.html).

## Bounded updates and simulated acknowledgements

`--mock-gateway accept` enables delayed local simulated acceptance. `reject` simulates rejection; `drop` simulates a lost response and timeout. All results say **Mock** and never imply real device control. Local changes are saved immediately; rejection or timeout does not roll them back, since there is no authoritative remote device state yet. Pending events are limited to 32, time out after two seconds, and are not persisted or replayed after restart. Late responses cannot complete an event twice; older responses do not replace the latest event's visible status. No network listener or client is added.

`--mock-update` applies a fixed, trusted demonstration label change after two seconds. It uses the same validation/commit path as other patches. If an interaction is pending then, it is rejected rather than retried silently. `tablet-session.sh accept` enables both demonstrations for the protected tablet test; `reject` and `drop` select other response behavior.

A patch may change labels and values of existing controls only. Example:

```json
{"version":1,"base":"<current interface SHA-256>","changes":[{"id":"lamp","label":"Desk lamp"},{"id":"dimmer","value":60}]}
```

The base is `SurfaceModel::fingerprint()`: SHA-256 of Qt's compact JSON serialization of the current validated state. This is a local prototype conflict token, **not** a signature or a finalized cross-language wire format. Local value changes also change the fingerprint. Identical no-op patches can be reapplied; the token detects changed state, not replay identity. A future transport needs explicit protocol revision/event identifiers and authentication.

Maximum patch input is 16 KiB, with 1–24 changes and unique IDs. Unknown fields/IDs, control type changes, stale bases and invalid resulting definitions are rejected. A batch validates in full and saves atomically before replacing the model; no valid prefix of an invalid batch is applied. Updates and full replacement are rejected while mock interactions are pending. `--patch path.json` applies one patch at startup, exiting nonzero on rejection. Patches use the explicit local demonstration/API; authenticated transport supplies validated full snapshots.

UI save failures now rebuild controls from committed model state and show an error. The application never emits success for a failed save. Tests cover invalid and stale patches, disk-state preservation, mock acceptance/rejection/drop, late responses and pending limits.

## Authenticated development connection

`--transport-config /private/client.json` enables verified TLS to the standalone mock-adapter gateway. The file must be owner-only and include the configured CA/server name and this device's credential. It cannot be combined with `--mock-gateway`. The connection line distinguishes local/offline state from gateway receipt; no receipt implies real action execution. Local cached controls remain usable offline, but actions are never queued/replayed. Reconnect replaces the local interface with a fresh gateway snapshot. See [protocol/development-transport.md](../protocol/development-transport.md) for limits and unfinished production requirements. The protected tablet script accepts `tls` after private configuration is staged separately.

Authenticated snapshots can now update an established connection when no interaction is pending. The optional RupertLife adapter uses this to display bounded status and notification text without deploying new tablet code for each content update.

### Capabilities, by name

Every capability the tablet can show is one model (a QObject) in the runtime's capability
registry (`capabilities.h`), registered by name, each with its own
change signal:

| Name | Contract | QML reads | Advertised as |
|---|---|---|---|
| `lights` | light-actions-v1 | `lights`, `lightStatus`, `setLight()` | `light-state-v1` (always) |
| `light-groups` | light-groups-v1 | `lightGroups`, `scenes`, `setGroupLevel/Tone/Power()`, `setScene()` | `light-group-v1`, `light-room-v1` |
| `tv` | tv-keys-v1 | `tvs`, `tvApps` (own signal), `tvKey()`, `tvRecentRemove()`, `tvResult()` | `tv-key-v1`, `tv-app-v1` |
| `room-lights` | room-lights-v1 | `roomLights`, `roomLightSet()` | `room-lights-v1` |
| `doorbell` | doorbell-v1 | `doorbell`, `doorbellEvent()` | `doorbell-v1` |
| `tv-text` | tv-text-v1 | `tvText`, `tvKeyboard()`, `tvTextSend()`, `tvTextEnd()`, `tvTextResult()` | `tv-text-v1`, only with the TV |
| `tv-titles` | tv-titles-v1 | `tvTitles`, `tvTitleThumbs` (own signal), `tvTitleSearch()`, `tvTitleOpen()`, `tvTitleRemove()`, `tvTitleKeep()`, `tvTitleResume()`, `tvTitleThumb()`, `tvTitleResults()`, `tvTitleResult()` | `tv-titles-v1`, only with the TV |
| `comms` | comms-v1 | `comms`, `chats`, `media` (own signals), `sendText()`, `again()`, `drop()`, `older()`, `seen()`, `fetch()`, `arrived()`; the family's messages, in files of their own (`comms.h`, `comms.cpp`). Recording and playing is the context property `voice` (`voice_note.h`); the chime is `message_alert.h` | `comms-v1` |
| `doorbell-call` | doorbell-call-v1 | `doorbellCall`, `doorbellCallFrame`, `doorbellCallLevel` (each its own signal), `doorbellAnswer()`, `doorbellHangUp()` | `doorbell-call-v1`, only with the doorbell |
| `rupertlife` | the snapshot's interface | `title`, `controls`, `feedback`, `delivery`, `interact()` | never (every gateway sends a snapshot) |
| `system` | the session | `status`, `synchronized`, `connectionPhase`; `brightness`, `battery`, `window` | never |

QML reaches a model by name, `capabilities.capability("tv")` (null for a name the runtime does
not have); each presenter takes its capability that way and falls back to `transport`, which
keeps every property for code that reads it directly (the legacy pack, the probe). A model has
the property and method names the transport has for its contract, so a presenter reads
`source.tvs` whichever it was given. The simulator and the pack tests register the same names
(`simulator/bridge.h`).

The transport routes each gateway frame type to the decoder of the capability that owns it
(`SurfaceTransport::route`); a type no capability takes ends the session, as every unknown frame
always has. The capabilities message is built from the registry in registration order, so it is
byte for byte what it was before the registry for every combination of features (the gateway
is live; `surface-bindings` compares all 32 against the old construction). A feature of the unit
manifest or a flag switches the capability of the same name. The contract's state stays with the
session: one light request at a time across three contracts, the pending table, its expiry and
the end of a session are the session's, not one capability's. A new capability (a garage door)
is a model, a decoder and one `route()` line, in that order of registration.

### The room's names

`--room-names` (unit manifest feature `room-names`, off by default) advertises `room-names-v1`
(`protocol/room-names-v1.md`) and gives a layout its room's lights, scene words and TV name. A gateway
that does not know the word ends the session, so the gateway is upgraded first and rolled back last.

### The TV's titles

`--tv --tv-titles` (unit manifest feature `tv-titles`, left out with a warning without `tv`)
advertises `tv-titles-v1` after `tv-text-v1` and before `doorbell-call-v1`
(`protocol/tv-titles-v1.md`); with it off the capabilities message is byte for byte what it was.
Only a gateway whose room has titles takes it, so the gateway is upgraded first.

- `tvTitles` is `{ tv, services, opened, recent }`, undefined until the gateway's `tv_titles`
  arrives in this session and again when the session is lost. It also has `held: true` while
  the gateway holds opens after one it could not confirm, and no `held` at all otherwise (the
  frame carries it only as `true`; any other value ends the session). `tvTitleResume(tv)` sends
  one `tv_title_resume`, the person's word that the TV works; the gateway answers with
  `tv_titles` without `held`. The property's signal fires on every `tv_titles`, changed or not.
- A search answers at most `tv_title_results_most` titles (30) with descriptions of at most
  `tv_title_description_units_most` units (600); more, or longer, ends the session. Every
  bound here is the generated constant (`protocol_limits.h`), never a number of its own.
- One search at a time (`tvTitleSearch`, 2 to 80 UTF-16 units) and one open at a time
  (`tvTitleOpen`), each answered once by its signal. The tablet's own bounds: a search with no
  answer in 20 s, or out when the session is lost, is `unavailable`; an open with no result in
  40 s, or out when the session is lost, is `unknown` with reason `no-result`. Neither is sent
  again. An answer to something no longer waited on changes nothing.
- A tablet sends back a `ref` the gateway gave it (an offer of the last search that found
  something, or a recent) and nothing else; any other is refused here and never sent.
- Pictures: `tvTitleThumb(tv, handle)` asks for one (`tv_title_thumb_get`, one at a time; as
  many may wait here as the contract lets be outstanding, `tv_title_thumbs_outstanding_most`,
  40). The pages ask for far fewer: only for what is in or beside view, four at a time
  (`TvTitlesPresenter.thumbsAtOnce`). The frame is checked by the transport (strict base64, a JPEG's first bytes,
  at most 24 KiB), then decoded once, as a JPEG and nothing else, by the image provider
  `image://tv-title/<handle>` (`title_thumbs.h`: 16 to 640 px a side, memory only, never a
  file). `tvTitleThumbs` maps each handle to that URL, or to `""` when there is no picture (the
  gateway said so, it did not come in 12 s, or the bytes were not a picture); a handle not in it
  has not arrived. One search's pictures and the recents' are held (40:
  `tv_title_results_most` + `tv_title_recent_most` + 2), so a row scrolled back to is not asked
  for again; the one wanted longest ago goes first. The tablet
  fetches nothing: no frame and no property carries an address.
- Diagnostics (`tv_titles_trace`) are content-free: never the words searched, a title or a ref,
  only stages, outcomes, reasons, counts and timings.

### Losing and regaining the network

The transport watches whether the tablet has an address it could reach the gateway from (an
interface that is up, has a carrier and holds an address that is not link-local). When the last
such address goes, which is what happens just before the tablet sleeps, the session is ended
at once: anything outstanding becomes unknown and nothing is replayed. When an address
returns it connects immediately instead of waiting out its back-off, and up to three failures
straight after retry in 300 ms; then the usual 1, 2, 4 ... 30 s. A Wi-Fi roam that keeps the
address is left to the socket, as before. On Linux the watch is a routing-netlink socket used
only as a doorbell (no polling); elsewhere it looks twice a second. Diagnostics: `link` with
`usable`, `carrier_lost` or `no_address`.

Measured on a tablet, before this change: Wi-Fi had its address 3.2 to
3.6 s after a wake and the gateway session came 2 to 4.4 s later, the second part being the
back-off. What the change saves on the tablet has not been measured. The 2.4 s before the
network manager starts to join, and the join, are outside this program.

### Battery

`battery.percent` is the fuel gauge's level. `battery.charging` is true only while the gauge
reports status `Charging` and a current flowing into the battery, false when it reports
otherwise, and undefined when it reports neither. A connected charger is never taken as
charging: the charge guard can hold charging off with the charger in, and a full battery on
its charger takes no current. Both are re-read every five seconds.

### Doorbell call

`--doorbell --doorbell-call` (appliance word `/etc/rupert-surface/doorbell` = `call`) advertises
`doorbell-call-v1` after `doorbell-v1` (`protocol/doorbell-call-v1.md`). Answer on the ring card
listens to and watches the door; there is no talk (Google refuses sound sent to the doorbell).
`transport.doorbellCall` { answerable, call, state, reason, since }, `doorbellCallFrame` (a
`file:` URL in the runtime directory, three names in turn) and `doorbellCallLevel` each have their
own change signal, so a picture never re-evaluates the rest of the interface. The runtime plays the
sound itself (`doorbell_call_sound.h`: `paplay --raw --format=s16le --rate=16000 --channels=1
--latency-msec=200`, dropping sound rather than falling more than 300 ms behind) and writes the
wake mailbox (`ring`) when the call goes live and every 60 s while it lasts. A live call ends here
after 5.5 minutes, a connecting one after 90 s, whatever the gateway does. Diagnostics:
`doorbell_call` (state, reason, requested, hung-up), `doorbell_call_sound`, `doorbell_call_wake`.

## Installed appliance session

For permanent development-tablet startup and render-aware recovery, see [appliance installation and rollback](appliance/README.md). `--heartbeat /private/runtime/path.json` enables content-free liveness reporting and a two-second redraw request. The supervisor distinguishes event-loop/render stalls from network outages and restores login after repeated recoveries. The original timed-session helper remains available for isolated experiments after restoring login.

`--unit FILE` reads the unit manifest (`/etc/rupert-surface/unit.json`) for the surface, the
features and software drawing, by `appliance/unit.py`'s rules (`unit_manifest.h`); a refused file
leaves the flags, and an unknown feature is a warning. `--read-unit FILE` prints what it read and
exits. The session passes both the manifest and the flags made from it
([appliance/README.md](appliance/README.md)).

## Bedroom presenter bindings

Each `transport.lights` row includes `outcome`: `idle`, `sending`, `received`, `confirmed` or `unknown`. It is per control, not parsed from `lightStatus`. Receipt is not execution; confirmed means HA reported the requested state. Polling does not clear outcome, and late completed results cannot overwrite a newer result. A newly accepted action sets sending; timeout/disconnect sets unknown without replay. Removed controls lose their feedback; outcomes are not persisted as live light state. Continue to honor nullable `on`, `available`, `enabled` and `pending` independently.

`screenBrightness.phase` exposes `awake`, `dim`, `off` or `unknown` from the existing local power mailbox. Missing, stale, malformed or unsupported phase yields unknown; an older mailbox can still supply brightness while phase remains unknown. `percent` is the saved user brightness, not the effective dim value. This is an observation binding only: packs must not implement their own inactivity timers or power policy. Idle overlays and consuming the wake touch still require separate UI/device validation.
