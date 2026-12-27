# One-TV keys (`tv-key-v1`)

Lets one allowed tablet press named keys on one TV through the gateway and Home Assistant.
Off by default on both sides. The gateway needs a private `--tv-config`; the tablet needs the
local word `/etc/rupert-surface/tv` set to `enabled`. Entity names, key codes and the Home
Assistant token stay on the gateway.

## Negotiation

The client adds `tv-key-v1` to the `actions` it advertises, after `light-state-v1`:
`["light-state-v1", "tv-key-v1"]`. A gateway without this contract refuses that list and
closes the session, so **the gateway is upgraded first and rolled back last**. A client that
does not advertise it is served exactly as before and never receives a TV frame.

## Gateway to tablet: `tv`

`{"v":1,"type":"tv","tvs":[{"id","available","power","muted","keys"}]}`

Sent after capabilities and whenever the row changes (state is read about every five seconds
and again after a key that changes it).

- `available` is true only while Home Assistant reports the TV plainly on or off.
- `power` and `muted` are `true`, `false` or `null`. `null` means not reported. It is never
  drawn as off. An unavailable TV has `null` for both and an empty `keys`.
- `power` is Home Assistant's state, with one exception since 2026-12-10: when the TV itself has
  just said it is on (the read made for a tap, below) while Home Assistant still says off, the
  row says `true` at once and Home Assistant's off does not take it back for 30 seconds. Home
  Assistant's own on, an off key, or the 30 seconds end the exception.
- Since 2026-12-12, where the TV has a local API: when the TV gives no answer at all (no
  connection, a timeout) to a read while Home Assistant says off, the row says `power: null`
  with `available: true` (a TV that is on can go silent on the network for a minute or more).
  It stays so until the TV answers a read, Home Assistant says on, or an off key goes out. The
  tablet draws a small amber mark and holds nothing back.
- `keys` is what may be pressed right now: the configured subset of the gateway's fixed
  list, less `mute_on` / `mute_off` while mute is not reported. Listing a key grants nothing.

A tablet that asks for the room's names also gets the TV's `name`; see [room names](room-names-v1.md).

## Tablet to gateway: `tv_key`

`{"v":1,"type":"tv_key","action_id":"<uuid>","tv":"<id>","key":"<name>"}`

One key, once. The gateway closes the session on anything the tablet could not have been
offered: an unadvertised or unlisted device, a second use of an `action_id`, another TV id, a
key outside the configured set, or any extra field. There is no way to name a service, an
entity or a raw key code.

The fixed list (`gateway/tv.py`): `power_on`, `power_off`, `power_toggle`, `volume_up`,
`volume_down`, `mute_on`, `mute_off`, `mute_toggle`, `up`, `down`, `left`, `right`, `ok`,
`back`, `home`, `play`, `pause`, `channel_up`, `channel_down`, `source`. Each is one Home
Assistant service request on the TV's media player or its remote.

Three more keys exist only on a gateway started with them, `--tv-extra-keys name,name` (it
needs `--tv-config`): `rewind` (remote code `KEY_REWIND`), `fast_forward` (`KEY_FF`) and
`play_pause` (`KEY_PLAY_BACK`). All three worked on the one TV tried (fast-forward and
rewind scan until play is pressed); they are written once,
in `EXTRA_KEYS` in `gateway/tv.py`. An opted-in key must also be
listed in the private configuration's `keys`, like any other, and a key listed there that the
gateway was not started with stops the gateway at start, as an unknown name always has. Once
both say so, the key is in the row's `keys` and is handled exactly like the others: one
request, once, through the same lane; none of the three has anything to confirm. There is no
capability string for a key: a tablet learns which keys exist only from `keys`. Without the
option the list, the row and every refusal are exactly as before.

Seven more opt-in keys open a streaming app: `app_hulu`, `app_netflix`, `app_prime`,
`app_hbo`, `app_disney`, `app_plex` and `app_youtube` (`APPS` in `gateway/tv.py`). They do not
go through Home Assistant, whose launch requests one TV ignored (by listed name and
by id). Each is one request to the TV's own local API on the home network,
`POST http://<tv>:8001/api/v2/applications/<Tizen app id>`, which opened YouTube at once in an
announced test on 2026-12-09. A gateway with an app key needs the TV's address in its private
configuration, `tv.local_api.host` (IPv4 only); without it the gateway does not start. An app
key is sent only when a read made just before sending says the TV is on; otherwise it
ends `unavailable`, unsent. It goes through the lane alone, like a power key, and the TV is
allowed eight seconds to answer `true`; anything else is `unknown`. It is never sent twice.

