# Doorbell (`doorbell-v1`)

The front door's Nest Doorbell (battery) on a tablet: a ring wakes the tablet, chimes on its
speaker and shows the door; a person seen is a quiet banner. The live call, listening and watching
only, is `doorbell-call-v1`.

Home Assistant holds the Google link (the Nest integration, an outbound Pub/Sub subscription).
The gateway listens to Home Assistant and nothing else: it never talks to Google or the doorbell.

## Negotiation

A tablet advertises `doorbell-v1` in `actions`, after `light-state-v1` and after every other
optional action (it is last of `capability_optional_order` in `protocol/schemas/constants.json`). A gateway started without
`--doorbell` refuses a tablet that advertises it, as for any unknown action, so the gateway is
updated first. The runtime advertises it only with `--doorbell` (appliance word
`/etc/rupert-surface/doorbell` = `enabled`).

## Gateway option

`--doorbell FILE`: private JSON, owner-only like `lights.json`:

```json
{"base_url": "http://127.0.0.1:8123", "token": "<HA token>", "allow_local_http": true,
 "allowed_devices": ["rupert-kitchen-t385"],
 "doorbell": {"id": "front_door", "label": "Front door", "device_id": "<HA device id of the doorbell>",
              "events": {"chime": "event.<doorbell>_chime", "motion": "event.<doorbell>_motion"}}}
```

`id` matches `^[a-z][a-z0-9_]{0,23}$`; `label` 1 to 24 printable characters (UTF-16 units, as
the tablet counts them); `device_id` is Home Assistant's device registry id, 32 lower-case
hexadecimal digits; `events` names the doorbell's two Home Assistant event entities, both
required, each `^event\.[a-z0-9_]{1,128}$`, not the same; `allowed_devices` 1 to 4 tablets, each also in the gateway's credentials; an
`http` `base_url` needs `allow_local_http: true`. Anything else stops the gateway at start. Only
tablets in `allowed_devices` that advertised `doorbell-v1` receive anything (the `doorbell` frame
included). For a room instance: `DOORBELL=doorbell.json` in `instance.env`, staged and installed
like `tv.json`, on the same Home Assistant as the existing gateway; `refresh_gateway.sh` adds
`doorbell.py` to an installed gateway when it is staged.

## Where events come from

The gateway keeps one Home Assistant WebSocket connection (`/api/websocket`, the same token)
with two subscriptions: `subscribe_events` for `nest_event` (id 1), and `subscribe_trigger` for a
state trigger on exactly the two configured event entities (id 2,
`{"type":"subscribe_trigger","trigger":{"platform":"state","entity_id":[chime, motion]}}`), so
Home Assistant never sends the gateway any other entity's state. A trigger event is read from
`event.variables.trigger`: `entity_id`, `from_state`, `to_state`.

| Source | Kind sent to tablets |
|---|---|
| chime entity, `event_type` `doorbell_chime` | `ring` |
| motion entity, `event_type` `camera_person` | `person` |
| `nest_event` of the doorbell's `device_id`, type `doorbell_chime` / `camera_person` | `ring` / `person`, or bound (below) |
| anything else (`camera_motion`, `camera_sound`, other entities and devices, ...) | nothing |

**The entities first.** Home Assistant fires `nest_event` only after it has downloaded the clip:
measured 2026-12-09, a ring reached the gateway that way 20.8 s after the press, while the chime
entity changed 1.5 s after it. A ring is therefore a change of the chime entity whose
`to_state.state` is an ISO-8601 time with an offset, different from `from_state.state`, where
`from_state` exists (not null: an entity added on a restart, its state restored, never rings) and
was not `unavailable` or `unknown` (a reload), `to_state.attributes.event_type` is
`doorbell_chime`, and the time is within 60 s of now either way. A person is the same change of
the motion entity with `event_type` `camera_person`; `camera_motion` is nothing. Such an event is
identified by its entity and the time it reports.

