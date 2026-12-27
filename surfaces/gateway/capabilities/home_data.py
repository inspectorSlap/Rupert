"""home-data: display data from RupertHome on the tablets (home-data-v1): the weather. It takes no
message from a tablet, and nothing in it is ever acted on (gateway/home_data.py is the fetch).

Built from the room description: room.json `"home-data": {"config": "homedata.json"}` with that
private file beside it, or --home-data FILE with --home-data-state FILE. The file missing or not
valid, the gateway logs {"event": "home_data", "state": "off"} and runs without weather. Unlike
the doorbell or the TV's titles, a tablet that advertises home-data-v1 is taken by any gateway:
a lost weather file must never cost a room its lights.
"""
import asyncio, json
from capabilities import Capability, register, private_json


@register
class HomeDataRelay(Capability):
    NAME = 'home-data'
    CONTRACTS = ('home-data-v1',)

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.sent = None            # the frame the tablets were last sent

    @staticmethod
    def build(description, built, interface):
        wanted = description.get('home-data')
        if wanted is None:
            return None
        from home_data import HomeData
        try:
            return HomeData(private_json(wanted['config']), wanted['state'])
        except (OSError, ValueError, TypeError):
            print(json.dumps({'event': 'home_data', 'state': 'off'}), flush=True)
            return None

    async def announce(self, ident, writer):
        if self.gateway.can(ident, 'home-data-v1'):
            frame = self.adapter.frame()
            if frame is not None:
                await self.gateway.write(writer, frame)

    async def broadcast(self):
        """To every tablet that takes it, when it is new or has gone stale; never the same twice."""
        frame = self.adapter.frame()
        if frame is None or frame == self.sent:
            return
        self.sent = frame
        for ident, writer in list(self.gateway.writers.items()):
            if not self.gateway.can(ident, 'home-data-v1'):
                continue
            try:
                await self.gateway.write(writer, frame)
            except (ConnectionError, asyncio.TimeoutError, ValueError):
                writer.close()

    async def poll(self):
        while True:
            await asyncio.to_thread(self.adapter.refresh)
            await self.broadcast()
            await asyncio.sleep(self.adapter.pause())

    def tasks(self):
        return [self.poll()]
