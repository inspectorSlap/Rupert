"""house: every room's lights, and each TV off, on the household's tablet (house-v1).

Built from room.json `"house": {"config": "house.json"}` or --house FILE, after the gateway's own room lights,
which it may include. The file missing or not valid, the gateway logs {"event": "house", "state": "off"} and
runs without. Every request shares the tablet's one lamp slot (lights.LampRequests).
"""
import asyncio, json
from light_trace import trace
from capabilities import Capability, register


@register
class HouseRelay(Capability):
    NAME = 'house'
    CONTRACTS = ('house-v1',)
    MESSAGES = {'house_set': ('house-v1', 'house_set')}

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.frame = None
        self.begun = self.applied = 0

    def check(self):
        if not self.adapter.devices.issubset(self.gateway.devices):
            raise ValueError('unknown house device')

    @staticmethod
    def build(description, built, interface):
        wanted = description.get('house')
        if wanted is None:
            return None
        from house import House, load_house
        try:
            return House(load_house(wanted['config']), built.get('room-lights'), wanted['ledger'])
        except (OSError, ValueError, TypeError, KeyError) as error:
            said = str(error) if isinstance(error, ValueError) and str(error).startswith('house: ') else 'house: the file'
            print(json.dumps({'event': 'house', 'state': 'off', 'reason': said[7:]}), flush=True)
            return None

    def context(self, ident, context):
        context['house'] = {r['id']: {'lights': {l['id']: {'tones': l['tones'], 'modes': list(l['modes'])} for l in r['lights'].lights},
                                      'scenes': list(r['lights'].scene_ids), 'tv': bool(r['tv'])} for r in self.adapter.rooms}

    async def announce(self, ident, writer):
        if self.frame is not None and ident in self.adapter.devices and self.gateway.can(ident, 'house-v1'):
            await self.gateway.write(writer, {'v': 1, 'type': 'house', **self.frame})

    def watched(self):
        return any(i in self.adapter.devices and self.gateway.can(i, 'house-v1') for i in self.gateway.writers)

    async def refresh(self):
        self.begun += 1
        mine = self.begun
        frame = await self.adapter.frame()
        if mine < self.applied:
            return
        self.applied = mine
        if frame == self.frame:
            return
        self.frame = frame
        for ident, writer in list(self.gateway.writers.items()):
            try:
                await self.announce(ident, writer)
            except (ConnectionError, asyncio.TimeoutError, ValueError):
                writer.close()

    async def handle(self, kind, ident, writer, message, state):
        g, lamps = self.gateway, self.gateway.lamp_requests
        if ident not in self.adapter.devices:
            raise ValueError('house authorization')
        if ident in lamps.busy:
            raise ValueError('lighting busy')
        await g.write(writer, {'v': 1, 'type': 'ack', 'event_id': message['event_id'], 'outcome': 'received', 'execution': 'pending'})
        lamps.task(ident, self.action(ident, writer, message))

    async def action(self, ident, writer, message):
        g, lamps, event = self.gateway, self.gateway.lamp_requests, message['event_id']
        control = '%s:%s:%s' % (message['room'], message['target'], message['kind'])
        try:
            try:
                result = await self.adapter.execute(ident, event, message['room'], message['target'], message['kind'], message['value'])
            except ValueError:
                writer.close()
                return
            except Exception:
                result = {'execution': 'unknown'}
            lamps.done(ident)
            if g.writers.get(ident) is writer:
                await g.write(writer, {'v': 1, 'type': 'house_result', 'event_id': event, 'execution': result['execution']})
                trace('result_sent', event_id=event, control=control, execution=result['execution'])
            try:
                await self.refresh()
            except Exception:
                pass
        except (ConnectionError, asyncio.TimeoutError):
            pass
        finally:
            lamps.done(ident)

    async def poll(self, interval=3):
        """Home Assistant is read only while a tablet that shows the house is here."""
        while True:
            try:
                if self.watched():
                    await self.refresh()
            except Exception:
                pass
            await asyncio.sleep(interval if self.watched() else 1)

    def tasks(self):
        return [self.poll()]

    async def close(self):
        self.adapter.close()
