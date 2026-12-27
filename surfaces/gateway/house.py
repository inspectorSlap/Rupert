"""The whole house on one tablet (house-v1): every room's lights, and each room's TV off.

Each room is a RoomLights (room_lights.py) of its own, with everything that has been learned about sending
to lamps; the gateway's own room, if it is one of them, is the adapter that already reads it. A TV is only
ever turned off, by Home Assistant's media_player.turn_off (no toggle), once, and only while Home Assistant
reports it on. Its state is Home Assistant's, read with the lights: no TV is ever asked.

A room's scenes may be saved from here (scene-save-v1) when it has a saved-scenes file: the own room's is its gateway's
(--saved-scenes); another room names the file its own gateway keeps ("saved"), and both write it under its lock, so a
save on either tablet is the room's one truth (saved_scenes.py).

The private file (protocol/house-v1.md): {"version": 1, "rooms": [{"id", "label", "file", "config", "tv", "saved"?} or
{"id", "label", "own": true, "tv"}]}. Its errors never repeat a private value.
"""
import asyncio, concurrent.futures, contextvars, json, os, re, stat, time
from light_trace import trace, failure
import protocol_validators as pv
import room_lights

C = pv.CONSTANTS
FILE_BYTES = 65536
HOUSE, TV = C['house_room'], C['house_tv']
CONFIRMATION_SECONDS = 15.0


def load_house(path):
    """The private file, checked as far as the rooms' own checks do not."""
    def need(ok, why):
        if not ok:
            raise ValueError('house: ' + why)
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and not stat.S_IMODE(info.st_mode) & 0o077 and info.st_size <= FILE_BYTES, 'a plain file only its owner may read, of at most %d bytes' % FILE_BYTES)
    with open(path, 'rb') as stream:
        try:
            obj = room_lights.strict_json(stream.read(FILE_BYTES + 1).decode('utf-8'), 'house')
        except ValueError:
            raise ValueError('house: not JSON') from None
    need(isinstance(obj, dict) and set(obj) == {'version', 'rooms'} and type(obj['version']) is int and obj['version'] == 1, 'the file is {version, rooms}')
    need(isinstance(obj['rooms'], list) and 1 <= len(obj['rooms']) <= C['house_rooms_most'], 'rooms is a list of 1 to %d' % C['house_rooms_most'])
    ids, lights, owned = set(), [], 0
    for r in obj['rooms']:
        need(isinstance(r, dict) and (set(r) - {'saved'} == {'id', 'label', 'file', 'config', 'tv'} or set(r) == {'id', 'label', 'own', 'tv'}),
             'a room is {id, label, file, config, tv, saved?} or {id, label, own, tv}')
        need('saved' not in r or isinstance(r['saved'], str) and os.path.isabs(r['saved']), 'saved is the absolute path of the room\'s saved scenes')
        need(isinstance(r['id'], str) and re.fullmatch(room_lights.ID, r['id']) and r['id'] not in (HOUSE, room_lights.ROOM) and r['id'] not in ids, 'a room id of its own')
        ids.add(r['id'])
        need(room_lights.text(r['label'], 24), 'a label is 1 to 24 printable characters')
        need(r['tv'] is None or isinstance(r['tv'], str) and re.fullmatch(r'media_player\.[a-z0-9_]{1,128}', r['tv']), 'a TV is a media_player, or null')
        if 'own' in r:
            need(r['own'] is True, 'own is true')
            owned += 1
        else:
            r['file'] = room_lights.parse_room_lights(r['file'])
            need(isinstance(r['config'], dict) and isinstance(r['config'].get('bindings'), dict), 'a room\'s private configuration')
            lights += r['config']['bindings'].values()
    need(owned <= 1, 'one room is the gateway\'s own')
    need(all(isinstance(v, str) for v in lights) and len(set(lights)) == len(lights), 'a light is in one room')
    tvs = [r['tv'] for r in obj['rooms'] if r['tv']]
    need(len(set(tvs)) == len(tvs), 'a TV is in one room')
    return obj['rooms']


