# room-v1: a gateway room instance's description

Status: 2026-12-10.
Schema: `protocol/schemas/room-v1.json` (`room`), checked by the generated validators.

One non-secret JSON file per gateway instance says which capabilities the room has and their
settings. The gateway is started with it, `server.py --room room.json`, in place of its option
list; the transport options (`--credentials`, `--interface`, `--cert`, `--key`, `--bind` or
`--bind-interface`, `--port`) stay on the command line. Entity ids, tokens and household names
stay in the private files the room file names, never in it.

```json
{
  "version": 1,
  "room": "familyroom",
  "state": "/var/lib/rupert-gateway-familyroom-cache",
  "capabilities": {
    "lights": {"config": "lights.json"},
    "light-groups": {"id": "familyroom", "room_entity": true, "members": ["familyroom_left", "familyroom_right"],
                     "room_scenes": "room-scenes.json", "ceiling": "familyroom_ceiling"},
    "tv": {"config": "tv.json", "extra_keys": ["rewind", "fast_forward", "play_pause", "app_youtube"], "recents": true}
  }
}
```

## Fields

- `room`: the room word of the instance (`install_room_instance.sh ROOM`).
- `name` (optional): what a tablet calls the room, 1 to 24 characters, in place of the interface file's
  title (`--room-name`; [room-names-v1](room-names-v1.md)). Not with `rupertlife`, whose feed names what it shows.
- `state`: the instance's own state directory, absolute. Its ledger is `light-actions.sqlite3`,
  its RupertLife display cache `display.json`, its TV recents `tv-recents.json`, the titles
  opened on its TV `tv-titles.json` (and their catalogue cache, the directory `tv-titles-cache`), and its saved scenes
  `saved-scenes.json` (scene-save-v1).
- Files (`config`, `file`, `room_scenes`) are names beside the room file, never paths.
- `capabilities`, each optional, in the order the gateway builds them:

| Capability | Contract | Settings | Stands for |
|---|---|---|---|
| `lights` | light-actions-v1 | `config`, `pacing` (0–5 s, default 0), `second_attempt` (default true) | `--home-assistant-config`, `--light-ledger`, `--light-min-interval`, `--light-second-attempt` |
| `light-groups` | light-groups-v1, room-scenes-v1, scene-save-v1 | `id`, `room_entity`, `members`, `scenes` (name → level) or `room_scenes`, `ceiling`, `saved_scenes` (true), `answer_early` (true) | `--light-group`, `--light-group-entity`, `--light-group-members`, `--light-scenes`, `--room-scenes`, `--light-ceiling-group`, `--saved-scenes` |
| `room-lights` | room-lights-v1, scene-save-v1 | `config`, `file`, `saved_scenes` (true) | `--home-assistant-config`, `--light-ledger`, `--room-lights`, `--saved-scenes` |
| `tv` | tv-keys-v1, tv-text-v1, tv-titles-v1 | `config`, `extra_keys`, `recents`, `follow_front` (default false), `tv_text` (default false: the private `tvtext.json` beside the room file), `titles` (default false: the private `tvtitles.json` beside the room file), `name` (what a tablet calls the TV) | `--tv-config`, `--tv-extra-keys`, `--tv-recents`, `--tv-follow-front`, `--tv-text`, `--tv-titles`, `--tv-titles-state`, `--tv-name` |
| `doorbell` | doorbell-v1, doorbell-call-v1 | `config`, `call_window` (0–3600 s, default 180) | `--doorbell`, `--doorbell-call-window` |
| `rupertlife` | rupert-surface-integration-v1 | `config`, `cache` | `--rupertlife-config`, `--rupertlife-cache` |

A room without a TV has no `tv`, and then no `tv.json` either. `lights` and `room-lights` are never together; `light-groups` needs `lights`; `room_scenes` needs
`room_entity`; `ceiling` needs `room_scenes`; `scenes` and `room_scenes` are never together;
`saved_scenes` in `light-groups` needs `room_scenes`.

`answer_early: true` is for a room with a lamp that misses commands. After 1.5 seconds, if one lamp did what was asked and
another did not, the tablet gets `unknown` and can send the next thing; the lamp that missed it is then sent it again on its
own, at most 3 times, 3 seconds apart. Any later lamp command ends that, and so does the room changing by other means. When no
lamp followed, everything is as in any other room. With a `ceiling` it is for levels, tones and power, not for scenes.
Saving a scene there takes the lamp that shows what was last asked for as the truth for one that doesn't.

`room_entity: true` says the room's lamps have one Home Assistant light that is all of them as a
group; its entity id is the private lights file's `group_entity`, never the room file's. The lamp
adapter never sees that field: the gateway takes it out when it reads the file.

## How the gateway reads it

`gateway/room.py`: the file must be a plain file of at most 16384 bytes that only its owner may
write (it is not secret), with no key given twice; it is checked by the schema and then turned
into exactly the options it stands for, which are read by the same code as the options always
were (`room.describe`). So a room file and the options it stands for give the same gateway: the
same checks in the same order, the same objects, the same frames on the wire (proved by
`tools/codegen/tests/test_instance_frames.py`, which records each live instance configuration
started both ways against recordings made before the room file existed). With `--room` no
capability option is taken.

The options keep working: an instance started with them runs as before until
`install_room_instance.sh --update` gives it its room file (gateway/README.md).