**The read made for a tap** (since 2026-12-10, `Tv.on_now`). Home Assistant's state trailed a
wake by 10 to 20 seconds, and every app tap in that time ended `unavailable`. Where the room's
TV has `tv.local_api.host`, the read asks the TV itself, once:
`GET http://<tv>:8001/api/v2/`, field `device.PowerState`, `on` or `standby`, with a second and a
half to answer. Where there is no local API, the TV does not answer in time, or it says anything
else, the read is Home Assistant's state as before. It is one read for one tap of a key that
depends on the answer (an app key, `power_on`); no other key causes one and nothing reads the TV
on a timer.

**A tap that needs the TV on turns it on.** Where the TV's own
`PowerState` can be read and the room offers `power_on`: an app key (or a title, tv-titles-v1)
whose read says `standby` sends the power key, reads the TV every 2 s until it says `on`, waits 3 s
and then goes, once. The power key is a toggle, so it goes only while the TV's own newest word is
`standby`; a second and last one goes if the TV still says `standby` 10 s later. A TV that does not
answer at all, the row not saying on, first gets a wake packet (Home Assistant's `turn_on`: no key,
harmless to a TV that is on) and four reads over 8 s. A key that goes through Home Assistant waits
until 20 s after our own power-off, while Home Assistant drops keys. One tap is kept at a time: a
newer app tap replaces it, `power_off` ends it, and On meanwhile sends no key of its own. In a room
whose power key goes through Home Assistant, `power_on` itself goes this way: `sent` at once, then
`confirmed` or `unconfirmed` by the TV's own word. A tablet waits 75 s for these results
(`tv_waking_result_timeout_ms`), 8 s for every other key's. Since 2026-12-13, where the gateway sends
the power key itself, a TV that answers with neither `on` nor `standby` counts as `standby` if Home
Assistant, read at that moment, says off; the second key still
waits for the TV's own `standby`. Since 2026-12-18 that does not hold for 180 s after the gateway's own
power-on key (a power-off ends it): such a TV is taken to be on, the app or title is sent and no
power key goes, because the key is a toggle and Home Assistant's off can be late.

An app key whose read got no answer at all is sent anyway (the person can see the TV),
after the hold below if a power-on just went out; the row says
`power: null` meanwhile. An answer that is neither `on` nor `standby`, or no local API, leaves
Home Assistant's word in charge, as before.

`power_on` is the ordinary power key on the TV's paired remote channel, and it is sent only
when that read says the TV is not on and the row says off (or `null` because the TV went
silent, since 2026-12-12: the person can see which way it is); otherwise it ends
`unavailable`, unsent. A tablet sends `power_toggle` for a `null` row where the TV offers it,
else `power_on`. The key is a toggle, so that read is what keeps On from turning
a TV off: a second tap on power while Home Assistant still trails the wake is no longer sent. In standby a paired Samsung TV keeps that channel open and wakes to the key; it never woke
to a wake packet, which is all Home Assistant's own turn-on sends. Power keys are allowed eight seconds for
Home Assistant's answer, other keys three: the answer to the key that woke the TV took 2.5.

## Gateway to tablet: `tv_result`

`{"v":1,"type":"tv_result","action_id":"<uuid>","outcome":"<outcome>"}`

Every key gets exactly one first result, carrying its own id:

| Outcome | Sent to the TV? | Meaning |
|---|---|---|
| `refused` | no | The lane was full, or the key is not offered right now |
| `expired` | no | It waited more than a second, a key ahead of it had an uncertain result, or it was held across a power-on and a newer tap took its place |
| `unavailable` | no | The TV stopped being available while the key waited, On was asked of a TV not reported off, or an app was asked of a TV that is not on (after its one second attempt, if it was held) |
| `sent` | yes | Home Assistant accepted the request. Not proof the TV acted |
| `unknown` | maybe | The request timed out or failed. It may or may not have reached the TV |

`power_on`, `power_off`, `mute_on` and `mute_off` may get one more result after `sent`:
`confirmed` if a state read begun afterwards reports the requested value within about twenty
seconds (for `power_on`, the row's `power` as above, so the TV's own word counts), otherwise
`unconfirmed`. Other keys have nothing to confirm against and end at
`sent`. A result goes only to the session that sent the key; a reconnected tablet receives
none of the old session's results.

## The lane

One ordered lane per TV, separate from the light commands: requests begin in order and at
least 250 ms apart, at most four awaiting Home Assistant's answer at once, at most four
waiting to begin, a one-second limit on waiting. A power key goes alone: it begins only when
no answer is outstanding and nothing begins until its own is in.

Why more than one at a time: Home Assistant's Samsung integration answers each key a fixed
second after the key has already gone to the TV (measured at 1.02 s for every key), so a
lane that waited for each answer delivered one key a second and dropped quick taps. A disconnect
drops what that tablet had waiting. An `unknown` result drops everything that has not yet begun.
**Nothing is ever sent twice** (but for the one second power key above, sent only to a TV that still says `standby`): no retry after a timeout, a refusal, a failed confirmation, a
reconnect or a gateway restart. These numbers are starting bounds, not measured TV limits.

