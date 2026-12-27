# house-v1: the whole house on one tablet

Status: 2026-12-13. For the household's tablet, a controller for the whole house: each room's lights as `room-lights-v1` shows them, and whether its TV is
on, from one gateway. Schema: [`schemas/house-v1.json`](schemas/house-v1.json).

- **Negotiation:** `house-v1` in the tablet's `actions`, last. Every gateway that knows the word takes it; one without
  the option sends nothing.
- **`house`** (gateway to tablet): `rooms`, 1 to 8 of `{"id", "label", "lights", "scenes", "room", "tv"}`. `lights`, `scenes` and `room` are
  exactly as in a `room_lights` frame. `tv` is null for a room without one, else `{"on"}`: true, false, or null when Home Assistant
  does not say. Sent first after the capabilities and when anything changes.
- **`house_set`** (tablet to gateway): `event_id`, `room`, `target`, `kind`, `value`. A `room_light_set` for that room, and:

| `room` | `target` | `kind`, `value` | Means |
|---|---|---|---|
| a room with a TV | `tv` | `power`, `false` | its TV off |
| `house` | `room` | `power`, `false` | every room's lights off, one room after the other |
| `house` | `tv` | `power`, `false` | every TV that is on, off, one after the other |

  There is no TV on, no other TV key and no house on: a TV's remote is its own room's tablet.
- Then `ack`, and **`house_result`** with `event_id` and `execution` as for a room. For the house: `state-confirmed` when every room
  confirmed or had nothing to send to, else `unknown`; `not-sent` when there was nothing anywhere.

**A TV's off** is Home Assistant's `media_player.turn_off` (no toggle: it cannot turn one on), sent once, and only to a TV Home
Assistant reports on; one it reports off is done already. Confirmed when Home Assistant reports it off within 15 seconds. The
state is Home Assistant's own, read with the room's lights: **no TV is ever asked**.

Everything else is room-lights-v1's: one request at a time per tablet (shared with its other light requests), each light's
request answered before the next leaves, never twice, a lamp switched off at the wall skipped.

## On the Pi

`--house FILE`, or `"house": {"config": "house.json"}` in a room file. The private file, owner-only, at most 65,536 bytes:
`{"version": 1, "rooms": [...]}`, each room `{"id", "label", "file": <a room-lights file's contents>, "config": <the private Home Assistant part
of room-lights-v1>, "tv": "media_player.<x>" or null}`, or `{"id", "label", "own": true, "tv"}` for the gateway's own room lights, which
are then read and switched by the one adapter that already does. A room whose own gateway keeps saved scenes also has
`"saved": "<that gateway's saved-scenes.json>"` (absolute; `tools/ops/make-house.py` writes it): the household's tablet then saves
that room's scenes in the same file as the room's own tablet ([scene-save-v1](scene-save-v1.md)), one truth per room. A room whose lamps are one Cync group is one light here: the
group's entity, one command. Missing or not valid, the gateway logs `{"event": "house", "state": "off"}` and runs without.
