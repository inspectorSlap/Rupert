# Grid typing (`tv-grid-v1`)

Lets a tablet's keyboard slider (`runtime/system/TvKeyboard.qml`) have a line spelled into a TV
app's own on-screen letter grid: the gateway presses the TV's arrow keys and Select through the
existing key lane (`tv-keys-v1`), from a reviewed map of that app's grid. Engine: `gateway/tv_grid.py`; schema:
`protocol/schemas/tv-grid-v1.json`; maps: `gateway/tv-grids/` and
`docs/tv-grid-mapping.md`.

**Status, 2026-12-10: designed and built offline, not wired.** `tv-grid-v1` is not in
`constants.json`'s capability order and every message's `x-validated-by` is empty: no session
can negotiate it, no gateway handles it, no tablet sends it. The wiring steps are at the end of
the design document.

## Why its own contract, not more of `tv-text-v1`

- **`tv-text-v1` is live** on the bedroom tablet, and a runtime ends its session on a frame or a
  field it does not know. A new capability string is the only way an existing tablet is certain
  never to see a grid frame; `tv-text-v1`'s four messages, its outcomes and its place in the
  capability order are unchanged.
- **It is a different path.** Text goes over the gateway's own paired connection to the TV, in
  its own lane, and never touches Home Assistant. A grid run goes through Home Assistant and the
  TV key lane, shares that lane with the remote, takes many seconds, reports progress and can be
  cancelled. Its outcomes are a run's (`cancelled`, how far it got), not a write's.
- **Each can exist without the other.** Text needs the TV paired as "Rupert keyboard"; grid typing
  needs maps and the TV's keys. It requires `tv-key-v1` only.

## Negotiation (when wired)

The client advertises `tv-grid-v1` after `tv-text-v1` (where present) and before
`doorbell-call-v1`, which stays last; it requires `tv-key-v1`. Only a gateway with at least one
reviewed map for one of its TV's app keys takes it (context `tv.grid`: those app keys); any
other gateway refuses the list. So the **gateway is upgraded first and rolled back last**. A
client that does not advertise it is served exactly as before.

## Gateway to tablet

### `tv_grid_state`

`{"v":1,"type":"tv_grid_state","tv":"<id>","apps":[{"app":"app_netflix","chars":"abc… ","home":true}],"place":null}`

Sent after `tv_apps` to a session that advertised it, and when it changes.

- `apps`: the apps this gateway has a reviewed map for. `chars` is every character that grid can
  type (a space is in it when the grid has a space key); the tablet dims the others. `home` is
  true when a lost place can be found again without reopening the app's search.
- `place`: `null`, or `{"app","typed"}` when the gateway holds **this session's** place on that
  app's grid: where it left the cursor, and a line of `typed` characters. Never the line itself.
  Held for 120 seconds after a clean run; another session sees `null`.

### `tv_grid_progress`

`{"v":1,"type":"tv_grid_progress","action_id":"<uuid>","keys":31,"of":62,"typed":7}`

To the session that asked, while its run goes: once when the run begins (`keys: 0`) and after
each Select that Home Assistant accepted. `keys` of `of` are accepted; `typed` characters of the
requested line are in place.

### `tv_grid_result`

`{"v":1,"type":"tv_grid_result","action_id":"<uuid>","outcome":"<outcome>","typed":7}` with
`reason` (and `unsupported`) where the table says. Every `tv_grid` gets exactly one.

| Outcome | Keys sent? | Meaning | `reason` |
|---|---|---|---|
| `refused` | none | Turned down before any key | `busy` (a key is in the lane, or a run is going), `tv-off`, `keys` (the TV does not offer an arrow or Select), `no-map`, `not-in-front`, `no-answer` (the one read of the TV failed), `unsupported` (+ `unsupported`: the characters the grid has no key for), `empty`, `too-long` (over 400 keys), `no-place`, `no-home`, `no-delete` |
| `sent` | all | Home Assistant accepted every key. Not proof the app typed it | — |
| `cancelled` | some | Stopped: `typed` characters are in place and every key handed over was accepted | `tablet` (its own cancel; the place is kept), `key` (another key went to the TV; the place is dropped) |
| `not-sent` | some or none | The lane did not send a key, or the run's time ran out; nothing after it was sent | `expired`, `unavailable`, `lane`, `time` |
| `unknown` | maybe | A key's request failed or timed out: it may or may not have reached the TV. The cursor's place is not known | — |

