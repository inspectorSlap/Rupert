"""scene-save: a scene becomes the room as it is now, by holding it on a tablet, and UNDO (scene-save-v1).

Built after the room's lights and the house, from --saved-scenes (room.json `"saved_scenes": true`) and house.json's
`saved` per room. A tablet that advertised scene-save-v1 is told, in a `scene_saves` frame, every scene it may hold:
its own room's (as `room`) on a room tablet, every room that has a saved-scenes file on the household's tablet. Every
save shares the tablet's one lamp slot (lights.LampRequests), so it is never carried out beside a light request.
Saving sends nothing to a light. See protocol/scene-save-v1.md and gateway/saved_scenes.py.
"""
import asyncio, json
from light_trace import trace
from capabilities import Capability, register

OWN = 'room'        # the id of a room tablet's own room in scene_saves and scene_save


class SceneSaves:
    """What the capability saves through: the room's own lights (RoomLights or LightGroups, with saved scenes), and
    the house (its rooms with saved scenes). Either may be None."""
    def __init__(self, own, house):
        self.own = own if own is not None and getattr(own, 'saved', None) is not None else None
        self.house = house if house is not None and house.saving() else None
        if self.own is None and self.house is None:
            raise ValueError('scene save: nothing to save')

    def own_devices(self):
        if self.own is None:
            return set()
        return set(getattr(self.own, 'devices', None) or self.own.actions.devices)

    def own_scenes(self):
        o = self.own
        return list(o.scenes_today()) if hasattr(o, 'scenes_today') else list(o.scene_ids)

    def mine(self, gateway, ident):
        """Which rooms a tablet holds scenes of: 'house', 'own' or None."""
        if self.house is not None and ident in self.house.devices and gateway.can(ident, 'house-v1'):
            return 'house'
        if self.own is not None and ident in self.own_devices() and (gateway.can(ident, 'room-lights-v1') or gateway.can(ident, 'light-group-v1')):
            return 'own'
        return None

    def rooms(self, which):
        """{room id: {scenes, fixed}} for the session's context."""
        import saved_scenes
        if which == 'house':
            listed = {r['id']: (list(r['lights'].scenes_today()) if hasattr(r['lights'], 'scenes_today') else list(r['lights'].scene_ids)) for r in self.house.saving()}
        elif which == 'own':
            listed = {OWN: self.own_scenes()}
        else:
            return {}
        return {room: {'scenes': scenes, 'fixed': [s for s in scenes if s in saved_scenes.FIXED]} for room, scenes in listed.items()}

    async def frame(self, which):
        if which == 'house':
            return {'rooms': await self.house.saves()}
        return {'rooms': [{'id': OWN, 'scenes': await self.own.saves_frame()}]}

    async def save(self, which, device, event, room, scene, kind):
        if which == 'house':
            return await self.house.save(device, event, room, scene, kind)
        if which == 'own' and room == OWN:
            return await self.own.save(device, event, scene, kind)
        raise ValueError('unsupported request')


@register
class SceneSave(Capability):
    NAME = 'scene-save'
    CONTRACTS = ('scene-save-v1',)
    MESSAGES = {'scene_save': ('scene-save-v1', 'scene_save')}

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.sent = {}          # tablet -> the frame it was last sent

    def check(self):
        if not (self.adapter.own_devices() | (self.adapter.house.devices if self.adapter.house else set())).issubset(self.gateway.devices):
            raise ValueError('unknown scene save device')

    @staticmethod
    def build(description, built, interface):
        own = built.get('room-lights') or built.get('light-groups')
        house = built.get('house')
        try:
            return SceneSaves(own, house)
        except ValueError:
            return None

    def context(self, ident, context):
        # What the gateway is configured with: its own room, as `room`, and the house's rooms. Which of them a
        # tablet holds is authorization, checked when its request is handled (mine).
        a = self.adapter
        context['scene_save'] = {**(a.rooms('own') if a.own is not None else {}), **(a.rooms('house') if a.house is not None else {})}

    async def announce(self, ident, writer, force=True):
        g = self.gateway
        which = self.adapter.mine(g, ident) if g.can(ident, 'scene-save-v1') else None
        if which is None:
            return
        frame = await self.adapter.frame(which)
        if force or self.sent.get(ident) != frame:
            await g.write(writer, {'v': 1, 'type': 'scene_saves', **frame})
            self.sent[ident] = frame

    async def refresh(self):
        """Tell every capable tablet what changed: a save here, or one written by another gateway."""
        for ident, writer in list(self.gateway.writers.items()):
            try:
                await self.announce(ident, writer, force=False)
            except (ConnectionError, asyncio.TimeoutError, ValueError):
                writer.close()

    async def handle(self, kind, ident, writer, message, state):
        g, lamps = self.gateway, self.gateway.lamp_requests
        which = self.adapter.mine(g, ident)
        if which is None:
            raise ValueError('scene save authorization')
        if ident in lamps.busy:
            raise ValueError('lighting busy')
        event = message['event_id']
        trace('gateway_received', event_id=event, control='save:' + message['kind'])
        await g.write(writer, {'v': 1, 'type': 'ack', 'event_id': event, 'outcome': 'received', 'execution': 'pending'})
        lamps.task(ident, self.action(ident, writer, which, message))

    async def action(self, ident, writer, which, message):
        g, lamps, event = self.gateway, self.gateway.lamp_requests, message['event_id']
        try:
            try:
                outcome = await self.adapter.save(which, ident, event, message['room'], message['scene'], message['kind'])
            except ValueError:
                writer.close()
                return
            except Exception:
                outcome = 'failed'
            lamps.done(ident)
            # Every tablet sees the scene as it now is before the one that asked is told.
            try:
                await self.refresh()
            except Exception:
                pass
            if g.writers.get(ident) is writer:
                await g.write(writer, {'v': 1, 'type': 'scene_save_result', 'event_id': event, 'outcome': outcome})
                trace('result_sent', event_id=event, control='save:' + message['kind'], outcome=outcome)
            print(json.dumps({'event': 'scene_save', 'kind': message['kind'], 'outcome': outcome}), flush=True)
            # The rooms' own frames judge `active` against the scene as it now is.
            for name in ('room-lights', 'light-groups', 'house'):
                capability = g.caps.get(name)
                if capability is not None:
                    try:
                        await capability.refresh()
                    except Exception:
                        pass
        except (ConnectionError, asyncio.TimeoutError):
            pass
        finally:
            lamps.done(ident)

    def ended(self, ident, writer, state):
        self.sent.pop(ident, None)

    async def poll(self, interval=3):
        """A save made on another gateway reaches this one's tablets at the next look at the file."""
        while True:
            try:
                await self.refresh()
            except Exception:
                pass
            await asyncio.sleep(interval)

    def tasks(self):
        return [self.poll()]
