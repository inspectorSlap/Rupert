# Whole-room scenes and the ceiling group (`room-scenes-v1`)

An opt-in extension of [light groups](light-groups-v1.md) for a room with two lamps and one more
light, such as two Cync lamps and a Lutron wall dimmer. A scene is always the whole room's,
never one brand of light's, and "all off" takes the whole room. Nothing changes on the wire:
the frames and requests are `light-group-v1` and `light-room-v1`, within the bounds the tablet
runtime already enforces (at most two group rows, at most eight scene rows, the same id
patterns). A gateway started without these options is exactly what it was.

## Gateway options

| Option | Needs | What it does |
|---|---|---|
| `--room-scenes FILE` | `--light-group`, `--light-group-entity`; not with `--light-scenes` | the room's scenes, from FILE, in place of the lamp-only ones |
| `--light-ceiling-group ID` | `--room-scenes` | a second group row, under ID, for the room's other light |

The ceiling group's light is not named: it is **the one light of the lighting configuration that
is not in the lamp group** (with `--light-group-members` naming the two lamps of three, the
third). Anything else (no such light, or two) stops the gateway at start. ID follows the
control-id pattern and differs from the lamp group's id.

Both are read at start, before the ledger is opened, and a value that is not understood stops
the gateway with one line. For a second room's instance they are `instance.env` lines
(`gateway/install_room_instance.sh`):

```
LIGHT_GROUP_ENTITY=light.<room group>
LIGHT_GROUP_MEMBERS=familyroom_left,familyroom_right
ROOM_SCENES=room-scenes.json
LIGHT_CEILING_GROUP=familyroom_ceiling
```

with `room-scenes.json` staged beside the other files and named in `SHA256SUMS`. It is
installed root-owned, mode 644, in the instance's configuration directory.

## The file

Not secret: no entity, address or credential, only control ids, levels and tone names. A plain
file (not a link) of at most 16384 bytes that nobody but its owner may write; strict JSON (no
key twice, no NaN). Example: `gateway/examples/familyroom-scenes.json`.

```json
{
  "version": 1,
  "seasons": {"christmas": {"from": "thanksgiving+1", "to": "12-25+7"}},
  "scenes": [
    {"id": "chill", "lamps": {"level": 60, "tone": "warm"}, "ceiling": {"level": 50}},
    {"id": "all_off", "lamps": {"level": 0}, "ceiling": {"level": 0}},
    {"id": "xmas_red_green", "season": "christmas",
     "lamps": {"level": 100, "tones": {"familyroom_left": "red", "familyroom_right": "green"}},
     "ceiling": {"level": 0}}
  ]
}
```

- `scenes`: 1 to 32, in the order a tablet shows them. `id` is a scene name
  (`^[a-z][a-z0-9_]{0,23}$`), unique.
- `label` (optional): what a tablet that takes the room's names shows for it, 1 to 24 characters
  ([room-names-v1](room-names-v1.md)).
- `lamps.level`: 0 (off) to 100, whole. Both lamps always share one level.
- `lamps.tone` (optional): one tone for every lamp, from the room tones (`candle`, `warm`,
  `neutral`, `daylight`, `red`, `green`, `blue`, `purple`) or the scene-only `white` (5000 K),
  which a tablet is never offered as a room tone. Absent: the lamps keep their tone.
- `lamps.tones` (instead of `tone`): one tone per lamp, `{control id: tone}`, naming every lamp of
  the lamp group and nothing else. The same tone for every lamp is taken as `tone`.
- Level 0 has no tone.
- `ceiling.level`: 0 (off) to 100. Required in every scene when the gateway has a ceiling group,
  refused when it has none.
- `season` (optional): the name of one of `seasons`; the scene is offered only on its days.

### Seasons

`{"name": {"from": DATE, "to": DATE}}`, at most 8, each used by a scene. Both days are
included; a window whose `to` falls before its `from` ends the next year. DATE is

- `MM-DD`, a date every year has (no `02-29`);
- `MM-ddd-N` or `MM-ddd-last`, the Nth (1 to 4) or last weekday `ddd` (`mon` to `sun`) of a
  month, for example `05-mon-last`;
- `thanksgiving`, the US one: `11-thu-4`;

