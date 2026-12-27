# Room level, tone and scenes (`light-group-v1`)

Lets the one allowed tablet set a level, a named tone or a named scene on the lamps the
gateway's lighting adapter already controls. Off by default on both sides: the gateway needs
`--light-group <id>` beside its existing lighting configuration, and the tablet needs the
local word `/etc/rupert-surface/lightgroups` set to `enabled`. It adds no lamp, no credential
and no private file.

"The lamps" below are the room's lamp group. On a gateway started without
`--light-group-members` that is every light of the lighting configuration, as it always was.
A configuration may bind a third light, such as a wall dimmer that takes only a brightness;
the gateway then refuses to start with `--light-group` unless `--light-group-members id,id`
names the lights (control ids from the configuration) that are the group. The value is read
strictly at start, like `--light-scenes`: no spaces, no empty item, no id twice, each a bound
light, at least one. Level, tone, scenes and room power are then read from, sent to, waited on
and recorded for those lights only; a light outside the group is never part of a group
command, whether it is on, off or unavailable, and the room row and scene rows do not depend
on it. It keeps its own on/off cell (`light-actions-v1`), with that path's one bounded second
attempt, and shares the one-request-at-a-time bound with everything else. The ledger key of a
group command names the group's lamps, so without the option it is exactly what it was.

