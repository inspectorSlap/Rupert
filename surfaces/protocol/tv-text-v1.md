# Typing into the TV (`tv-text-v1`)

Lets a tablet's keyboard slider (`runtime/system/TvKeyboard.qml`) put a line of text into the text
box a TV has open, through the gateway's own keyboard connection to that TV (`gateway/tv_text.py`).
Schema:
`protocol/schemas/tv-text-v1.json`.

**Status, 2026-12-10: wired, not deployed.** `tv-text-v1` is in `constants.json`'s capability
order (after `doorbell-v1`, before `doorbell-call-v1`; it requires `tv-key-v1`). A gateway takes
it only with the keyboard path to its TV (`gateway/capabilities/tv_text.py`: `room.json`
`"tv_text": true` under the TV and the private `tvtext.json` beside it, or `--tv-text FILE`;
the context flag `tv.text`); any other gateway refuses a session that advertises it. The
runtime advertises it only with its feature `tv-text` (and `tv`).

## Negotiation

The client advertises `tv-text-v1` after `tv-key-v1` (it requires it), in the place the capability
order gives it, and only to a gateway started with the keyboard path for its TV; any other gateway
refuses the list, as `doorbell-v1` is refused by a gateway without the doorbell. So the **gateway
is upgraded first and rolled back last**. A client that does not advertise it is served exactly as
before and never receives a text frame.

## Tablet to gateway

### `tv_keyboard`

`{"v":1,"type":"tv_keyboard","tv":"<id>","open":true|false}`

The slider opened (the gateway may connect to the TV now) or the tablet is done with the keyboard
(the panel dimmed, the TV page was left): the gateway closes the connection. Hiding the slider
is not closing; the connection stays until `open: false` or the idle limit. A second `open: true`
while open only renews the idle limit. Another TV, a session that did not advertise the
capability, or any extra field ends the session.

### `tv_text`

`{"v":1,"type":"tv_text","action_id":"<uuid>","tv":"<id>","action":"send","text":"<line>"}`
`{"v":1,"type":"tv_text","action_id":"<uuid>","tv":"<id>","action":"end"}`

- `send` puts `text` into the TV's open text box: 1 to 200 UTF-16 units (an emoji is two, as the
  tablet counts), no control character (U+0000–U+001F, U+007F; no newline), no lone surrogate.
- `end` ends the input (Samsung closes its keyboard and runs the search). It has no `text`.

One request once. An `action_id` used twice, another TV, a text out of bounds, `text` on `end` or
any extra field ends the session. There is no way to name a Samsung command, a key or an app.

## Gateway to tablet

### `tv_text_state`

`{"v":1,"type":"tv_text_state","tv":"<id>","link":"<link>","field":true|false|null}`

Sent to the session that holds the keyboard, after `tv_keyboard open` and whenever it changes.

| `link` | Meaning |
|---|---|
| `closed` | no connection (closed by the tablet, the idle limit, the TV, or never opened) |
| `connecting` | opening the connection with the stored token |
| `pairing` | opening it with no token yet, on a gateway set to pair from the tablet: the TV shows its Allow prompt (up to 30 s). Otherwise pairing is done once with `tv_text.py pair` |
| `open` | connected and allowed; text can be sent |
| `refused` | the TV refused this client (`ms.channel.unauthorized`: Deny, or removed from its device list), its certificate is not the one pinned at pairing, or the gateway holds no token for it and is not set to pair from the tablet |
| `unavailable` | the TV did not answer (off, asleep, not on the network) |

`field` is what the TV last said about its own keyboard on this connection: `true` after
`ms.remote.imeStart`, `false` after `ms.remote.imeEnd`, `null` until it has said either, and
always `null` unless `link` is `open`. `field: true` is what may raise the slider by itself.

### `tv_text_result`

`{"v":1,"type":"tv_text_result","action_id":"<uuid>","outcome":"<outcome>"}`

Every `tv_text` gets exactly one result, to the session that sent it:

| Outcome | Written to the TV? | Meaning |
|---|---|---|
| `refused` | no | Turned down at once: the keyboard is not open for this session, the link is not `open` and cannot be opened now (at most four connection attempts a minute), or one request is already waiting |
| `not-sent` | no | Taken, then not sent: the connection was lost, closed or could not be opened while it waited, or it waited more than a second behind another request |
| `sent` | yes | The whole command was written to the TV's connection. Not proof the TV typed it |
| `unknown` | maybe | Writing failed or timed out part-way; it may or may not have reached the TV |

