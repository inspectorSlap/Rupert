"""recipes: the recipes a person sent to the kitchen, on this gateway's tablets (recipes-v1).

The recipe service on the Pi (recipes/, rupert-recipes) keeps them; this is its client (gateway/comms_client.py) and only
passes on. Built from the room description (room.json `"recipes": {}`) or --recipes SOCKET. Any gateway takes a tablet
that advertises recipes-v1, with or without them: no failure here may cost a room its lights. For the same reason what
the service says is checked before it is sent, and dropped when it does not fit: a tablet ends its session on it.
"""
import asyncio, calendar, json, time
import protocol_validators as pv
from capabilities import Capability, register

AGO = pv.CONSTANTS['recipe_ago_most']


def ago(at):
    try:
        return min(AGO, max(0, int(time.time()) - calendar.timegm(time.strptime(at, '%Y-%m-%dT%H:%M:%SZ'))))
    except (TypeError, ValueError):
        return AGO


@register
class Recipes(Capability):
    NAME = 'recipes'
    CONTRACTS = ('recipes-v1',)
    MESSAGES = {'recipe_get': ('recipes-v1', 'recipe_get'), 'recipe_remove': ('recipes-v1', 'recipe_remove')}

    def __init__(self, gateway, adapter):
        super().__init__(gateway, adapter)
        self.said = None            # the last the service told, kept while it is away
        self.running = set()

    def attached(self):
        self.adapter.told = self.told

    def detached(self):
        self.adapter.told = lambda frame: None

    @staticmethod
    def build(description, built, interface):
        part = description.get('recipes')
        if part is None:
            return None
        from comms_client import Client
        return Client(part['socket'], 'room')

    def frame(self):
        if self.said is None:
            return None
        frame = {'v': 1, 'type': 'recipes', 'recipes': [{k: r[k] for k in ('id', 'rev', 'name', 'serves', 'time', 'ingredients', 'steps', 'shown')} for r in self.said['recipes']]}
        sent = self.said['sent']
        if sent is not None and any(r['id'] == sent['id'] for r in frame['recipes']):
            frame['sent'] = {'id': sent['id'], 'n': sent['n'], 'ago': ago(sent['at'])}
        return frame

    def told(self, frame):
        if frame['told'] != 'recipes':
            return                  # the service went away: what a tablet has stays readable
        try:
            before, self.said = self.said, frame
            pv.check('recipes-v1', 'recipes', self.frame(), None)
        except (ValueError, KeyError, TypeError):
            self.said = before
            print(json.dumps({'event': 'recipes_dropped'}), flush=True)
            return
        for ident, writer in list(self.gateway.writers.items()):
            if self.gateway.can(ident, 'recipes-v1'):
                self.spawn(self.write(ident, writer, self.frame()))

    async def announce(self, ident, writer):
        if self.said is not None and self.gateway.can(ident, 'recipes-v1'):
            await self.gateway.write(writer, self.frame())

    async def write(self, ident, writer, frame):
        if self.gateway.writers.get(ident) is not writer:
            return
        try:
            await self.gateway.write(writer, frame)
        except (ConnectionError, asyncio.TimeoutError, ValueError):
            writer.close()

    def spawn(self, work, tasks=None):
        task = asyncio.ensure_future(work)
        self.running.add(task)
        if tasks is not None:
            tasks.add(task)

        def done(task):
            self.running.discard(task)
            if tasks is not None:
                tasks.discard(task)
            if not task.cancelled() and task.exception() is not None:
                print(json.dumps({'event': 'recipes_task_failed', 'error': type(task.exception()).__name__}), flush=True)
        task.add_done_callback(done)

    def session(self):
        return set()

    async def handle(self, kind, ident, writer, message, tasks):
        # Nothing here waits in the session's read loop, which carries the lights.
        if len(tasks) >= 8:
            return
        self.spawn((self.get if kind == 'recipe_get' else self.remove)(ident, writer, message['id']), tasks)

    async def get(self, ident, writer, recipe):
        answer, _ = await self.adapter.ask('get', seconds=10, id=recipe)
        frame = {'v': 1, 'type': 'recipe_none', 'id': recipe}
        if answer is not None and answer['ok']:
            full = {'v': 1, 'type': 'recipe', **answer['recipe']}
            try:
                pv.check('recipes-v1', 'recipe', full, None)
                frame = full
            except ValueError:
                print(json.dumps({'event': 'recipes_dropped'}), flush=True)
        await self.write(ident, writer, frame)

    async def remove(self, ident, writer, recipe):
        # The list without it is the answer; it can be put back on the recipes page.
        await self.adapter.ask('remove', seconds=10, id=recipe)

    def ended(self, ident, writer, tasks):
        for task in list(tasks or ()):
            task.cancel()

    def tasks(self):
        return [self.adapter.run()]

    async def close(self):
        for task in list(self.running):
            task.cancel()
        await asyncio.gather(*list(self.running), return_exceptions=True)