### One request held across a power-on (since 2026-12-10)

For 20 seconds after a power-on went out (`power_on`, or `power_toggle` of a TV not reported
on), an app key whose read says the TV is not on yet does not end `unavailable`. The gateway
holds that ONE request, answers nothing yet, and 4 seconds later makes its one second attempt:
the read again, then the send (`sent`) or the honest `unavailable`. There is never a third.

- Only one request is held. A newer app or power tap takes its place, and the older one ends
  `expired`, unsent. Ordinary keys (arrows, volume) go as before and do not disturb it.
- An app tapped while the power key's own answer is still awaited (2.5 s) waits behind it, as
  every key does behind a power key; it is not dropped as late at one second but goes on to the
  read and the hold. Ordinary keys behind a power key still expire at one second.
- A held request ends with its tablet's session (nothing is sent, no result), with an `unknown`
  result of any key (`expired`), and with the gateway: nothing is kept across a restart.
- Its first result still arrives in time for the tablet, which gives a key up after eight
  seconds: about four seconds after the tap, six when it was tapped at once after power.
- No new frame, field or outcome word: a tablet on the runtime in service sees a `tv_result`
  that came later than usual.
- Trace stages: `held`, `held_attempt`, `held_dropped` (`reason`: `replaced`, `session`,
  `uncertain`); every read for a tap is `on_read` with `source` `tv` or `home_assistant`.

## Tablet binding

- `transport.tvs`: undefined until a `tv` frame arrives in this session, then rows of
  `{id, available, enabled, power, muted, keys, lastKey, lastOutcome}`. `enabled` is false
  while disconnected. `lastOutcome` is `idle`, `sending` or the newest key's latest outcome.
- `transport.tvKey(id, key)`: false when nothing was sent (not connected, key not listed,
  five keys already waiting). True means handed to the gateway.
- `transport.tvResult(action, key, outcome)`: every result above. A key with no result in
  eight seconds, or still waiting when the session is lost, is reported `unknown` once and a
  later answer for it is ignored.

## Limits

- The Home Assistant token has its owner's permissions. The one-TV, fixed-key restriction is
  enforced by this gateway, not by an entity-scoped credential.
- `sent` and `confirmed` are Home Assistant's account. Physical behaviour is qualified
  separately, key by key, before a key is added to the private configuration.
- The remote key codes are the Samsung integration's. Another integration needs its own
  review of `gateway/tv.py`.

## What is on the TV, and its recents (`tv-app-v1`)

A client that advertises `tv-key-v1` may also advertise `tv-app-v1`, after it and last:
`["light-state-v1", …, "tv-key-v1", "tv-app-v1"]`. A gateway that does not know it refuses the
list, so the gateway is upgraded first. A gateway with no app key never sends anything for it.

### Gateway to tablet: `tv_apps`

`{"v":1,"type":"tv_apps","tv":"<id>","front":"app_netflix"|null,"recent":[{"app","at"}],"pins":[{"label","app"}]}`

Sent after the `tv` row to a session that advertised it, and whenever it changes.

- `front` is the opted-in app the TV shows now, read from the TV's own per-app status
  (`GET …/applications/<id>`, field `visible`) about every five seconds while Home Assistant
  reports the TV on, and a few times just after an app key. `null` when none of them is in front
  or the TV is not on. A failed read changes nothing (one TV's API gave a
  malformed answer about every five minutes). It is an app, never a title: the TV does not
  report what is playing inside an app. That reading is off in every room since 2026-12-09
  (it crashed the TVs' apps): `front` is then what was sent from this gateway. An app key or a
  title opened in an app sets it; HOME, SOURCE, power off or the TV reported off clear it
  (since 2026-12-12). What the TV's own remote does is not seen.
- `recent` lists the apps that have been in front, newest first, at most eight, each once, with
  the UTC time (`YYYY-MM-DDThh:mm:ssZ`) it last came to the front, whatever remote opened it.
- `pins` are written by hand on the gateway: a label of 1 to 40 UTF-16 units (an emoji is two,
  as the tablet counts; since 2026-12-10 the gateway counts the same way) with no control
  characters, and the app it opens. At most eight. A tablet cannot add or change one.
- Both are kept in the gateway's `--tv-recents FILE` (owner-only JSON
  `{"version":1,"recent":[…],"pins":[…]}`), so a restart keeps them; a file that is not exactly
  that stops the gateway at start.

### Tablet to gateway: `tv_recent_remove`

`{"v":1,"type":"tv_recent_remove","tv":"<id>","app":"<app key>"}`

Takes one app out of `recent`; the gateway sends the new `tv_apps`. An app that is not there
now changes nothing. Another TV, an app key this gateway does not have, a session that did not
advertise `tv-app-v1`, or any extra field ends the session. Opening an app from a recent or a
pin is the ordinary `tv_key` for its app key.