Nothing is ever sent twice: no retry after `unknown`, `not-sent`, a reconnect or a restart. A
reconnected tablet receives none of the old session's results.

## The gateway's keyboard connection

One per TV, owned by the session that opened the keyboard (a second tablet's `tv_keyboard open`
takes it over; the first is sent `link: closed`).

- **Opened** only by `tv_keyboard open: true`, or by a `send` / `end` while the keyboard is open
  and the link has dropped. **Never a poll, never a reconnect loop**; at most four connection
  attempts a minute per TV.
- **Closed** by `tv_keyboard open: false`, by the session ending, by the TV, or after **120
  seconds** with no `tv_keyboard open`, no `tv_text` and no event from the TV.
- **Its own lane**, apart from the key lane (`tv-keys-v1`): one request written at a time, at least
  250 ms apart, one more may wait, a third is `refused`; a request waiting behind another is
  `not-sent` after one second; one waiting for the connection to open waits for that (at most
  five seconds, or the pairing prompt's thirty).
- **The Samsung side**: `wss://<tv>:8002/api/v2/channels/samsung.remote.control` with the client
  name "Rupert keyboard" and the stored token; `send` is `ms.remote.control` `SendInputString`
  (the UTF-8 text in base64; the first text of an input is preceded by the
  `custom.remote.textReceived` broadcast, as the `samsungtvws` library does); `end` is
  `SendInputEnd`. The token, certificate and pairing rules are in
  `gateway/tv_text.py`.

## Tablet binding

- `transport.tvText`: undefined until a `tv_text_state` arrives in this session, then
  `{tv, link, field}`; `link` is `closed` while disconnected.
- `transport.tvKeyboard(id, open)`: false when nothing was sent (not connected, not offered).
- `transport.tvTextSend(id, text)` / `transport.tvTextEnd(id)`: false when nothing was sent (not
  connected, not offered, a request already out). True means handed to the gateway.
- `transport.tvTextResult(action, outcome)`: every result above. A request with no result in eight
  seconds, or out when the session is lost, is reported `unknown` once.

## Wiring steps (done 2026-12-10; kept as the record of what wiring meant)

1. Schema: set `x-validated-by` to `["gateway"]` on `tv_keyboard` and `tv_text`, `["runtime"]` on
   `tv_text_state` and `tv_text_result`; add `tv-text-v1` to `constants.json`
   `capability_optional_order` (after `doorbell-v1`, before `doorbell-call-v1`, which stays last)
   and `capability_requires` (`"tv-text-v1": "tv-key-v1"`); extend `rule_capabilities_actions` so
   `tv-text-v1` is refused by a gateway without the keyboard path (a `tv.text` context flag, which
   the gateway harness and `server.Gateway.context` then report); update the gateway tests that
   pin the last optional capability; regenerate.
2. Gateway: register `tv_keyboard` and `tv_text` with the capability registry (checked by the
   generated validators), give each TV with `tv.text` in its private configuration a
   `tv_text.Keyboard` (`notify` writes `tv_text_state` to the owning session; `open`, `close`,
   `request` and `session_ended` are coroutines that may take seconds, so each runs in a task of
   its own, never in the session's read loop; `request`'s return value is the one
   `tv_text_result`), close it on session end and at shutdown (`Keyboard.shutdown`);
   `--tv-text` (or the registry's equivalent) off by default; installers carry `tv_text.py`;
   `refresh_gateway.sh` and its rollback learn the file.
3. Runtime: `transport.cpp` advertises `tv-text-v1` only with the local word `tv-text` enabled,
   parses the two frames against `protocol_limits.h`, and exposes the binding above; the
   `protocol-frames-check` learns the two messages.
4. Shell: a `TvKeyboard` on every pack's TV page (`theme: Tokens`, `sheet:` the page colour), the
   KEYBOARD key on `TvRemote.qml` (shown only when the binding is present), its icon in
   `runtime/system/assets/generate.py`; pack tests for the key's gating and one send.
5. Simulator renders of every state, looked at by a person; pairing on each TV with a person there
   (design README); then the tablets, gateway first.
