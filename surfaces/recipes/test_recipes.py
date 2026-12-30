"""The recipe service, whole: what a person sends, over HTTP, to what a gateway is told on the socket. The recipes are made
up. Nothing leaves this machine: a pasted link is answered by a stand-in for the site."""
import asyncio, contextlib, http.client, io, json, os, signal, subprocess, sys, tempfile, threading, unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from recipes import extract, fetch, home, service, store  # noqa: E402

NODE = {'@context': 'https://schema.org', '@graph': [{'@type': 'WebPage', 'name': 'A site'}, {
    '@type': ['Recipe', 'NewsArticle'], 'name': 'Lemon  chicken &amp; rice\r\n', 'recipeYield': ['4', '4 serving(s)'], 'totalTime': 'PT1H15M', 'cookTime': 'PT30M',
    'recipeIngredient': ['4  chicken thighs\r', '<b>1</b> lemon', ' ', '1&#189; cups rice'],
    'recipeInstructions': [{'@type': 'HowToSection', 'name': 'For the rice', 'itemListElement': [{'@type': 'HowToStep', 'text': '<p>Rinse the rice.</p>'}, {'@type': 'HowToStep', 'text': 'Boil it.'}]},
                           {'@type': 'HowToStep', 'text': 'Roast the chicken.\nServe.'}]}]}
PAGE = '<html><script type="application/ld+json">{"broken</script><script type=\'application/ld+json\'>%s</script>' % json.dumps(NODE)
WANT = {'name': 'Lemon chicken & rice', 'serves': 'Serves 4', 'time': '1 hr 15 min', 'ingredients': ['4 chicken thighs', '1 lemon', '1½ cups rice'],
        'steps': ['For the rice: Rinse the rice.', 'Boil it.', 'Roast the chicken. Serve.']}
TEXT = """Pancakes
Ingredients
Directions
A family favourite.
Ingredients:
- 2 cups flour
• 2 eggs
Directions
1. Mix.
2
Fry until golden, 2 minutes a side.
Nutrition Facts
Calories 900"""


class Reading(unittest.TestCase):
    def test_a_page_and_a_text(self):
        self.assertEqual(extract.from_page(PAGE), WANT)
        self.assertEqual(extract.from_text(TEXT), {'name': 'Pancakes', 'serves': '', 'time': '', 'ingredients': ['2 cups flour', '2 eggs'], 'steps': ['Mix.', 'Fry until golden, 2 minutes a side.']})
        for text in ('Pancakes\n2 eggs\nMix.', 'Ingredients\n2 eggs', ''):
            with self.assertRaises(extract.Unreadable):
                extract.from_text(text)
        with self.assertRaises(extract.Unreadable):
            extract.from_page('<html>nothing here')

    def test_it_is_bounded_plain_text_as_a_tablet_counts_it(self):
        made = extract.clean({'name': '😀' * 200, 'serves': None, 'ingredients': ['<script>x</script>a\u202eb\u0000c', 7], 'steps': ['One sentence here. ' * 200]})
        self.assertLessEqual(extract.size(made['name']), extract.NAME)
        self.assertEqual(made['ingredients'], ['x abc'])
        self.assertGreater(len(made['steps']), 1)
        self.assertTrue(all(extract.size(s) <= extract.STEP for s in made['steps']))
        for bad in ({'name': 'x', 'ingredients': ['a'] * 101}, {'name': '', 'ingredients': ['a']}, {'name': 'x'}, [], {'name': 'x', 'steps': ['é' * 1190 + '.'] * 60}):
            with self.assertRaises(extract.Unreadable):
                extract.clean(bad)
        limits = json.loads((Path(__file__).resolve().parent.parent / 'protocol/schemas/constants.json').read_text())
        limits = next(v for v in limits.values() if isinstance(v, dict) and 'recipe_name_most' in v)
        self.assertEqual([limits['recipe_' + k + '_most'] for k in ('name', 'short', 'line', 'lines', 'step', 'steps')],
                         [extract.NAME, extract.SERVES, extract.LINE, extract.LINES, extract.STEP, extract.STEPS])


class Answer:
    def __init__(self, status, body=b'', **headers):
        self.status, self.body, self.headers = status, io.BytesIO(body), headers
        self.read = self.body.read

    def getheader(self, name):
        return self.headers.get(name)

    def close(self):
        pass