`typed` is 0 for `refused`. Nothing is ever sent twice: no retry after any outcome, a reconnect or
a restart. A reconnected tablet receives none of the old session's frames.

## Tablet to gateway

### `tv_grid`

`{"v":1,"type":"tv_grid","action_id":"<uuid>","tv":"<id>","app":"app_netflix","from":"start","text":"lanterns adrift"}`

- `text`: 1 to 40 UTF-16 units, no control character. The gateway normalises it to the grid's
  keys (case, accents, spaces) and refuses the run if any character has no key.
- `app`: one of `tv_grid_state.apps`.
- `from`, where the cursor is: `start` (the app's search screen was just opened: empty line,
  the map's start key), `place` (where the gateway's last run for this session left it; only
  what differs is deleted and typed), `home` (somewhere on the grid: the map's home keys, the
  line emptied, the whole line typed).

One request once. An `action_id` used twice, another TV, an app that was not offered, a text out
of bounds or any extra field ends the session. There is no way to name a key, a key sequence, a
cell or a delay: the tablet says what to type, never how.

### `tv_grid_cancel`

`{"v":1,"type":"tv_grid_cancel","tv":"<id>","action_id":"<uuid>"}`

No further key of that run is handed to the lane. A run that is not this session's or not in
progress changes nothing. The run's one result follows (`cancelled`, or `sent` if it had finished).

## What the gateway does with a `tv_grid`

In this order; the first that fails is the refusal, and nothing has been sent:

1. A run is already going: `busy`. No map: `no-map`. Normalise: `unsupported`, `empty`.
2. Plan from `from`: `no-place`, `no-home`, `no-delete`; more than 400 keys: `too-long`. A line
   already in place from its place is `sent` with no key.
3. The lane has a key waiting or awaiting its answer: `busy`.
4. One fresh Home Assistant state read: the TV does not report on: `tv-off`. The TV does not
   offer a needed key: `keys`.
5. **The one read of the TV**: `GET /api/v2/applications/<app id>` on the TV's local API, once,
   for the named app only. `visible` false: `not-in-front`. No answer or a malformed one:
   `no-answer`. Never repeated, never on a timer.
6. The lane again (a remote key may have arrived meanwhile): `busy`.

Then the run. Each key is handed to the TV's lane as a tablet's key is (`tv.Tv.submit`): the next
only after the map's delay since the one before (`key_ms` after an arrow, `select_ms` after
Select; never under the lane's 250 ms), only once the one before has left the lane's queue, and
never with more than **three** of the run's keys awaiting Home Assistant's answer (the lane
allows four). A key outcome other than `sent`, a cancel, another key on the TV or 240 seconds
stops it; keys already with the lane are waited for (six seconds at most, then `unknown`) and
never recalled.

Any `tv_key` that is not volume or mute, from any session, while a run is going cancels the run
(`key`) before that key is queued, and drops the place.

## Limits

| Constant | Value |
|---|---|
| `tv_grid_text_units_most` | 40 |
| `tv_grid_keys_most` | 400 |
| `tv_grid_window` (keys awaiting an answer) | 3 |
| `tv_grid_answer_seconds` | 6 |
| `tv_grid_run_seconds_most` | 240 |
| `tv_grid_place_seconds` | 120 |
| `tv_grid_result_timeout_ms` (tablet: no result by then is `unknown` once) | 250000 |
| map: `tv_grid_key_ms_least` / `_most`, `tv_grid_select_ms_most` | 250 / 1000, 2000 |

- `sent` is Home Assistant's account of each key. Whether the app typed the line is seen on the
  TV; the gateway never reads the app's line.
- The place is a belief. A key from the TV's own remote is invisible to the gateway.
- The TV lane's trace names each key of a run, as it does a remote's. The line, its characters
  and its length are never logged.

## Tablet binding (when wired)

- `transport.tvGrid`: undefined until a `tv_grid_state` arrives in this session, then
  `{tv, apps, place}`.
- `transport.tvGridSend(id, app, from, text)` / `transport.tvGridCancel(id)`: false when nothing
  was sent (not connected, not offered, a run already out).
- `transport.tvGridProgress(action, keys, of, typed)` and `transport.tvGridResult(action, outcome,
  typed, reason, unsupported)`. A run with no result in 250 seconds, or out when the session is
  lost, is reported `unknown` once.