**The `nest_event` after it.** A `nest_event` of the same kind for this device, arriving within
120 s of an entity-started event of that kind that has no Nest id bound yet, is bound to it (the
oldest such event, so rings close together pair in order): nothing new for the tablets; it only
brings the clip, as the update with the same tablet id. A `nest_event` with no such event (the
entity path missed it) is a new event as before, by the 60 s rule on its own `timestamp`.

**The reverse order.** An entity change of a kind for which a `nest_event` of this device started
an event within the last 120 s that is not yet bound to an entity change is bound to that event
(the oldest such) instead of ringing again. Each event binds at most one of each: one Nest id and
one entity change.

An event is new once. Home Assistant may fire one Nest id more than once: a later firing only
adds the clip. Reconnects back off from 1 s to 30 s; while disconnected the gateway reports
`available: false`. Nothing is ever polled.

Settled by the gateway (`gateway/doorbell.py`):

- `available` is true from Home Assistant's `auth_ok` and both subscriptions' successful
  `result` until the connection ends. A refused token is `available: false` and backs off like any other
  failure. After a connection that was subscribed, the next wait is 1 s again; each further
  failure doubles it (1, 2, 4, 8, 16, 30, 30 ...).
- Home Assistant pings its WebSocket clients (aiohttp heartbeat) and is answered. After 90 s
  with nothing from Home Assistant the gateway sends one WebSocket ping of its own; with nothing
  30 s after that, the connection is treated as gone. That is the transport's keepalive, not a
  request for any state.
- A message larger than 256 KiB ends the connection: with the state trigger, nothing the gateway
  subscribes to comes near it.
- For a `nest_event` that is not bound, the age is that of its own `timestamp` (the Nest event
  time); an event without one, or without a UTC offset, is dropped. The 60 s rule is for a new id: a later firing of an id the
  gateway still keeps may bring its clip whatever its age, since it never rings. A new event's
  kind and `at` are those of its first firing; a later firing changes only `clip`. A Nest id the
  gateway has let go (evicted or expired) never becomes a new event again.

## Gateway to tablet

`{"v":1,"type":"doorbell","doorbell":{"id","label","available"}}` after capabilities and on any
change of `available`.

`{"v":1,"type":"doorbell_event","event":{"id","kind","at","clip"}}`

- `id`: an opaque id of at most 64 characters `[A-Za-z0-9_-]` that the gateway derives from the
  identity that started the event: its `nest_event_id`, or its entity and reported time (never
  either itself). The gateway sends 24 characters: base64url of an HMAC-SHA256 of that identity
  under a key that exists only in the running process, so the ids of one event differ across a
  gateway restart (events are not kept across one either). A bound `nest_event` keeps the id the
  entity event was given. `kind`:
  `ring` or `person`. `at`: ISO-8601 UTC, `YYYY-MM-DDTHH:MM:SSZ`.
- A `doorbell_event` goes only to the sessions connected when it happens: an event is never kept
  back for a tablet that connects later, where it would ring again.
- `clip`: `false` until a clip is available, then `true` in a second `doorbell_event` with the
  same `id` (the tablet treats a repeat id as an update, never as a new ring).

A clip is fetched by the gateway from the attachment's `image` path (the GIF thumbnail, never
the MP4), at most 2 MiB, and kept in memory for the 8 most recent events, 15 minutes each.
Only a path of the shape `/api/nest/event_media/<device_id>/<token>/thumbnail`, for the
configured doorbell, is ever asked for (with the token, on the configured Home Assistant, no
redirects); the answer must begin `GIF87a` or `GIF89a` and arrive whole within 20 s. A failed
request (an HTTP error such as the 404 seen on 2026-12-09, or anything else) is made once more 3 s
later, under the same rules, and never a third time: after two failures that event keeps
`clip: false`.

