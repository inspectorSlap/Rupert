# Doorbell call (`doorbell-call-v1`): listen and watch, no talk

Answer on the ring card: the tablet shows the door live and plays its sound. Talking back is not
possible: Google's Smart Device Management API refuses any offer that sends audio to the doorbell
("Offer audio must be recvonly", measured 2026-12-09), so the tablet
says "Talk: use the Google Home app".

The gateway holds the WebRTC session with Home Assistant, which holds Google's. The tablet never
talks to Google, Home Assistant or the doorbell, and nothing it sends reaches them except the
request to start and the hang-up.

## Negotiation

A tablet advertises `doorbell-call-v1` as the last of its `actions`, right after `doorbell-v1`
and only with it (`capability_last`, after every one of `capability_optional_order` in
`protocol/schemas/constants.json`). A gateway
without `--doorbell` refuses it, as it refuses `doorbell-v1`; so does a gateway older than this
contract. The runtime advertises it only with `--doorbell --doorbell-call` (appliance word
`/etc/rupert-surface/doorbell` = `call` in place of `enabled`), so the gateway is updated first.

## Gateway configuration

The same private `--doorbell` file, with one more top-level field:

```json
{"base_url": "...", "token": "...", "allow_local_http": true, "allowed_devices": [...],
 "doorbell": {...}, "camera": "camera.<the doorbell's camera entity>"}
```

`camera` matches `^camera\.[a-z0-9_]{1,128}$`; anything else stops the gateway at start. It is
optional and read (and removed) by `server.py` before `doorbell.py` sees the rest, so a file
without it still loads and a file with it loads with any `doorbell.py`. Without it the gateway
still accepts `doorbell-call-v1` and tells the tablet `answerable: false`.

The gateway needs aiortc and PyAV on the Pi (Debian `python3-aiortc`, `python3-av`, installed
2026-12-09) and `doorbell_call.py` beside `server.py`; `refresh_gateway.sh` adds it when staged.

## Gateway to tablet

`{"v":1,"type":"doorbell_call_ready","answerable":true|false}`: once, right after the `doorbell`
frame that follows capabilities. False: no camera configured. Answer is offered only when it is
true and the doorbell is `available`.

`{"v":1,"type":"doorbell_call","call","state","reason"}`: the call's state, only to the session
that asked for it.

| `state` | `reason` | Meaning |
|---|---|---|
| `connecting` | `""` | The gateway is setting it up (Google wakes the doorbell: seconds) |
| `live` | `""` | Sound or picture is arriving; frames follow |
| `ended` | `hangup` / `limit` / `stream` / `gateway` | The tablet hung up; 5 minutes passed; the stream ended (nothing for 10 s, or Google, Home Assistant or the connection ended it); the gateway is stopping |
| `failed` | `busy` / `unavailable` / `refused` / `timeout` / `error` | Another call is in progress; no camera; no ring or person at the door within the call window (below), or Home Assistant or Google refused; nothing within the setup time (75 s); anything else |

`ended` and `failed` are final: nothing more comes for that call.

`{"v":1,"type":"doorbell_call_video","call","seq","jpeg"}`: one picture, a baseline JPEG (base64)
400 px wide, the camera's proportions, at most 8 a second and at most 47,104 bytes (so every
frame stays within the 65,536-byte line). `seq` counts from 1; a gap means pictures were skipped.

`{"v":1,"type":"doorbell_call_audio","call","seq","pcm"}`: 100 ms of sound, 16 kHz 16-bit
little-endian mono PCM (3,200 bytes; base64), in order.

While the tablet's session has more than 96 KiB waiting to be sent, pictures are skipped; past
192 KiB, sound too. A slow link loses frames; it never builds up delay at the gateway.

## Tablet to gateway

`{"v":1,"type":"doorbell_call_start","call"}`: `call` is a new UUID (lower-case, as `event_id`).
`{"v":1,"type":"doorbell_call_end","call"}`: the hang-up.

A start while any call is in progress at the gateway (this tablet's or another's) is answered
`failed`, `busy`; a start without a camera `failed`, `unavailable`; a start outside the call
window `failed`, `refused`.

### The call window

