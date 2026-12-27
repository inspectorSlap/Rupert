"""recipes-v1 from a tablet's session, through the gateway and the recipe service, and back. The recipes are made up."""
import asyncio, contextlib, io, json, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import protocol_validators as pv  # noqa: E402
import room, server  # noqa: E402
from comms_client import Client  # noqa: E402
from recipes import service, store  # noqa: E402

TOKEN = 'a' * 43
INTERFACE = {'version': 1, 'title': 'Room', 'controls': [{'id': 'status', 'type': 'text', 'label': 'Ready'}]}
RECIPE = {'name': 'Pancakes', 'serves': 'Serves 2', 'time': '20 min', 'ingredients': ['2 cups flour', '2 eggs'], 'steps': ['Mix.', 'Fry.']}


class Recipes(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        d = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(d.cleanup)
        self.path = Path(d.name)
        quiet = contextlib.redirect_stdout(io.StringIO())
        self.said = quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        self.store = store.Store(self.path)
        self.door = service.Door(self.store)
        self.door.loop = asyncio.get_running_loop()
        self.store.changed = self.door.changed
        self.gateway = server.Gateway({'one': TOKEN, 'two': TOKEN}, INTERFACE, recipes=Client(str(self.path / 's'), 'room', retry=0.05))
        self.cap = self.gateway.caps['recipes']
        self.running = [asyncio.ensure_future(t) for t in self.cap.tasks()]
        self.listener = await asyncio.start_server(self.gateway.client, '127.0.0.1', 0, limit=server.MAX_LINE)
        self.service = None

    async def asyncTearDown(self):
        self.listener.close()
        for task in self.running:
            task.cancel()
        await asyncio.gather(*self.running, return_exceptions=True)
        await self.cap.close()
        await self.away()

    async def here(self):
        self.service = await asyncio.start_unix_server(self.door.client, self.path / 's', limit=service.LINE_MOST)

    async def away(self):
        if self.service is not None:
            self.service.close()
            for writer in list(self.door.open):
                writer.close()

    async def tablet(self, ident='one', actions=('light-state-v1', 'recipes-v1')):
        reader, writer = await asyncio.open_connection('127.0.0.1', self.listener.sockets[0].getsockname()[1], limit=server.MAX_LINE)
        self.addCleanup(writer.close)

        async def send(kind, **more):
            writer.write(json.dumps({'v': 1, 'type': kind, **more}).encode() + b'\n')
            await writer.drain()

        async def until(kind):
            async with asyncio.timeout(5):
                while True:
                    line = await reader.readline()
                    self.assertTrue(line, 'the session ended')
                    frame = json.loads(line)
                    if frame['type'].startswith('recipe'):
                        pv.check('recipes-v1', frame['type'], frame, None)
                    if frame['type'] == kind:
                        return frame
        await send('hello', device_id=ident, token=TOKEN)
        await send('capabilities', runtime='rupert-surface/0.1-dev', schema_versions=[1], controls=['text'], actions=list(actions))
        return send, until

    async def test_one_that_is_sent_arrives_is_read_and_is_removed(self):
        await self.here()
        send, until = await self.tablet()
        self.assertEqual(await until('recipes'), {'v': 1, 'type': 'recipes', 'recipes': []})
        one, _ = await asyncio.to_thread(self.store.send, RECIPE)
        frame = await until('recipes')
        while 'sent' not in frame:
            frame = await until('recipes')
        self.assertEqual((frame['sent']['id'], frame['sent']['n'], frame['recipes'][0]['ingredients']), (one['id'], 1, 2))
        self.assertLess(frame['sent']['ago'], 5)
        await send('recipe_get', id=one['id'])
        self.assertEqual(await until('recipe'), {'v': 1, 'type': 'recipe', 'id': one['id'], 'rev': 1, **RECIPE})
        await send('recipe_remove', id=one['id'])
        self.assertEqual((await until('recipes'))['recipes'], [])
        await send('recipe_get', id=one['id'])
        self.assertEqual((await until('recipe_none'))['id'], one['id'])
        self.assertEqual(list(self.store.removed), [one['id']])
        self.assertNotIn('Pancakes', self.said.getvalue())

    async def test_without_the_service_the_session_stands_and_it_is_found_when_it_comes(self):
        send, until = await self.tablet()
        await send('recipe_get', id='r00000000000000a1')
        await until('recipe_none')
        await self.here()
        await until('recipes')
        await self.away()
        await asyncio.sleep(0.05)
        _, other = await self.tablet('two')                 # what was last said is still told
        await other('recipes')

    async def test_what_does_not_fit_the_contract_is_never_sent(self):
        send, until = await self.tablet()
        self.cap.told({'told': 'recipes', 'sent': None, 'recipes': [{**dict.fromkeys(('id', 'name', 'serves', 'time', 'shown'), 'x'), 'rev': 0, 'ingredients': 1, 'steps': 1}]})
        self.assertIsNone(self.cap.said)
        self.assertIn('recipes_dropped', self.said.getvalue())
        await send('recipe_get', id='r00000000000000a1')
        await until('recipe_none')

    async def test_a_gateway_without_recipes_takes_the_tablet_too(self):
        self.gateway.caps.pop('recipes')
        send, until = await self.tablet()
        await send('ping')
        await until('pong')


class Options(unittest.TestCase):
    def test_the_option_and_the_room_file_are_the_same(self):
        parse = lambda *more: room.describe(server.parser().parse_args(['--credentials', 'c', '--interface', 'i', '--cert', 'c', '--key', 'k', *more]))
        self.assertIsNone(parse()['recipes'])
        self.assertEqual(parse('--recipes', room.RECIPES)['recipes'], {'socket': room.RECIPES})
        with self.assertRaises(ValueError):
            parse('--recipes', 'relative')
        file = {'version': 1, 'room': 'kitchen', 'state': '/var/lib/x', 'capabilities': {'recipes': {}}}
        args = room.options_of(file, Path('/etc/x'))
        self.assertEqual(args.recipes, room.RECIPES)
        self.assertEqual(room.room_file_of(args, 'kitchen', '/var/lib/x')[0]['capabilities'], {'recipes': {}})


if __name__ == '__main__':
    unittest.main()