`{"v":1,"type":"doorbell_clip","id","part","parts","data"}` answers a tablet's request: the GIF
in parts of at most 48 KiB of bytes each (base64 in `data`), `part` from 0 to `parts`-1, in
order. The gateway sends exactly 48 KiB a part (the last may be shorter), so at most 43 parts.
48 KiB is 65536 base64 characters, so a `doorbell_clip` frame is the one line that may be longer
than 65536 bytes: the gateway writes it up to 65536 + 512 bytes, and a tablet that advertises
`doorbell-v1` takes lines of up to 70000 bytes. Every other frame, both ways, keeps 65536.
Unknown or expired id, or an event whose clip has not arrived: one part, `part: 0`, `parts: 0`,
`data: ""`.

## Tablet to gateway

`{"v":1,"type":"doorbell_clip_get","id"}`: once per event id, after `clip: true`. A second request
for the same id while one is being sent closes the session. Nothing else is sent: the tablet never
acts on the doorbell.

Settled by the gateway: requests for different ids are answered one whole clip after another, in
the order asked; an id stays "being sent" from its request until its last part is written, and
more than 8 outstanding requests close the session. A request for an id whose clip was already
sent in full is answered again. Anything else (another field, an id that is not 1 to 64
characters `[A-Za-z0-9_-]`, a tablet not in `allowed_devices` or that did not advertise
`doorbell-v1`, a gateway without `--doorbell`) closes the session.

## Tablet binding

`transport.doorbell`: undefined until reported, then `{id, label, available, latest, recent}`.
`latest` is the newest event `{id, kind, at, clip, clipUrl, clipState}` or null; `recent` is the
last 8 events, newest first, in the same shape (a ring and a person often come together and each
gets its clip later, in either order, so the tablet follows both by id). `clipUrl` is a `file:` URL
of the assembled GIF in the session's runtime directory once all parts have arrived, else "".
`clipState`: `waiting` (`clip: false`), `loading` (asked for, parts arriving), `ready`, or `none`
(it will not come: `parts: 0`, not a GIF, not written, no part for 30 s, or the session ended while
it arrived). An id is asked for once, ever. Signal `doorbellEvent(id, kind)` fires once per new
event id, never for an update; ids already seen are remembered across sessions.

The tablet, on a new `ring`: wakes the screen and plays the chime once on its speaker (`paplay` in
the session, a bundled two-tone chime; not while another chime is still playing). On `person`:
nothing audible, the screen is not woken; a slim pill in the top bar that covers nothing.

The wake request is one fixed local mailbox, `/run/rupert-surface/wake-request`, written by the
runtime as the session user (`greetd`) with exactly the four bytes `ring`. The power service
(`appliance/power.py`, root) reads it about once a second and takes it only if it is a regular
file (never a link or FIFO), owned by `greetd`, exactly those four bytes; it always removes it, and
wakes the screen exactly as a tap does. It selects nothing else. The runtime, not the pack, writes
it and plays the chime, so a ring is heard even on a pack that draws nothing for it.

## Limits

- The tablet must be awake on Wi-Fi to hear the ring: on battery it sleeps and its Wi-Fi with it.
  On the charger it stays on (dim clock).
- Media depends on Google: battery doorbells send a clip preview, not a still; with notification
  settings off in the Google Home app no event is published at all.
- A `doorbell_clip` frame carries 65,536 base64 characters, longer than the 64 KiB line every other
  frame keeps to. A runtime that advertised `doorbell-v1` accepts lines of up to 70,000 bytes; the
  gateway writes only `doorbell_clip` lines past 65,536 (at most 65,536 + 512). Without
  `doorbell-v1` both limits stay as they were.
- The tablet asks for one clip at a time, in the order clips became available, and gives up on one
  that has not finished in 30 s (the gateway's own fetch limit is 20 s). It drops late parts of a
  clip it gave up on; any other unasked, out-of-order, oversized or malformed part ends the session.