A gateway started with `--room-scenes FILE` has whole-room scenes in place of these lamp-only
ones (a lamp level and tone and the room's other light, some only in a season), and with
`--light-ceiling-group ID` that other light as a second group row. Both are opt-in and change
nothing on the wire beyond a second row; see [room scenes](room-scenes-v1.md).

A tablet that asks for the room's names gets a few more fields in the group and scene rows
(which lights a group has, a scene's words, season and levels); see [room names](room-names-v1.md).

## Negotiation

The client advertises `light-group-v1` after `light-state-v1` (and before `tv-key-v1` if it
has that too). A gateway without this contract refuses the list and closes the session, so
**the gateway is upgraded first and rolled back last**.

A client that has `light-group-v1` may add `light-room-v1` straight after it: it then takes
the two extra room fields and may ask for room power (see "One request for the room"). The
bedroom runtime advertises both whenever its room word is `enabled`, so a gateway older than
`light-room-v1` refuses it: the same order applies.

## Gateway to tablet: `light_groups`

`{"v":1,"type":"light_groups","groups":[group],"scenes":[scene, ...]}`, after capabilities and
whenever it changes (the lamps are read about every three seconds). One group row, the lamps;
a gateway with a ceiling group (`room-scenes-v1`) adds a second. Never more than two group rows
or eight scene rows: the tablet ends the session on a frame with more.

Group: `{id, available, dimmable, any_on, level, mixed, tone, tones}`

- `available`: at least one lamp of the room reports plainly on or off. A lamp that does not
  (switched off at the wall) is left out of every field below and skipped by every request:
  one lamp shut off by hand must not make the room fail.
- `any_on`: at least one lamp is on. Level and tone can only be set while it is.
- `level`: 1 to 100, only when every lit lamp reports a brightness and they agree within
  three points; otherwise `null`. `mixed` is true when they report and disagree. Lamps are
  never averaged, and a lamp that reports no brightness is never given one.
- `tone`: one of `tones` when every lit lamp reports that named value, otherwise `null`. A
  colour between two names is not rounded to one.
- `tones`: the names that may be asked for.

Scene: `{id, available, active}`. `active` is the gateway's judgement that every lamp that is there reports
what the scene sets. It is never inferred from a request.

The scene rows are the gateway's scene set, in its order: this is the only way a tablet learns
which scenes exist. What each one sets stays on the gateway.

### A gateway's own scene set

A gateway started with `--light-scenes name=level,name=level` (it needs `--light-group`) has
that set in place of the default four, for example a second room's instance with
`--light-scenes movie=25,game_day=80,bright=100,all_off=0`. Each scene is the same kind of
thing as a default one: one level from 0 (off) to 100 for every lamp of the room, no tone, and
every rule below (the whole room or nothing, one request with a room entity, the ledger, the
one bounded second attempt) applies unchanged. The value is read strictly when the gateway
starts and a bad one stops it there: 1 to 8 scenes, each name a lower-case letter then up to
23 lower-case letters, digits or underscores, a whole level with no sign or leading zero, no
name twice. Eight scenes and 24 characters are the bounds the tablet runtime already enforces
on this frame (`runtime/transport.cpp`). A scene outside the gateway's set is like any other
unknown value: the session closes and nothing is sent. Without the option the set is exactly
`morning`, `evening`, `night`, `all_off`, as in the table below.

## Tablet to gateway: `light_set`

`{"v":1,"type":"light_set","event_id":"<uuid>","group":"<id>","kind":"level"|"tone"|"scene","value":...}`

| Kind | Value | What is sent to Home Assistant |
|---|---|---|
| `level` | integer 1 to 100 | `brightness_pct`, to each lamp that is on |
| `tone` | `candle` 2000 K, `warm` 2700 K, `neutral` 4000 K, `daylight` 6500 K, `red`, `green`, `blue`, `purple` | one colour temperature or one RGB value, to each lamp that is on |
| `scene` | `morning` 30%, `evening` 70%, `night` 5%, `all_off`; or the gateway's own set | on at that level, or off, to both lamps. No tone is sent |

The tablet cannot name an entity, a service, a kelvin value or an RGB value. Anything else
closes the session. Level and tone never turn a lamp on: they go only to lamps that report on
when the request is carried out, and if none is, nothing is sent.

## One request for the room (`light-room-v1`)

Some lamps take every command through one bridge into their mesh, and two commands
close together lose one. One command addressed to the lamps' own group changes both. So a gateway started with
`--light-group-entity <entity>` (one Home Assistant light that is all of the bound lamps as a
group; `gateway/home-assistant/custom_components/rupert_cync_groups`) sends **every command as
one service request**:

- to the room entity when every lamp is its target: scenes, room power, and level or tone
  while every lamp is on;
- to the one lamp that is there when the other is switched off at the wall (scenes and room
  power go to the lamps that are there; never a request to a lamp that is not);
- to the one lamp when a level or tone is for the only lamp that is on;
- to the one lit lamp when room off or All off is asked for while another lamp is already
  off. The lamps' group obeys "off" only while every lamp is on; with one lamp lit it
  ignored the command three times of three;
- nothing (`not-sent`) if the room entity is not there to take it. It never falls back to a
  request per lamp.

Confirmation is unchanged: the lamps' own reported states, never the room entity's.

It also adds room power, for a tablet that advertised `light-room-v1`:

| Kind | Value | What is sent to Home Assistant |
|---|---|---|
| `power` | `true` or `false` | on, or off, to the room entity, with no level and no tone |

and two fields at the end of the group row, for that tablet only: `switchable` (the room can
be switched as one right now) and `all_on` (every lamp that is there is on). A tablet that did not
advertise it is sent rows of exactly the first eight fields, and a `power` request from it,
or to a gateway without a room entity, closes the session. With a room entity the whole
room is `available` only while that entity is.

## Results

An `ack` (`outcome: received, execution: pending`) is receipt only. Then one
`{"v":1,"type":"light_set_result","event_id","execution"}`:

- `state-confirmed`: every target lamp that is still there reported the requested value within five seconds
  (twelve until 2026-12-07; no confirmed command had taken two).
- `unknown`: a request failed, or the lamps did not report it in time. Nothing is resent.
- `not-sent`: there was nothing to send to (no lamp on for a level or tone, or no lamp there at all).

**Lamps that report no brightness or colour can be set but never confirmed**, so their
requests end `unknown`.

## Rules shared with on/off

One request at a time for each tablet across switches, level, tone and scenes; a second one
while the first is outstanding closes the session. A request is outstanding until its result is
sent: the next may be sent the moment the result arrives (since 2026-12-10 the gateway rereads
the room after the result without holding the tablet's next request; before, a request sent
during that reread closed the session). The same single backend worker and the
same durable ledger: intent is recorded before any effect, each target lamp gets exactly one
service request (with a room entity, each command is exactly one), a repeated event id
returns the stored result, and an uncertain or interrupted request is never repeated.

## Tablet binding

- `transport.lightGroups`: the group rows plus `enabled`, `pending`, `outcome` (level) and
  `tonePending`, `toneOutcome`. `transport.scenes`: the scene rows plus `enabled`, `pending`,
  `outcome`. Both are undefined until reported in this session.
- `setGroupLevel(id, percent)`, `setGroupTone(id, name)`, `setScene(id)`: each sends one
  request, or nothing if it cannot be made right now.
- From a gateway with a room entity the group row also has `switchable`, `all_on`,
  `switchEnabled`, `powerPending`, `powerRequested` and `powerOutcome`, and
  `setGroupPower(id, on)` sends one request. Without those fields it sends nothing.
- `battery.percent` is unrelated to this contract and needs no gateway: the tablet's own
  fuel-gauge level, 0 to 100, or undefined.
- An outcome is only ever the gateway's answer to that request. The lamps later reporting
  the requested value, for example because someone used another app, never confirms it.

## Limits

- Home Assistant has no "set brightness without turning on" for these lamps. A lamp switched
  off by someone else between the gateway's read and its request would be turned on by a
  level or tone request. The window is a few milliseconds.
- Colour names are fixed in `gateway/light_groups.py`. The whites assume the lamps accept
  2000 to 7000 K, which is what they advertise.
- A tone or level request to the room entity while one lamp is off is never made: that case
  goes to the one lit lamp. Whether a group tone command would light a dark lamp is untested.
