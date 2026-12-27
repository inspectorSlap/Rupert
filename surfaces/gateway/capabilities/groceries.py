"""groceries: the plan for the next shop, the list and the products, on a tablet (groceries-v1); and, for a tablet that
takes them, the suggested day, later shops and past orders (groceries-shops-v1), and the Instacart cart with a person's
changes to it (groceries-cart-v1, 2026-12-20).

gateway/groceries.py is RupertHome's side and the model; this passes it to the tablets that take it and
takes their changes. Built from room.json `"groceries": {"config": "groceries.json"}` or --groceries FILE with
--groceries-state FILE. The file missing or not valid, the gateway logs {"event": "groceries", "state": "off"}
and runs without: a tablet that advertises groceries-v1 is taken by any gateway.
"""
import asyncio, base64, json, uuid
import protocol_validators as pv
from capabilities import Capability, register, private_json

PART = pv.CONSTANTS['groceries_part_bytes_most']
PICTURES_WAITING = 96           # of one session; more ends it


class Session:
    def __init__(self):
        self.wanted, self.sender, self.find = [], None, None


@register
class GroceriesRelay(Capability):
    NAME = 'groceries'
    CONTRACTS = ('groceries-v1', 'groceries-shops-v1', 'groceries-cart-v1')
    MESSAGES = {**{kind: ('groceries-v1', kind) for kind in ('groceries_change', 'groceries_find', 'groceries_picture_get')},
                **{kind: ('groceries-shops-v1', kind) for kind in ('groceries_day', 'groceries_order_get')},
                'groceries_cart_set': ('groceries-cart-v1', 'groceries_cart_set')}
    WORD = {'groceries_shops': 'groceries-shops-v1', 'groceries_cart': 'groceries-cart-v1'}

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.sent = None
        self.wake = None
        self.looking = {}       # a store search's id -> the tablet that asked

    @staticmethod
    def build(description, built, interface):
        wanted = description.get('groceries')
        if wanted is None:
            return None
        from groceries import Groceries
        try:
            return Groceries(private_json(wanted['config']), wanted['state'])
        except (OSError, ValueError, TypeError):
            print(json.dumps({'event': 'groceries', 'state': 'off'}), flush=True)
            return None

    def session(self):
        return Session()

    async def write(self, ident, writer, frame):
        if self.gateway.writers.get(ident) is not writer:
            return
        try:
            await self.gateway.write(writer, frame)
        except (ConnectionError, asyncio.TimeoutError, ValueError):
            writer.close()

    async def announce(self, ident, writer):
        if self.gateway.can(ident, 'groceries-v1'):
            for frame in self.frames():
                if self.takes(ident, frame):
                    await self.gateway.write(writer, frame)

    def frames(self):
        return self.adapter.frames() + self.adapter.shops() + self.adapter.cart()

    def takes(self, ident, frame):
        return self.gateway.can(ident, self.WORD.get(frame['type'], 'groceries-v1'))

    async def broadcast(self):
        """To every tablet that takes it: what is new, and nothing twice."""
        frames = self.frames()
        # `fetched_at` alone, once a minute, is no news.
        seen = {f['type']: {k: v for k, v in f.items() if k != 'fetched_at'} for f in frames}
        if seen == self.sent:
            return
        was, self.sent = self.sent or {}, seen
        for ident, writer in list(self.gateway.writers.items()):
            if self.gateway.can(ident, 'groceries-v1'):
                for frame in frames:
                    if seen[frame['type']] != was.get(frame['type']) and self.takes(ident, frame):
                        await self.write(ident, writer, frame)

    def soon(self):
        if self.wake is not None:
            self.wake.set()

    async def handle(self, kind, ident, writer, message, session):
        # The contract has been checked. Nothing here waits for the network.
        if kind in ('groceries_change', 'groceries_day'):
            from groceries import Refused
            try:
                self.adapter.change({'do': 'day', **message})
            except Refused as refused:
                await self.write(ident, writer, {'v': 1, 'type': 'groceries_refused', 'id': message['id'], 'reason': refused.reason})
                return
            await self.broadcast()
            self.soon()
        elif kind == 'groceries_cart_set':
            # Each change by itself: one that will not happen says so under its own id, the others are kept.
            from groceries import Refused
            for change in message['changes']:
                try:
                    self.adapter.change({'do': 'cart_set', **change})
                except Refused as refused:
                    await self.write(ident, writer, {'v': 1, 'type': 'groceries_refused', 'id': change['id'], 'reason': refused.reason})
            await self.broadcast()
            self.soon()
        elif kind == 'groceries_order_get':
            await self.write(ident, writer, self.adapter.order(message['id']))
        elif kind == 'groceries_find':
            store = None
            if message['store']:
                # One search at a time for a tablet; the same words again are the same search.
                store = session.find[0] if session.find and session.find[1] == message['text'] and session.find[0] in self.looking else str(uuid.uuid4())
                if store not in self.looking:
                    for old in [i for i, who in self.looking.items() if who == ident]:
                        del self.looking[old]
                    if self.adapter.look(store, message['text']):
                        self.looking[store] = ident
                        session.find = (store, message['text'])
                        self.soon()
            await self.write(ident, writer, self.adapter.found(message['text'], store))
        else:
            if message['picture'] in session.wanted:
                return
            if len(session.wanted) >= PICTURES_WAITING:
                raise ValueError('groceries pictures asked too often')
            session.wanted.append(message['picture'])
            if session.sender is None or session.sender.done():
                session.sender = asyncio.ensure_future(self.pictures(ident, writer, session))

    async def pictures(self, ident, writer, session):
        while session.wanted:
            handle = session.wanted[0]
            data = await asyncio.to_thread(self.adapter.picture, handle)
            parts = -(-len(data) // PART)
            for part in range(max(parts, 1)):
                if self.gateway.writers.get(ident) is not writer:
                    return
                await self.write(ident, writer, {'v': 1, 'type': 'groceries_picture', 'picture': handle, 'part': part, 'parts': parts,
                                                 'data': base64.b64encode(data[part * PART:(part + 1) * PART]).decode()})
            session.wanted.pop(0)

    def ended(self, ident, writer, session):
        if session is not None and session.sender is not None:
            session.sender.cancel()
        for look in [i for i, who in self.looking.items() if who == ident]:
            del self.looking[look]

    async def poll(self):
        self.wake = asyncio.Event()
        while True:
            self.wake.clear()
            await asyncio.to_thread(self.adapter.sync)
            refused, self.adapter.refused = self.adapter.refused, ()
            for change, reason in refused:
                for ident, writer in list(self.gateway.writers.items()):
                    if self.gateway.can(ident, 'groceries-v1'):
                        await self.write(ident, writer, {'v': 1, 'type': 'groceries_refused', 'id': change, 'reason': reason})
            await self.broadcast()
            for look, text in self.adapter.finished():
                ident = self.looking.get(look)
                if ident in self.gateway.writers:
                    frame = self.adapter.found(text, look)
                    if frame['state'] == 'looking':
                        frame['state'] = 'failed'
                    await self.write(ident, self.gateway.writers[ident], frame)
                self.looking.pop(look, None)
            try:
                await asyncio.wait_for(self.wake.wait(), self.adapter.pause())
                await asyncio.sleep(.4)         # several taps go together
            except asyncio.TimeoutError:
                pass

    def tasks(self):
        return [self.poll()]