each with an optional offset of up to 90 days, `+N` or `-N`. Christmas in the example, the day
after Thanksgiving to a week after Christmas, is `thanksgiving+1` to `12-25+7` (2026: November
27 to January 1, both included). Days are the gateway host's local date; the scene rows change
on the first room read after midnight.

On no day may more than eight scenes be offered: the gateway checks every day of thirty years
at start and refuses a file that would.

## Frame

`light_groups` carries the lamp group's row first, exactly as before, then the ceiling row:

`{id, available, dimmable: true, any_on, level, mixed: false, tone: null, tones: [], switchable, all_on}`

`available` is the dimmer reporting plainly on or off; `any_on` and `all_on` are it being on;
`level` is its brightness while it is on and reports one. A tablet without `light-room-v1` is
sent the first eight fields, as for the lamp row.

The scene rows are the scenes of today, in the file's order. A scene is `available` only when
the whole room is (both lamps, the room entity and the ceiling), and `active` only when the
lamps report its level and tone (each lamp its own tone) and the ceiling reports its level,
within the usual tolerances (3 points, 150 K, 16 per RGB channel). A season scene outside its
days is not in the frame at all.

## Requests

- `{"group": <lamp group>, "kind": "scene", "value": <id>}`: a scene of today; anything else,
  including a season scene out of season, ends the session. Scenes always come with the lamp
  group's id (the first row), as the tablet sends them; a scene addressed to the ceiling group
  ends the session.
- `{"group": <ceiling group>, "kind": "level", "value": 1..100}`: only while it is on; it never
  turns it on (otherwise `not-sent`). One `light.turn_on {brightness_pct}` to the dimmer.
- `{"group": <ceiling group>, "kind": "power", "value": true|false}`: needs `light-room-v1`,
  as room power does. One `light.turn_on` or `light.turn_off` to the dimmer.
- `tone` for the ceiling group ends the session.
- The lamp group's own level, tone and power are unchanged and never touch the dimmer.

## Carrying out a scene

A light that does not report plainly now (switched off at the wall) is skipped and never sent
to; the rest of the room is carried out (since 2026-12-10). Nothing is sent (`not-sent`) when the
room entity is not there or no light of the room is. Then one part at a time, on the one lighting worker,
each request waited for before the next and never closer than `--light-min-interval`:

1. The lamps. The same for both: **one** request to the room entity, level and tone together
   (`turn_on {brightness_pct, color_temp_kelvin | rgb_color}`; the room group light sends that
   as one Cync command). With one lamp switched off at the wall: one request to the
   lamp that is there. Level 0: `turn_off` to the room entity, or to the one lit lamp when
   the other is already off (the group ignores "off" then, as for room off). A tone per lamp:
   one request per lamp, in the configuration's order, each waited for before the next.
2. The ceiling: one request, `turn_on {brightness_pct}` or, at 0, `turn_off`.

Each part waits up to five seconds for its lights to report it. A part that Home Assistant
accepted and the lights did not follow is sent once more, once, while it is still the last
command noted and the tablet is still connected (SecondAttempt, per part); never a third time.
A part Home Assistant refused or that failed is not sent again. The next part has its turn
either way: a scene does not stop half way. The result is `state-confirmed` when every
part that sent was reported (a part with no light there sends nothing and does not count), `not-sent` when nothing was sent, otherwise `unknown`, with `attempts: 2`
(to a client that advertised `light-attempts-v1`) when any part was sent twice.

The ledger records a scene once, under the lamps' and the ceiling's entities; a repeated event
id returns the stored result and sends nothing.

Worst case: a scene with a tone per lamp is three parts, each up to five seconds and five more
after a second attempt, so up to about thirty seconds, which is as long as the tablet waits for
a result. A uniform scene is two parts, up to about twenty.

## Limits

- Nothing here has been run against the real lamps or dimmer. Whether the Cync lamps report the
  5000 K `white` within 150 K, and whether the Lutron dimmer reports the level it was given
  within three points, are untried. The levels and tones in the example are placeholders.
- The tablet runtime sends every `light_set` with the id of the first group row
  (`runtime/transport.cpp`, `groupSet`), so with the runtime as it is a ceiling level or power
  set from the screen arrives as a lamp request. The gateway takes the ceiling id; the runtime
  needs to send the row's own id before the ceiling row is offered as a control.