class House:
    """rooms: load_house's. own: the gateway's RoomLights, or None. ledger: a path each room's ledger is
    named after."""
    def __init__(self, rooms, own, ledger):
        self.rooms = []
        self.own = own
        try:
            for r in rooms:
                if 'own' in r:
                    if own is None:
                        raise ValueError('house: the gateway has no room lights of its own')
                    lights = own
                else:
                    try:
                        lights = room_lights.RoomLights(r['file'], r['config'], '%s.%s' % (ledger, r['id']), saved=r.get('saved'))
                    except ValueError as error:
                        raise ValueError('house: ' + str(error).removeprefix('room lights: ')) from None
                self.rooms.append({'id': r['id'], 'label': r['label'], 'lights': lights, 'tv': r['tv']})
            if len({frozenset(r['lights'].devices) for r in self.rooms}) != 1:
                raise ValueError('house: every room has the same tablets')
        except BaseException:
            self.close_rooms()
            raise
        self.by_id = {r['id']: r for r in self.rooms}
        self.devices = self.rooms[0]['lights'].devices
        self.confirmation_seconds = CONFIRMATION_SECONDS
        # A TV's state and its off go by a worker of their own: a slow TV answer never holds a lamp.
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='house-tv')

    # ---- a TV, on its worker -----------------------------------------------------------------------
    def tv_on(self, room):
        """What Home Assistant says of a room's TV: True, False, or None."""
        try:
            data = room['lights'].adapter.request('/api/states/' + room['tv'], timeout=5)
        except Exception:
            return None
        if not isinstance(data, dict) or data.get('entity_id') != room['tv']:
            return None
        state = data.get('state')
        return None if state in (None, 'unavailable', 'unknown') else state not in ('off', 'standby')

    def tv_off(self, room):
        on = self.tv_on(room)
        if on is None:
            trace('house_tv_not_sent', control=room['id'], reason='unavailable')
            return 'not-sent'
        if on is False:
            return 'state-confirmed'
        deadline = time.monotonic() + self.confirmation_seconds
        try:
            room['lights'].adapter.request('/api/services/media_player/turn_off', {'entity_id': room['tv']}, timeout=8)
            trace('house_tv_accepted', control=room['id'])
        except Exception as error:                      # it may have arrived: what Home Assistant says next decides
            trace('house_tv_error', control=room['id'], **failure(error))
        while True:
            if self.tv_on(room) is False:
                return 'state-confirmed'
            if deadline - time.monotonic() <= 0:
                return 'unknown'
            time.sleep(min(1, max(0, deadline - time.monotonic())))

    async def call(self, fn, *args):
        return await asyncio.get_running_loop().run_in_executor(self.pool, contextvars.copy_context().run, fn, *args)

    # ---- the house ---------------------------------------------------------------------------------
    async def frame(self):
        rooms = []
        for r in self.rooms:
            tv = {'on': await self.call(self.tv_on, r)} if r['tv'] else None
            rooms.append({'id': r['id'], 'label': r['label'], **await r['lights'].states(), 'tv': tv})
        return {'rooms': rooms}

    @staticmethod
    def together(results):
        """What several rooms' results come to."""
        sent = [r for r in results if r != 'not-sent']
        return 'not-sent' if not sent else 'state-confirmed' if all(r == 'state-confirmed' for r in sent) else 'unknown'

    async def execute(self, device, event, room, target, kind, value):
        """One request, already checked by the contract. A room's lights keep their own ledger; a TV's off
        needs none, it can be said twice without harm."""
        rooms = self.rooms if room == HOUSE else [self.by_id[room]]
        results = []
        for r in rooms:
            if target == TV:
                if r['tv']:
                    results.append(await self.call(self.tv_off, r))
                continue
            try:
                results.append((await r['lights'].execute(device, event, target, kind, value))['execution'])
            except ValueError:
                raise
            except Exception:
                results.append('unknown')
        return {'execution': self.together(results)}

    # ---- saved scenes (scene-save-v1) ---------------------------------------------------------------
    def saving(self):
        """The rooms whose scenes can be saved here: those with a saved-scenes file (the own room's is its gateway's)."""
        return [r for r in self.rooms if r['lights'].saved is not None]

    async def saves(self):
        return [{'id': r['id'], 'scenes': await r['lights'].saves_frame()} for r in self.saving()]

    async def save(self, device, event, room, scene, kind):
        r = self.by_id.get(room)
        if r is None or r['lights'].saved is None:
            raise ValueError('unsupported request')
        return await r['lights'].save(device, event, scene, kind)

    def close_rooms(self):
        for r in self.rooms:
            if r['lights'] is not self.own:
                r['lights'].close()

    def close(self):
        self.pool.shutdown(wait=True)
        self.close_rooms()