class Links(unittest.TestCase):
    def test_only_pages_on_the_internet(self):
        for url in ('http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.1/', 'http://169.254.1.1/', 'http://localhost/', 'file:///etc/passwd', 'http://1.1.1.1:8123/', 'http://a@1.1.1.1/', 'x'):
            with self.assertRaises(extract.Unreadable):
                fetch.page(url)

    def test_redirects_end_and_a_refusal_says_what_to_do(self):
        asked = []

        def site(url, left):
            asked.append(url)
            answer = Answer(302, Location='/b') if url.endswith('/a') else Answer(200, PAGE.encode())
            return answer, answer
        self.assertEqual(fetch.page('https://site.example/a', site)[0], 'https://site.example/b')
        self.assertEqual(asked, ['https://site.example/a', 'https://site.example/b'])
        loop = Answer(302, Location='/a')
        for answer in (loop, Answer(403)):
            with self.assertRaisesRegex(extract.Unreadable, 'Send to kitchen button'):
                fetch.page('https://site.example/a', lambda url, left: (answer, answer))


class Keeping(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir = Path(d.name)
        self.store = store.Store(self.dir)

    def test_kept_changed_removed_and_put_back_across_restarts(self):
        s, link = self.store, 'https://site.example/pie?utm_source=x&id=3#top'
        one, how = s.send(WANT, link)
        self.assertEqual((how, one['url']), ('new', 'https://site.example/pie?id=3'))
        self.assertEqual(s.send(WANT, link)[1], 'same')
        self.assertEqual(s.send({**WANT, 'time': '2 hr'}, link)[1], 'updated')
        mine = s.save(one['id'], {**WANT, 'name': 'My pie'}, 2)
        self.assertEqual((mine['rev'], mine['edited']), (3, True))
        again, how = s.send(WANT, link)                                 # the page again never undoes a person's change
        self.assertEqual((again['name'], how, len(s.kept), s.sent['n']), ('My pie', 'yours', 1, 4))
        with self.assertRaises(store.Full):
            s.save(one['id'], WANT, 2)                                  # changed somewhere else since
        self.assertEqual(len(list((self.dir / 'versions').iterdir())), 2)
        s.remove(one['id'])
        again = store.Store(self.dir)
        self.assertEqual((again.kept, list(again.removed), again.sent['n'], again.key), ({}, [one['id']], 4, s.key))
        self.assertEqual(again.restore(one['id'])['name'], 'My pie')
        self.assertEqual(store.Store(self.dir).kept[one['id']]['steps'], WANT['steps'])
        self.assertEqual({p.stat().st_mode & 0o077 for p in self.dir.rglob('*') if p.is_file()}, {0})

    def test_a_link_is_a_link_with_its_title_beside_it(self):
        asked = []
        page = lambda url: asked.append(url) or ('https://site.example/pie', PAGE)
        link = 'https://share.example/BMV'
        for text in (link, ' %s\n' % link, 'Lemon Chicken Recipe - Site.example ' + link, 'Lemon chicken\n' + link):
            self.assertEqual(service.take(self.store, {'text': text}, page)[0]['url'], 'https://site.example/pie')
        self.assertEqual((asked, len(self.store.kept)), ([link] * 4, 1))
        self.assertEqual(service.take(self.store, {'text': TEXT + '\nFrom ' + link}, page)[0]['name'], 'Pancakes')     # a recipe that names its page is read as it is

    def test_a_file_it_cannot_read_costs_the_others_nothing(self):
        one, _ = self.store.send(WANT)
        bad = self.dir / 'recipes' / 'r00000000000000a1.json'
        bad.write_text('{')
        said = []
        self.assertEqual(list(store.Store(self.dir, log=said.append).kept), [one['id']])
        self.assertEqual(said, [{'event': 'recipe_unreadable', 'file': bad.name}])
        self.assertTrue(bad.exists())

    def test_what_a_gateway_is_told_fits_its_line(self):
        for i in range(260):
            self.store.add({**WANT, 'name': '%03d ' % i + 'é' * 110, 'serves': 'é' * 40, 'time': 'é' * 40})
        frame = service.told(self.store)
        self.assertGreater(len(frame['recipes']), 100)
        self.assertLessEqual(len(json.dumps(frame, ensure_ascii=False).encode()), 62000)


class TellingHome(unittest.TestCase):
    URL, TOKEN = 'https://us-central1-example-house.cloudfunctions.net/house', 'synthetic-token-' + 'x' * 30

    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir, self.said, self.letters, self.there = Path(d.name), [], [], {}
        self.store = store.Store(self.dir)

    def agent(self, config, letter):
        """RupertHome, as far as the Pi can tell: it asks for what it lacks, two at a time."""
        self.letters.append(letter)
        self.there.update({r['id']: r for r in letter['recipes']})
        return [k['id'] for k in letter['kept'] if self.there.get(k['id'], {}).get('rev') != k['rev']][:2]

    def test_what_changed_is_sent_whole_once_and_nothing_when_nothing_did(self):
        made = [self.store.add({**WANT, 'name': 'Dish %d' % i}) for i in range(3)]
        agent = home.Home(self.store, ('x', 'y'), self.said.append, self.agent)
        agent.tell()
        self.assertEqual(set(self.there), {o['id'] for o in made})
        self.assertEqual([len(l['recipes']) for l in self.letters], [0, 2, 1])
        self.assertEqual(set(self.there[made[0]['id']]), set(home.SENT))
        self.store.show(made[0]['id'])                                  # only sent to the kitchen again
        agent.tell()
        self.assertEqual(len(self.letters), 3)
        self.store.save(made[0]['id'], {**WANT, 'name': 'Mine'}, 1)
        self.store.remove(made[1]['id'])
        agent.tell()
        self.assertEqual((self.there[made[0]['id']]['name'], len(self.letters[-1]['kept']), len(self.letters)), ('Mine', 2, 5))

    def test_a_letter_is_bounded_and_an_agent_that_never_learns_is_left(self):
        for i in range(3):
            self.store.add({**WANT, 'name': 'Dish %d' % i})
        with mock.patch.object(home, 'LETTER', 1):
            home.Home(self.store, ('x', 'y'), self.said.append, self.agent).tell()
        self.assertEqual((max(len(l['recipes']) for l in self.letters), len(self.there)), (1, 3))
        one = [self.store.rows()[0]['id']]
        with self.assertRaises(ValueError):
            home.Home(self.store, ('x', 'y'), self.said.append, lambda config, letter: one).tell()

    def test_a_failure_is_a_word_and_is_tried_again(self):
        self.store.add(WANT)
        done, tries = threading.Event(), []

        def shaky(config, letter):
            tries.append(1)
            if len(tries) == 1:
                raise OSError(self.TOKEN)
            done.set()
            return []
        with mock.patch.object(home, 'AGAIN', 0.01):
            home.Home(self.store, ('x', 'y'), self.said.append, shaky).start()
            self.assertTrue(done.wait(5))
        self.assertEqual(self.said[0], {'event': 'recipes_home', 'state': 'unreachable'})
        self.assertNotIn(self.TOKEN, json.dumps(self.said))

    def test_only_with_its_file_and_only_to_ones_own_agent(self):
        file = self.dir / 'home.json'
        self.assertIsNone(home.connect(self.store, None, self.said.append))
        self.assertIsNone(home.connect(self.store, file, self.said.append))
        self.assertEqual(self.said, [])
        for bad in ('{', '[]', {'base_url': 'http' + self.URL[5:], 'token': self.TOKEN}, {'base_url': 'https://example.com/house', 'token': self.TOKEN}, {'base_url': self.URL, 'token': 'short'}):
            file.write_text(bad if isinstance(bad, str) else json.dumps(bad))
            self.assertIsNone(home.connect(self.store, file, self.said.append))
        self.assertEqual(self.said, [{'event': 'recipes_home', 'state': 'file_refused'}] * 5)
        file.write_text(json.dumps({'base_url': self.URL, 'token': self.TOKEN}))
        self.assertEqual(home.connect(self.store, file, self.said.append).config, (self.URL + '/recipes', self.TOKEN))


class Serving(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        d = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(d.cleanup)
        names = mock.patch.object(service, 'NAMES', service.own_names(name='Gateway.example'))
        names.start()
        self.addCleanup(names.stop)
        self.store = store.Store(d.name)
        self.door = service.Door(self.store)
        self.door.loop = asyncio.get_running_loop()
        self.store.changed = self.door.changed
        self.path = d.name + '/s'
        self.server = await asyncio.start_unix_server(self.door.client, self.path, limit=service.LINE_MOST)
        self.web = service.Web(('::1', 0), service.handler(self.store))
        threading.Thread(target=self.web.serve_forever, daemon=True).start()
        quiet = contextlib.redirect_stdout(io.StringIO())
        self.said = quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    async def asyncTearDown(self):
        await asyncio.to_thread(self.web.shutdown)
        self.web.server_close()
        self.server.close()

    async def ask(self, method, path, body=None, **headers):
        def go():
            c = http.client.HTTPConnection('::1', self.web.server_address[1], timeout=5)
            c.request(method, path, None if body is None else json.dumps(body), {'Host': 'gateway.local:9459', 'X-Rupert-Key': self.store.key, **headers})
            r = c.getresponse()
            data = r.read()
            c.close()
            return r.status, data
        status, data = await asyncio.to_thread(go)
        return status, json.loads(data) if data[:1] in b'{[' else data.decode()

    async def test_a_sent_recipe_reaches_the_gateway_and_comes_back_whole(self):
        reader, writer = await asyncio.open_unix_connection(self.path, limit=service.LINE_MOST)

        async def line():
            return json.loads(await asyncio.wait_for(reader.readline(), 5))

        async def do(**what):
            writer.write(json.dumps({'n': 7, **what}).encode() + b'\n')
            while 'told' in (answer := await line()):
                pass
            return answer

        async def told(true):
            while not true(frame := await line()):
                pass
            return frame
        self.assertEqual(await do(do='hello', client='room'), {'n': 7, 'ok': True})
        self.assertEqual(await line(), {'told': 'recipes', 'sent': None, 'recipes': []})
        status, answer = await self.ask('POST', '/api/send', {'url': 'https://site.example/x', 'recipe': NODE['@graph'][1]})
        self.assertEqual((status, answer['how'], answer['recipe']['name']), (200, 'new', WANT['name']))
        ident = answer['recipe']['id']
        frame = await told(lambda f: f['sent'] is not None)
        self.assertEqual((frame['sent']['id'], frame['recipes'][0]['steps']), (ident, 3))
        whole = await do(do='get', id=ident)
        self.assertEqual({k: whole['recipe'][k] for k in WANT}, WANT)
        self.assertNotIn('url', whole['recipe'])
        self.assertEqual(await do(do='get', id='r00000000000000a1'), {'n': 7, 'ok': False})
        self.assertEqual(await do(do='remove', id=ident), {'n': 7, 'ok': True})
        self.assertEqual((service.told(self.store)['sent'], list(self.store.removed)), (None, [ident]))
        self.assertEqual((await self.ask('POST', '/api/restore', {'id': ident}))[0], 200)
        self.assertEqual((await told(lambda f: f['recipes']))['recipes'][0]['id'], ident)
        writer.close()
        self.assertNotIn('chicken', self.said.getvalue())

    def test_the_names_of_the_machine_it_runs_on(self):
        self.assertEqual(service.own_names(name='Gateway.example'), {'localhost', 'gateway', 'gateway.local'})
        self.assertEqual(service.own_names(['Recipes.House.test.'], name='gateway'), {'localhost', 'gateway', 'gateway.local', 'recipes.house.test'})

    async def test_only_this_page_and_its_button_change_anything(self):
        body = {'text': TEXT}
        self.assertEqual((await self.ask('POST', '/api/send', body, **{'X-Rupert-Key': 'none'}))[0], 403)
        for host in ('evil.example', 'gateway.local.evil.example:9459'):
            self.assertEqual((await self.ask('POST', '/api/send', body, Host=host))[0], 421)
            self.assertEqual((await self.ask('GET', '/', Host=host))[0], 421)
        self.assertEqual((await self.ask('OPTIONS', '/api/send'))[0], 501)       # no other site is ever allowed the header
        self.assertEqual(self.store.kept, {})
        status, page = await self.ask('GET', '/')
        self.assertIn(self.store.key, page)
        self.assertIn('"http://gateway.local:9459"', page)
        self.assertEqual((await self.ask('POST', '/api/send', body))[1]['recipe']['name'], 'Pancakes')
        for path, sent, want in (('/api/send', {'text': 'hello'}, 422), ('/api/save', {'id': 'r00000000000000a1', 'recipe': WANT}, 404), ('/api/remove', {'id': '../key'}, 404),
                                 ('/api/send', [], 400), ('/api/nothing', {}, 404), ('/api/send', {'text': 'x' * 1_000_001}, 413)):
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.assertEqual((await self.ask('POST', path, sent))[0], want, path)
        self.assertEqual(len((await self.ask('GET', '/recipes.json'))[1]), 1)


class Stopping(unittest.TestCase):
    def test_it_stops_at_once_with_a_gateway_connected(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as d:
            path = d + '/s'
            it = subprocess.Popen([sys.executable, '-m', 'recipes.service', '--state', d, '--socket', path, '--port', '0', '--bind', '::1'],
                                  cwd=Path(__file__).resolve().parent.parent, stdout=subprocess.PIPE, env={**os.environ, 'PYTHONUNBUFFERED': '1'})
            try:
                self.assertIn(b'recipes_listening', it.stdout.readline())

                async def gateway():
                    reader, writer = await asyncio.open_unix_connection(path)
                    writer.write(b'{"n":1,"do":"hello"}\n')
                    self.assertTrue(json.loads(await reader.readline())['ok'])
                    it.send_signal(signal.SIGTERM)
                    self.assertEqual(await asyncio.to_thread(it.wait, 10), 0)
                    writer.close()
                asyncio.run(gateway())
            finally:
                it.kill()
                it.wait()
                it.stdout.close()


if __name__ == '__main__':
    unittest.main()