A call starts only within a few minutes of something at the door: the gateway takes a
`doorbell_call_start` for `--doorbell-call-window` seconds (default 180, 0 to 3600; 0 means no call
ever starts) after it told the tablets of a ring or of a person seen (`doorbell_event`, kinds
`ring` and `person`; the Answer button is on both cards). The window runs from the first telling of
each event; the same event told again when its clip arrives does not move it. Outside the window
the start is answered `failed`, `refused` at once: no worker is started and nothing is asked of
Home Assistant or Google, and the gateway logs `call_refused` with reason `no-recent-ring`
(content-free). A call already live is not cut off when the window closes; it ends as any call
does (hang-up, five minutes, stream). The window is per gateway, not per tablet: a ring told to
any of its tablets opens it for each of them. The wire is unchanged (`refused` was always a
reason the runtime takes), so no runtime change is needed; the tablet shows it as "GOOGLE SAID
NO", which a later runtime may word better. An end for anything but this session's call in progress changes nothing (the
call may have ended a moment before). A field missing or extra, a call id that is not a UUID, or
either message from a tablet that did not advertise the contract, is not in `allowed_devices`, or
to a gateway without the doorbell, ends the session.

## Settled by the gateway (`gateway/doorbell_call.py`)

- One call at a time across the gateway. A call ends on the tablet's hang-up, its session ending
  (nothing more is sent), 5 minutes after it went live, 10 s with nothing from the door, a failure
  at Home Assistant or Google, or the gateway stopping. Nothing is ever started again by itself.
- Each call is one worker process (`doorbell_call.py --worker`, the private settings on stdin, its
  stderr discarded), stopped with SIGTERM and killed 3 s later if it is still there; the next call
  waits until it has gone. Its records to the gateway: one kind byte, a 4-byte length, at most
  64 KiB: state, JPEG, PCM, and content-free metrics that the gateway logs.
- The worker opens one Home Assistant WebSocket with the doorbell's token, sends
  `camera/webrtc/offer` for the camera (audio and video receive-only, then a data channel, as
  Google requires), and takes the answer and Google's candidates (written without their component
  field; it adds it). It closes that WebSocket when the call ends, which closes Google's stream.
- Setup: Google's answer within 15 s and the first sound or picture within 40 s after it. If
  either fails, it tries once more (after 1 s) if at least 10 s of the 75 s setup time are left;
  never a third time. Once live it never reconnects.
- Picture: software H.264 decoding with slice threads, swscale's area filter to 400 px, FFmpeg's
  MJPEG encoder at a fixed quantizer (8, about quality 60; coarser if a picture is too large).
  Sound: Opus decoded by PyAV's libopus decoder (aiortc's own asserts on the doorbell's 60 ms
  frames), resampled to 16 kHz mono.
- Receiver feedback that aiortc does not send by itself: transport-wide congestion control
  feedback every 100 ms, an estimate of 2 Mbit/s (REMB) every second, and a key-picture request
  (PLI) every second until the first picture or after 2 s without one. H.264 High and Main are
  offered before Baseline.

## Tablet binding

`transport.doorbellCall`: undefined unless the gateway sent `doorbell_call_ready` in this session;
then `{ answerable, call, state, reason, since }`: `state` `idle` | `connecting` | `live` | `ended`
| `failed`, `since` the uptime in ms when it entered that state (for `m:ss`). `answerable` is
false while a call is in progress. `transport.doorbellCallFrame` is a `file:` URL of the newest
picture (written to the session's runtime directory, three names in turn), "" before the first;
`transport.doorbellCallLevel` 0 to 1, the loudness of the last 100 ms of sound. Each has its own
change signal, so a picture never re-evaluates the rest of the interface.

`transport.doorbellAnswer()` starts a call (false: not offered now); `transport.doorbellHangUp()`
ends it. A lost session ends the call on the tablet (`ended`, `stream`) and nothing is sent for it.

The runtime, not the pack, plays the sound: `paplay --raw --format=s16le --rate=16000 --channels=1
--latency-msec=200` started with the first chunk and stopped with the call; while more than 300 ms
are waiting for it, new sound is dropped. While a call is live the runtime writes the wake mailbox
(`ring`) every 60 s, so the screen stays awake (the power service dims after 120 s untouched).

## Limits

- Sound and picture come from Google through the Pi: Google wakes the battery doorbell first
  (3 to 15 s, measured 2026-12-09), and a live view runs its battery.
- No talking back: Google refuses it. The Google Home app can.
- Measured 2026-12-09 in five sessions from the Pi: Google answered, ICE connected and the door's
  sound arrived every time; Google sent no picture to aiortc without receiver feedback. The
  feedback above is the fix of a browser's receiver; whether Google then sends the picture was
  not measured (the live budget was spent). Until it does, the call is sound only: the tablet
  shows "Picture not available" over the dark frame.
