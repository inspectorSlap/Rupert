"""The titles engine (gateway/tv_titles.py) against a fake TV, a fake helper and a fake catalogue:
what is sent to the TV, in which order, exactly once; what each failure ends as; the recents
and what was opened from here. Nothing leaves this process.

Run: python3 -m unittest test_tv_titles (from this directory)
"""
import asyncio, contextlib, copy, io, json, os, stat, sys, tempfile, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import catalogue  # noqa: E402
import protocol_validators as pv  # noqa: E402
import test_tv  # noqa: E402
import tv_launch  # noqa: E402
import tv_titles  # noqa: E402
from tv import APPS, Tv  # noqa: E402

A, B = 'test-tablet', 'tablet-b'
FAMILY = 'samsung-tizen-2024'
KEY = bytes(range(32))
UUID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
SERVICES = ('app_netflix', 'app_hulu', 'app_hbo', 'app_plex')
APP_KEYS = ['app_netflix', 'app_hulu', 'app_hbo']
POSTER = (HERE / 'test-fixtures' / 'catalogue' / 'poster.jpg').read_bytes()


def quick_table():
    """The real table with every settle time shortened, so tests do not wait three seconds."""
    raw = json.loads(tv_launch.TABLE.read_text(encoding='utf-8'))
    for row in raw['rows']:
        if row['stop_first']:
            row['stop_first']['settle_ms'] = 20
    return tv_launch.Table(raw)


TABLE = quick_table()


def offer(service, row=None, ident=None, label=None, obj='fake:1'):
    return {'service': service, 'row': row, 'id': ident, 'label': label, 'object': obj}


def a_title(name, year=2020, kind='movie', offers=(), poster='fake:poster-1', obj='fake:1'):
    return catalogue.title('fake', obj, name, year, kind, 'About ' + name + '.', poster, list(offers))


BEAR = a_title('The Kite', 2022, 'series', [offer('app_hulu', 'hulu', UUID)])
THINGS = a_title('Lanterns Adrift', 2016, 'series', [offer('app_netflix', 'netflix', '90072593', obj='fake:2')], obj='fake:2')
PROPHECY = a_title('Tide: Soundings', 2024, 'series', [offer('app_hbo', None, None, obj='fake:3')], poster=None, obj='fake:3')
NOWHERE = a_title('Nowhere', 1999, 'movie', [], obj='fake:4')
DEAD = a_title('Night of the Paper Moon', 1968, 'movie',
               [offer('app_plex', 'plex-library', '0123456789abcdef0123456789abcdef01234567/48213', 'Attic server', obj='fake:5')], obj='fake:5')


class FakeCatalogue(catalogue.Catalogue):
    name = 'fake'

    def __init__(self):
        self.answers = {'the kite': [BEAR, NOWHERE], 'lanterns adrift': [THINGS], 'tide': [PROPHECY], 'dead': [DEAD], 'nothing': []}
        self.searched, self.looked, self.pictures = [], [], []
        self.fails = None
        self.gate = None
        self.now = {}                       # object -> the title as the catalogue has it now (lookup); absent: gone
        self.poster_bytes = catalogue.clean_jpeg(POSTER)

    def search(self, text):
        self.searched.append(text)
        if self.gate is not None:
            self.gate.wait(5)
        if self.fails is not None:
            raise self.fails
        return copy.deepcopy(self.answers.get(text.casefold(), []))

    def lookup(self, obj):
        self.looked.append(obj)
        if self.fails is not None:
            raise self.fails
        return copy.deepcopy(self.now.get(obj))

    def poster(self, key):
        self.pictures.append(key)
        return self.poster_bytes


class FakeHelper:
    """The helper app on the TV, as far as the gateway can tell: opened by the TV's app launch,
    it collects the one job with a nonce, checks the signature as the real one does, and reports."""

    def __init__(self, channel):
        self.channel = channel
        self.behaviour = 'launched'         # or: 'error', 'refused', 'silent' (collects, never reports), 'absent' (never collects)
        self.jobs = []
        self.delay = 0.01

    async def run(self):
        await asyncio.sleep(self.delay)
        if self.behaviour == 'absent':
            return
        nonce = 'ab' * 16
        job = self.channel.collect(nonce)
        if job is None:
            return
        assert job['n'] == nonce
        assert job['mac'] == tv_titles.job_mac(KEY, job['job'], job['row'], job['id'], nonce, job['tag'])
        row = TABLE.rows[job['row']]
        self.jobs.append({'row': job['row'], 'id': job['id'], 'target': row.target, 'data': row.fill(job['id'])})
        if self.behaviour == 'silent':
            return
        await asyncio.sleep(self.delay)
        self.channel.report({'job': job['job'], 'outcome': self.behaviour, 'detail': '',
                             'mac': tv_titles.report_mac(KEY, job['job'], self.behaviour, '')})


class FakeLink:
    """The TV as this lane reaches it. Records every request in order."""

    def __init__(self, loop, helper):
        self.loop, self.helper = loop, helper
        self.sent = []
        self.stop_fails = self.close_fails = self.helper_fails = self.app_fails = None
        self.opens_helper = True
        self.helper_left = False            # a helper still on the TV from an earlier open
        self.running = set()                # store ids of apps open on the TV
        self.closes = set()                 # store ids the TV's own close answers 200 for though not in running
        self.shows = []                     # what the TV answers, in turn, when asked if an app is on the screen; then None

    def showing(self, app_id):
        self.sent.append(('showing', app_id))
        return self.shows.pop(0) if self.shows else None

    def stop(self, name):
        self.sent.append(('stop', name))
        if self.stop_fails is not None:
            raise self.stop_fails

    def close(self, app_id):
        self.sent.append(('close', app_id))
        if app_id == TABLE.helper:
            if not self.helper_left:
                raise tv_titles.Refused('http-500')     # what the TV answers for an app that is not running
            return
        if app_id in self.running:
            self.running.discard(app_id)
            return
        if self.close_fails is None and app_id not in self.closes:
            raise tv_titles.Refused('http-500')
        if self.close_fails is not None:
            raise self.close_fails

    def open(self, app_id):
        self.sent.append(('open', app_id))
        if app_id == TABLE.helper:
            if self.opens_helper:
                self.loop.call_soon_threadsafe(lambda: asyncio.ensure_future(self.helper.run()))
            if self.helper_fails is not None:
                raise self.helper_fails
        elif self.app_fails is not None:
            raise self.app_fails


class Engine(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = str(Path(self.tmp.name) / 'tv-titles.json')
        self.out = contextlib.redirect_stdout(io.StringIO())
        self.log = self.out.__enter__()
        self.ha = test_tv.FakeTv()
        keys = test_tv.CONFIG['tv']['keys'] + APP_KEYS
        self.tv = Tv({**test_tv.config(keys=keys), 'allowed_devices': [A, B]}, self.ha, interval=.02, expiry=.5, confirm=(.05, .05), extra=tuple(APP_KEYS))
        await self.tv.refresh()
        self.catalogue = FakeCatalogue()
        self.config = {'host': '192.0.2.20', 'family': FAMILY, 'key': KEY, 'port': 9451, 'services': SERVICES, 'catalogue': {}}
        self.titles = self.make()
        self.changes = 0
        self.titles.changed = self.count

    def count(self):
        self.changes += 1

    def make(self):
        titles = tv_titles.Titles(self.tv, self.config, TABLE, self.catalogue, tv_titles.Store(self.state, self.tv.id), link=object())
        self.helper = FakeHelper(titles.channel)
        self.link = titles.link = FakeLink(asyncio.get_running_loop(), self.helper)
        self.tv.key_seen, self.tv.state_seen = titles.key_seen, titles.state_seen
        return titles

    async def asyncTearDown(self):
        self.titles.close()
        self.tv.close()
        self.out.__exit__(None, None, None)
        logged = self.log.getvalue()
        # Logs are content-free: no words searched, no title, no id, no ref.
        for secret in ('the kite', 'The Kite', 'Lanterns', UUID, '90072593', 'Attic', KEY.hex()):
            self.assertNotIn(secret, logged)
        for line in logged.splitlines():
            record = json.loads(line)
            if record.get('event') == 'tv_titles_trace':
                self.assertLessEqual(set(record), {'event', 'stage', 'outcome', 'reason', 'ms', 'state', 'count', 'source'})
        self.tmp.cleanup()

    async def found(self, words='the kite'):
        state, titles = await self.titles.search(words)
        self.assertEqual(state, 'found')
        return titles

    async def ref(self, words='the kite', title=0, offer=0):
        return (await self.found(words))[title]['offers'][offer]['ref']

    def frame(self, ident=A):
        frame = self.titles.frame(ident)
        pv.check('tv-titles-v1', 'tv_titles', frame)
        return frame


class Searching(Engine):
    async def test_results_carry_refs_and_handles_and_never_an_id(self):
        titles = await self.found()
        pv.check('tv-titles-v1', 'tv_title_results', {'v': 1, 'type': 'tv_title_results', 'search_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2',
                                                       'state': 'found', 'titles': titles})
        bear, nowhere = titles
        self.assertEqual((bear['title'], bear['year'], bear['kind'], bear['description']), ('The Kite', 2022, 'series', 'About The Kite.'))
        self.assertEqual([(o['service'], o['link']) for o in bear['offers']], [('app_hulu', True)])
        self.assertRegex(bear['offers'][0]['ref'], '^[A-Za-z0-9_-]{16}$')
        self.assertRegex(bear['thumb'], '^[A-Za-z0-9_-]{16}$')
        self.assertEqual(nowhere['offers'], [])                     # not on the household's services
        text = json.dumps(titles)
        for hidden in (UUID, '"row"', '"id"', 'LBUAQX1exg', 'fake:1', 'poster-1'):
            self.assertNotIn(hidden, text)
        self.assertEqual(self.catalogue.searched, ['the kite'])

    async def test_the_same_words_within_ten_minutes_ask_the_catalogue_once(self):
        first = await self.found('The Kite')
        again = await self.found(' the  kite ')
        self.assertEqual(first, again)
        self.assertEqual(len(self.catalogue.searched), 1)

    async def test_none_and_unavailable(self):
        self.assertEqual(await self.titles.search('nothing'), ('none', []))
        self.catalogue.fails = catalogue.Unavailable('timeout')
        self.assertEqual(await self.titles.search('anything else'), ('unavailable', []))
        self.catalogue.fails = RuntimeError('a fault')
        self.assertEqual(await self.titles.search('another'), ('unavailable', []))

    async def test_an_answer_that_takes_too_long_is_unavailable(self):
        import threading
        self.catalogue.gate = threading.Event()
        with mock.patch.object(tv_titles, 'SEARCH_SECONDS', 0.05):
            self.assertEqual(await self.titles.search('the kite'), ('unavailable', []))
        self.catalogue.gate.set()

    async def test_one_search_at_a_time_one_waits_and_a_newer_one_replaces_it(self):
        import threading
        self.catalogue.gate = threading.Event()
        first = asyncio.ensure_future(self.titles.search('the kite'))
        await asyncio.sleep(0.05)
        second = asyncio.ensure_future(self.titles.search('lanterns adrift'))
        await asyncio.sleep(0.01)
        third = asyncio.ensure_future(self.titles.search('tide'))
        await asyncio.sleep(0.01)
        self.assertEqual(await second, ('refused', []))             # replaced while it waited
        self.assertEqual(self.catalogue.searched, ['the kite'])     # only one request is out
        self.catalogue.gate.set()
        self.assertEqual((await first)[0], 'found')
        self.assertEqual((await third)[0], 'found')
        self.assertEqual(self.catalogue.searched, ['the kite', 'tide'])
        self.assertFalse(self.titles.searching)

    async def test_at_most_twenty_searches_in_ten_minutes(self):
        self.catalogue.answers = {}
        for n in range(tv_titles.SEARCHES_MOST):
            self.assertEqual(await self.titles.search('words %d' % n), ('none', []))
        self.assertEqual(await self.titles.search('one more'), ('refused', []))
        self.assertEqual(len(self.catalogue.searched), 20)
        # Words already answered still come from memory.
        self.assertEqual(await self.titles.search('Words  19'), ('none', []))

    async def test_an_offer_without_a_title_form_is_app_only_and_one_the_tv_cannot_open_is_left_out(self):
        prophecy = (await self.found('tide'))[0]
        self.assertEqual([(o['service'], o['link']) for o in prophecy['offers']], [('app_hbo', False)])
        self.assertIsNone(prophecy['thumb'])
        # Plex is searched but is not one of this TV's app keys: without a title form there would be nothing to open.
        self.catalogue.answers['plex only'] = [a_title('P', offers=[offer('app_plex', None, None)])]
        self.assertEqual((await self.found('plex only'))[0]['offers'], [])
        dead = (await self.found('dead'))[0]
        self.assertEqual(dead['offers'], [{'ref': dead['offers'][0]['ref'], 'service': 'app_plex', 'link': True, 'label': 'Attic server'}])
        # A library copy's tags go to the tablet with it; an offer without tags has none.
        tagged = dict(offer('app_plex', 'plex-library', '0123456789abcdef0123456789abcdef01234567/48214', 'Shed', obj='fake:6'), tags='1080P · WEB · 9 MBPS')
        self.catalogue.answers['two copies'] = [a_title('Two Copies', offers=[tagged])]
        copy = (await self.found('two copies'))[0]['offers'][0]
        self.assertEqual((copy['label'], copy['tags']), ('Shed', '1080P · WEB · 9 MBPS'))

    async def test_a_row_that_is_not_enabled_for_this_tvs_family_does_not_link(self):
        self.config['family'] = 'samsung-tizen-2099'
        self.titles.close()
        self.titles = self.make()
        self.assertEqual([(o['service'], o['link']) for o in (await self.found())[0]['offers']], [('app_hulu', False)])

    async def test_at_most_thirty_titles_and_four_offers(self):
        many = [offer(s, None, None) for s in ('app_netflix', 'app_hulu', 'app_hbo')] * 3
        self.catalogue.answers['many'] = [a_title('T%d' % n, offers=many) for n in range(40)]
        titles = await self.found('many')
        self.assertEqual(len(titles), 30)
        self.assertTrue(all(len(t['offers']) == 4 for t in titles))

    async def test_titles_on_the_households_services_come_first_in_the_catalogues_order(self):
        ours = [offer('app_hulu', None, None)]
        self.catalogue.answers['mixed'] = [a_title('A', offers=[]), a_title('B', offers=ours), a_title('C', offers=[]), a_title('D', offers=ours)]
        self.assertEqual([t['title'] for t in await self.found('mixed')], ['B', 'D', 'A', 'C'])

    async def test_a_frame_of_long_descriptions_in_a_wide_script_is_cut_to_fit_the_line(self):
        wide = '\u6620' * 600                # three bytes a unit
        titles = tv_titles.fit([{'title': 'T%d' % n, 'year': 2020, 'kind': 'movie', 'description': wide, 'thumb': None, 'offers': []} for n in range(30)])
        self.assertLessEqual(len(json.dumps(titles, separators=(',', ':'), ensure_ascii=False).encode('utf-8')), tv_titles.FRAME_BYTES)
        lengths = {len(t['description']) for t in titles}
        self.assertEqual(len(lengths), 1)                   # all cut alike
        self.assertTrue(250 <= lengths.pop() <= 300)
        plain = [{'title': 'T', 'year': 2020, 'kind': 'movie', 'description': 'x' * 600, 'thumb': None, 'offers': []}] * 30
        self.assertEqual(tv_titles.fit(plain), plain)       # plain text is left whole


class Opening(Engine):
    async def test_a_title_is_opened_by_one_job_through_the_helper(self):
        ref = await self.ref()
        self.assertEqual(await self.titles.open(A, ref), ('opened', None))
        # To the TV: a close of any helper left from before (none: the TV says no), then the
        # helper's launch, once. Nothing else.
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        # What the helper was given, and what it builds from its own row.
        self.assertEqual(self.helper.jobs, [{'row': 'hulu', 'id': UUID, 'target': 'LBUAQX1exg.Hulu',
                                             'data': [('PAYLOAD', '{"values":"{ \\"contentId\\":\\"%s\\", \\"autoplay\\":\\"true\\",\\"source\\":\\"search\\"}"}' % UUID)]}])
        self.assertEqual(self.ha.sent, [])                          # the key lane sent nothing
        frame = self.frame()
        self.assertEqual((frame['opened']['title'], frame['opened']['service'], frame['opened']['by']), ('The Kite', 'app_hulu', 'here'))
        self.assertEqual(self.frame(B)['opened']['by'], 'other')
        self.assertEqual([(r['title'], r['year'], r['kind'], r['service'], r['keep']) for r in frame['recent']], [('The Kite', 2022, 'series', 'app_hulu', False)])
        self.assertEqual(frame['recent'][0]['ref'], frame['opened']['ref'])
        self.assertEqual(frame['services'], list(SERVICES))
        self.assertGreaterEqual(self.changes, 1)
        self.assertIsNone(self.titles.flight)
        self.assertIsNone(self.titles.channel.job)

    async def test_netflix_is_stopped_first_then_the_settle_time_then_the_helper(self):
        ref = await self.ref('lanterns adrift')
        started = asyncio.get_running_loop().time()
        self.assertEqual(await self.titles.open(A, ref), ('opened', None))
        self.assertEqual(self.link.sent, [('stop', 'Netflix'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        self.assertGreaterEqual(asyncio.get_running_loop().time() - started, 0.02)
        self.assertEqual(self.helper.jobs[0]['data'], [('action_play_url', 'm=90072593&trackId=15539201&showMovieInfoOnly=false'), ('NETFLIX_SOURCE_TYPE', '4')])
        self.assertEqual(self.helper.jobs[0]['target'], 'org.tizen.netflix-app')

    async def test_a_plex_library_title_is_stopped_first_and_carries_the_servers_name(self):
        ref = await self.ref('dead')
        self.assertEqual(await self.titles.open(A, ref), ('opened', None))
        self.assertEqual(self.link.sent, [('stop', 'Plex'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        self.assertEqual(self.helper.jobs[0]['row'], 'plex-library')
        frame = self.frame()
        self.assertEqual((frame['opened']['label'], frame['recent'][0]['label']), ('Attic server', 'Attic server'))

    async def test_a_dial_stop_that_fails_is_followed_by_the_tvs_own_close_then_the_open(self):
        # When every DIAL stop failed (within 0.2 s), each open ended NOT OPENED.
        for failure in (tv_titles.Refused('http-404'), tv_titles.Uncertain('no-connection')):
            self.link.sent.clear()
            self.link.stop_fails = failure
            self.assertEqual(await self.titles.open(A, await self.ref('lanterns adrift')), ('opened', None))
            self.assertEqual(self.link.sent, [('stop', 'Netflix'), ('close', '3201907018807'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])

    async def test_neither_stop_answering_still_opens_the_title(self):
        self.link.stop_fails = tv_titles.Uncertain('timeout')
        self.link.close_fails = tv_titles.Refused('http-501')
        self.assertEqual(await self.titles.open(A, await self.ref('lanterns adrift')), ('opened', None))
        self.assertEqual(self.link.sent, [('stop', 'Netflix'), ('close', '3201907018807'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        self.assertEqual(self.frame()['recent'][0]['service'], 'app_netflix')

    async def test_refused_while_the_tv_is_not_reported_on(self):
        ref = await self.ref()
        for state in ({'available': True, 'power': False, 'muted': None}, {'available': False, 'power': None, 'muted': None}, OSError('down')):
            self.ha.state = state
            self.assertEqual(await self.titles.open(A, ref), ('refused', 'tv-off'))
        self.assertEqual(self.link.sent, [])
        self.ha.state = {'available': True, 'power': True, 'muted': None}
        self.assertEqual(await self.titles.open(A, ref), ('opened', None))

    async def test_a_tv_that_does_not_answer_is_sent_the_open_and_said_unknown(self):
        # Only the TV itself saying standby holds a title back. Silent, with Home Assistant
        # reporting off, the open goes and the row says unknown.
        ref = await self.ref()
        def silent():
            raise TimeoutError()
        self.ha.power = silent
        self.tv.reach_looks, self.tv.wake_looks, self.tv.ready_settle = (.01,) * 4, ((.01,) * 5, (.01,) * 4), .01
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, ref), ('opened', None))
        self.assertIsNone(self.tv.row()['power'])
        self.assertEqual(self.tv.front, 'app_hulu')                 # On TV: the title's app
        self.ha.power = lambda: False                                # standby, and it stays so: two keys, then the honest answer
        self.assertEqual(await self.titles.open(A, ref), ('refused', 'tv-off'))
        self.assertIs(self.tv.row()['power'], False)
        self.assertEqual(self.ha.sent, ['power_on', 'power_on'])

    async def test_a_title_tapped_while_the_tv_is_off_turns_it_on_and_then_opens(self):
        # A title tapped while the TV is off turns the TV on, not a refusal.
        self.tv.wake_looks, self.tv.ready_settle = ((.01,) * 5, (.01,) * 4), .01
        asked = []
        def own():
            asked.append(len(self.ha.sent))
            return len(asked) > 3                                    # on at the third look after the key
        self.ha.power = own
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        lane = asyncio.ensure_future(self.tv.run())                  # a key tapped meanwhile keeps its lane
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(self.ha.sent, ['power_on'])                 # one key, and the toggle never after its on
        self.assertIs(self.tv.row()['power'], True)
        self.assertIn('turned_on', self.log.getvalue())
        lane.cancel()

    async def test_a_tv_that_is_off_and_says_neither_word_is_turned_on_too(self):
        # Some TVs that are off answer at once with no on or standby; Home Assistant said off, and
        # the title was refused without the TV ever being turned on.
        self.tv.wake_looks, self.tv.ready_settle = ((.01,) * 5, (.01,) * 4), .01
        looks, pressed = [], []
        async def power_key():
            pressed.append(1)
        self.tv.power_key = power_key
        def own():
            if not pressed:
                return None
            looks.append(1)
            if len(looks) < 7:
                raise TimeoutError()                                 # coming on: off the network for a while
            return True
        self.ha.power = own
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual((pressed, self.ha.sent), ([1], []))               # one key only: never a second on a guess

    async def test_a_tv_that_never_says_a_word_is_opened_on_once_home_assistant_says_on(self):
        self.tv.wake_looks, self.tv.ready_settle = ((.01,) * 5, (.01,) * 4), .01
        self.ha.power = lambda: None
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        pressed = []
        async def power_key():
            pressed.append(1)
            self.ha.state = {'available': True, 'power': True, 'muted': None}
        self.tv.power_key = power_key
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(pressed, [1])

    async def test_a_tv_we_just_turned_on_is_never_turned_off_by_the_next_title(self):
        # Seen on a TV: a title turned it on and did not open, a second tap did nothing, and a
        # title in another app turned it off: its answer still carried neither word, Home
        # Assistant still said off, and the power key is a toggle.
        self.tv.wake_looks, self.tv.ready_settle = ((.01,) * 5, (.01,) * 4), .01
        self.ha.power = lambda: None
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        pressed = []
        async def power_key():
            pressed.append(1)
        self.tv.power_key = power_key
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(await self.titles.open(A, await self.ref('lanterns adrift')), ('opened', None))
        self.assertEqual(pressed, [1])                               # one key in all: the TV stays on
        self.tv.note_power('power_off')                              # turned off from the tablet: off is off again
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(pressed, [1, 1])
        self.tv.woke -= self.tv.key_stands                           # long after the key Home Assistant's off counts again
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(pressed, [1, 1, 1])

    async def test_a_tv_that_stops_saying_standby_after_the_key_is_opened_on(self):
        self.tv.wake_looks, self.tv.ready_settle = ((.01,) * 5, (.01,) * 4), .01
        pressed = []
        async def power_key():
            pressed.append(1)
        self.tv.power_key = power_key
        self.ha.power = lambda: None if pressed else False
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        await self.tv.refresh()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(pressed, [1])

    async def test_a_tv_that_says_neither_word_is_sent_no_key_while_home_assistant_says_on(self):
        self.ha.power = lambda: None
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(self.ha.sent, [])

    async def test_refused_while_another_open_is_out(self):
        first, second = await self.ref(), await self.ref('lanterns adrift')
        self.helper.delay = 0.1
        one = asyncio.ensure_future(self.titles.open(A, first))
        await asyncio.sleep(0.02)
        self.assertEqual(await self.titles.open(B, second), ('refused', 'busy'))
        self.assertEqual(await one, ('opened', None))
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])

    async def test_refused_while_the_key_lane_has_a_key_in_it(self):
        ref = await self.ref()
        self.tv.submit(A, None, 'a1', 'volume_up')                  # queued: the lane is not running in this test
        self.assertEqual(await self.titles.open(A, ref), ('refused', 'busy'))
        self.assertEqual(self.link.sent, [])
        self.assertEqual(len(self.tv.queue), 1)                     # and this lane took nothing out of that one

    async def test_a_series_kept_with_an_episode_link_opens_the_app_only(self):
        # A recent saved before the rule, which played the first episode from the start: HBO Max
        # alone, never the helper.
        item = {'kind': 'series', 'title': 'A Series', 'year': 2011, 'poster': None}
        kept = {'service': 'app_hbo', 'row': 'hbo-video', 'id': UUID, 'label': None, 'object': 'fake:9', 'confirmed': tv_titles.utc_now()}
        self.assertEqual(await self.titles.attempt(A, item, kept, None), ('opened-app-only', None))
        self.assertEqual(self.link.sent, [('open', '3202301029760')])
        # Once the catalogue gives the series' page, the kept one opens there.
        self.link.sent.clear()
        page = a_title('A Series', 2011, 'series', [offer('app_hbo', 'hbo', UUID, obj='fake:9')], obj='fake:9')
        with mock.patch.object(self.catalogue, 'lookup', return_value=page):
            self.assertEqual(await self.titles.attempt(A, item, kept, None), ('opened', None))
        self.assertEqual(self.helper.jobs[-1]['row'], 'hbo')

    async def test_a_ref_the_gateway_does_not_hold(self):
        self.assertEqual(await self.titles.open(A, 'never-issued-ref-1'), ('refused', 'ref'))
        ref = await self.ref()
        for held in self.titles.held.values():
            held['expires'] = 0                                     # six hours later
        self.assertEqual(await self.titles.open(A, ref), ('refused', 'ref'))
        self.assertEqual(self.link.sent, [])

    async def test_a_helper_left_from_an_earlier_open_is_closed_first(self):
        # The open right after one that worked can find the helper still there: it took no job,
        # and the tap opened the app only.
        self.link.helper_left = True
        with mock.patch.object(tv_titles, 'HELPER_SETTLE_SECONDS', 0.01):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        self.assertIn('"stage": "helper_closed"', self.log.getvalue().replace('":"', '": "'))

    async def test_an_app_already_open_is_closed_before_a_row_proven_from_not_running(self):
        # A title sent to an app that was open landed on the app's home screen (Disney+). Hulu is
        # such a row: closed, the settle time, then the helper.
        self.link.running.add('3201601007625')
        with mock.patch.object(tv_titles, 'CLOSED_SETTLE_SECONDS', 0.2):
            started = asyncio.get_running_loop().time()
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
            self.assertGreaterEqual(asyncio.get_running_loop().time() - started, 0.2)
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])
        self.assertIn('closed_first', self.log.getvalue())

    async def test_a_tv_that_does_not_answer_the_close_still_gets_the_open(self):
        self.link.helper_left = True
        with mock.patch.object(self.link, 'close', side_effect=tv_titles.Uncertain('timeout')):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(self.link.sent, [('open', 'RupLink001.deeplinkhelper')])

    async def test_the_tv_would_not_open_the_helper(self):
        # Not installed (the TV answers no): the app opens instead, what the person tapped for.
        self.link.helper_fails, self.link.opens_helper = tv_titles.Refused(), False
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened-app-only', None))
        self.assertEqual(self.link.sent[-1], ('open', '3201601007625'))

    async def test_the_helper_never_collects_its_job(self):
        self.helper.behaviour = 'absent'
        with mock.patch.object(tv_titles, 'JOB_SECONDS', 0.05):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened-app-only', None))
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper'), ('open', '3201601007625')])      # then the app, once
        self.assertEqual(self.frame()['recent'], [])

    async def test_the_helper_collects_and_never_reports(self):
        # The TV does not say the app is on the screen either (asked three times): not
        # confirmed, and that is all. The job was taken, so the title is in the recents.
        self.helper.behaviour = 'silent'
        self.link.shows = [False, None]
        with mock.patch.object(tv_titles, 'REPORT_SECONDS', 0.05), mock.patch.object(tv_titles, 'SHOWING_LOOKS', (0, 0.01, 0.01)):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('unknown', 'no-report'))
        self.assertIsNone(self.frame()['opened'])
        self.assertEqual([r['title'] for r in self.frame()['recent']], ['The Kite'])
        self.assertEqual([s for s in self.link.sent if s[0] == 'showing'], [('showing', tv_titles.APPS['app_hulu'][1])] * 3)

    async def test_no_report_but_the_tv_shows_the_app_is_an_open(self):
        # The open worked, the helper's report never came, and every later open was refused. The
        # TV's own word that the app is on the screen settles it.
        self.helper.behaviour = 'silent'
        self.link.shows = [True]
        with mock.patch.object(tv_titles, 'REPORT_SECONDS', 0.05):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual([r['title'] for r in self.frame()['recent']], ['The Kite'])
        self.assertEqual(self.link.sent[-1], ('showing', tv_titles.APPS['app_hulu'][1]))
        # And the next one opens too.
        self.helper.behaviour = 'launched'
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))

    async def test_no_report_and_the_app_is_on_the_screen_at_the_last_look(self):
        self.helper.behaviour = 'silent'
        self.link.shows = [False, None, False, True]
        with mock.patch.object(tv_titles, 'REPORT_SECONDS', 0.05), mock.patch.object(tv_titles, 'SHOWING_LOOKS', (0, 0.01, 0.01, 0.01)):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.assertEqual(len([s for s in self.link.sent if s[0] == 'showing']), 4)

    async def test_no_outcome_holds_back_the_next_open(self):
        # Every way an open can go wrong, and the next tap is sent like the first; not held in a
        # restarted gateway either, whose state directory still has the file an older one left.
        looks = mock.patch.object(tv_titles, 'SHOWING_LOOKS', (0, 0.01))
        for behaviour in ('silent', 'error', 'absent', 'refused'):
            self.helper.behaviour = behaviour
            with looks, mock.patch.object(tv_titles, 'REPORT_SECONDS', 0.05), mock.patch.object(tv_titles, 'JOB_SECONDS', 0.05):
                await self.titles.open(A, await self.ref())
            self.helper.behaviour = 'launched'
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None), behaviour)
            self.assertNotIn('held', self.frame())
        Path(self.state + '.hold').write_text('{"at":"2026-12-12T19:52:25Z","why":"no-report"}')
        self.titles.close()
        self.titles = self.make()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))

    async def test_a_title_the_tv_would_not_launch_opens_the_app(self):
        self.helper.behaviour = 'error'
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened-app-only', None))
        self.assertEqual(self.link.sent[-1], ('open', '3201601007625'))
        self.assertEqual(self.frame()['recent'], [])

    async def test_the_helper_refuses_its_job(self):
        # A helper built from other rows (a stale tag) launches nothing: the app opens instead.
        self.helper.behaviour = 'refused'
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened-app-only', None))

    async def test_a_launch_that_timed_out_may_still_have_opened_the_helper(self):
        self.link.helper_fails = tv_titles.Uncertain()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))

    async def test_a_launch_that_timed_out_and_no_helper_opens_the_app(self):
        self.link.helper_fails, self.link.opens_helper = tv_titles.Uncertain(), False
        with mock.patch.object(tv_titles, 'JOB_SECONDS', 0.05):
            self.assertEqual(await self.titles.open(A, await self.ref()), ('opened-app-only', None))

    async def test_nothing_is_ever_sent_twice(self):
        for behaviour, most in (('absent', 0.05), ('silent', 0.05), ('error', 5), ('refused', 5)):
            self.link.sent.clear()
            self.helper.behaviour = behaviour
            with mock.patch.object(tv_titles, 'JOB_SECONDS', most), mock.patch.object(tv_titles, 'REPORT_SECONDS', most), \
                    mock.patch.object(tv_titles, 'SHOWING_LOOKS', (0, 0.01, 0.01, 0.01)):
                await self.titles.open(A, await self.ref())
            await asyncio.sleep(0.05)
            # Reads of the TV (is the app on the screen) send it nothing: they are not counted.
            # The helper's launch goes once; where nothing was launched (it never collected its job,
            # refused it, or the TV would not launch the title) the app's own launch follows, once.
            expected = [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')] + ([('open', '3201601007625')] if behaviour in ('absent', 'refused', 'error') else [])
            self.assertEqual([s for s in self.link.sent if s[0] != 'showing'], expected, behaviour)

    async def test_an_id_that_does_not_fit_its_row_is_never_sent(self):
        ref = await self.ref()
        self.titles.held[ref]['offer']['id'] = UUID + '","x":"'
        self.assertEqual(await self.titles.open(A, ref), ('not-sent', 'id'))
        self.titles.held[ref]['offer']['id'] = None
        self.assertEqual(await self.titles.open(A, ref), ('not-sent', 'id'))
        self.assertEqual(self.link.sent, [])

    async def test_an_offer_without_a_title_form_opens_the_app_only(self):
        await self.titles.open(A, await self.ref())                 # something is "opened from here"
        self.link.sent.clear()
        ref = await self.ref('tide')
        self.assertEqual(await self.titles.open(A, ref), ('opened-app-only', None))
        self.assertEqual(self.link.sent, [('open', APPS['app_hbo'][1])])        # the app's own launch, as its key
        self.assertEqual(self.tv.front, 'app_hbo')
        frame = self.frame()
        self.assertIsNone(frame['opened'])                          # no title is claimed
        self.assertEqual([r['title'] for r in frame['recent']], ['The Kite'])

    async def test_an_app_launch_the_tv_refuses_or_that_times_out(self):
        self.link.app_fails = tv_titles.Refused()
        self.assertEqual(await self.titles.open(A, await self.ref('tide')), ('not-sent', 'app'))
        self.link.app_fails = tv_titles.Uncertain()
        self.assertEqual(await self.titles.open(A, await self.ref('tide')), ('unknown', 'timeout'))

    async def test_a_fault_part_way_is_unknown(self):
        self.titles.link = None                                     # anything of ours that breaks once the attempt has begun
        self.assertEqual(await self.titles.open(A, await self.ref()), ('unknown', 'timeout'))
        self.assertIsNone(self.titles.flight)


class TheSevenDayRule(Engine):
    async def opened_recent(self, words='the kite'):
        self.assertEqual(await self.titles.open(A, await self.ref(words)), ('opened', None))
        self.link.sent.clear()
        self.helper.jobs.clear()
        return self.titles.store.recent[0]

    async def test_a_fresh_recent_opens_without_asking_the_catalogue(self):
        recent = await self.opened_recent()
        self.assertEqual(await self.titles.open(B, recent['ref']), ('opened', None))
        self.assertEqual(self.catalogue.looked, [])
        self.assertEqual(self.frame(B)['opened']['by'], 'here')

    async def test_an_old_recent_is_asked_about_first_and_its_id_today_is_used(self):
        recent = await self.opened_recent()
        recent['confirmed'] = '2026-11-01T00:00:00Z'
        new = '11111111-2222-4333-8444-555555555555'
        self.catalogue.now['fake:1'] = a_title('The Kite', 2022, 'series', [offer('app_hulu', 'hulu', new)])
        self.assertEqual(await self.titles.open(A, recent['ref']), ('opened', None))
        self.assertEqual(self.catalogue.looked, ['fake:1'])
        self.assertEqual(self.helper.jobs[0]['id'], new)
        self.assertEqual(self.titles.store.recent[0]['id'], new)

    async def test_gone_from_the_service(self):
        recent = await self.opened_recent()
        recent['confirmed'] = '2026-11-01T00:00:00Z'
        self.assertEqual(await self.titles.open(A, recent['ref']), ('not-sent', 'gone'))            # the catalogue has no such title
        self.catalogue.now['fake:1'] = a_title('The Kite', 2022, 'series', [offer('app_netflix', 'netflix', '90072593')])
        self.assertEqual(await self.titles.open(A, recent['ref']), ('not-sent', 'gone'))            # it left this service
        self.catalogue.now['fake:1'] = a_title('The Kite', 2022, 'series', [offer('app_hulu', None, None)])
        self.assertEqual(await self.titles.open(A, recent['ref']), ('not-sent', 'gone'))            # no id for it any more
        self.assertEqual(self.link.sent, [])

    async def test_the_catalogue_cannot_be_asked(self):
        recent = await self.opened_recent()
        recent['confirmed'] = '2026-11-01T00:00:00Z'
        self.catalogue.fails = catalogue.Unavailable('timeout')
        self.assertEqual(await self.titles.open(A, recent['ref']), ('not-sent', 'catalogue'))
        self.assertEqual(self.link.sent, [])


class Recents(Engine):
    async def open_titles(self, count):
        for n in range(count):
            self.catalogue.answers['t%d' % n] = [a_title('Title %d' % n, 2000 + n, offers=[offer('app_hulu', 'hulu', UUID, obj='fake:t%d' % n)], obj='fake:t%d' % n)]
            self.assertEqual(await self.titles.open(A, await self.ref('t%d' % n)), ('opened', None))

    async def test_newest_first_at_most_eight_and_a_title_once(self):
        await self.open_titles(10)
        self.assertEqual([r['title'] for r in self.frame()['recent']], ['Title %d' % n for n in range(9, 1, -1)])
        again = self.frame()['recent'][3]
        self.assertEqual(await self.titles.open(A, again['ref']), ('opened', None))
        recent = self.frame()['recent']
        self.assertEqual(recent[0]['title'], again['title'])
        self.assertEqual(recent[0]['ref'], again['ref'])            # the same tile, moved to the front
        self.assertEqual(len(recent), 8)
        self.assertEqual(len({r['title'] for r in recent}), 8)

    async def test_kept_titles_do_not_fall_off_and_at_most_four_are_kept(self):
        await self.open_titles(5)
        refs = [r['ref'] for r in self.frame()['recent']]
        for ref in refs[1:]:
            self.assertTrue(self.titles.keep(ref, True))
        self.assertFalse(self.titles.keep(refs[0], True))           # a fifth
        self.assertFalse(self.titles.keep(refs[1], True))           # already kept
        self.assertFalse(self.titles.keep('never-issued-ref-1', True))
        kept = {r['title'] for r in self.frame()['recent'] if r['keep']}
        self.assertEqual(kept, {'Title %d' % n for n in range(4)})
        self.catalogue.answers = {}
        for n in range(10, 20):
            self.catalogue.answers['t%d' % n] = [a_title('Title %d' % n, 2000 + n, offers=[offer('app_hulu', 'hulu', UUID)])]
            self.assertEqual(await self.titles.open(A, await self.ref('t%d' % n)), ('opened', None))
        recent = self.frame()['recent']
        self.assertEqual(len(recent), 8)
        self.assertEqual({r['title'] for r in recent if r['keep']}, kept)
        self.assertTrue(self.titles.keep(refs[1], False))

    async def test_remove_one(self):
        await self.open_titles(3)
        recent = self.frame()['recent']
        self.assertTrue(self.titles.remove(recent[1]['ref']))
        self.assertFalse(self.titles.remove(recent[1]['ref']))
        self.assertEqual([r['title'] for r in self.frame()['recent']], ['Title 2', 'Title 0'])
        self.assertIsNotNone(self.frame()['opened'])
        self.assertTrue(self.titles.remove(recent[0]['ref']))       # the one that is opened: no longer claimed
        self.assertIsNone(self.frame()['opened'])

    async def test_kept_across_a_restart_in_an_owner_only_file_and_opened_is_not(self):
        await self.open_titles(2)
        self.titles.keep(self.frame()['recent'][1]['ref'], True)
        before = self.frame()['recent']
        self.assertEqual(stat.S_IMODE(os.stat(self.state).st_mode), 0o600)
        self.titles.close()
        self.titles = self.make()
        frame = self.frame()
        self.assertEqual(frame['recent'], before)
        self.assertIsNone(frame['opened'])
        # A recent opens again after the restart, by its ref.
        self.assertEqual(await self.titles.open(A, frame['recent'][1]['ref']), ('opened', None))

    async def test_a_state_file_that_is_not_ours_is_refused(self):
        await self.open_titles(1)
        good = json.loads(Path(self.state).read_text())
        for change in (lambda d: d.update(tv='other_tv'), lambda d: d.update(version=2), lambda d: d['recent'][0].update(extra=1),
                       lambda d: d['recent'][0].update(service='app_other'), lambda d: d['recent'].extend(d['recent'] * 8),
                       lambda d: d['recent'].append(dict(d['recent'][0])), lambda d: d['recent'][0].update(at='yesterday')):
            data = copy.deepcopy(good)
            change(data)
            Path(self.state).write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                tv_titles.Store(self.state, self.tv.id)
        Path(self.state).write_text(json.dumps(good))
        os.chmod(self.state, 0o644)
        with self.assertRaises(ValueError):
            tv_titles.Store(self.state, self.tv.id)
        os.chmod(self.state, 0o600)
        self.assertEqual(len(tv_titles.Store(self.state, self.tv.id).recent), 1)

    async def test_another_rooms_tv_has_its_own_file_and_sees_nothing_of_this_one(self):
        await self.open_titles(2)
        other_state = str(Path(self.tmp.name) / 'other-room' )
        os.mkdir(other_state)
        other = tv_titles.Titles(self.tv, self.config, TABLE, self.catalogue, tv_titles.Store(other_state + '/tv-titles.json', self.tv.id), link=object())
        self.addCleanup(other.close)
        self.assertEqual(other.frame(A)['recent'], [])
        self.assertIsNone(other.frame(A)['opened'])
        self.assertEqual(await other.open(A, self.frame()['recent'][0]['ref']), ('refused', 'ref'))


class OpenedFromHere(Engine):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.assertEqual(await self.titles.open(A, await self.ref()), ('opened', None))
        self.changes = 0

    async def test_cleared_when_a_tablet_presses_home_source_power_or_an_app(self):
        for key in ('home', 'source', 'power_off', 'power_toggle', 'app_netflix'):
            self.titles.opened = dict(ref='r' * 16, title='T', service='app_hulu', label=None, at='2026-12-10T20:41:00Z', device=A)
            self.titles.key_seen(key, 'sent')
            self.assertIsNone(self.frame()['opened'], key)
        self.assertEqual(self.changes, 5)

    async def test_not_cleared_by_other_keys_or_by_a_key_that_was_not_sent(self):
        for key, outcome in (('volume_up', 'sent'), ('ok', 'sent'), ('up', 'sent'), ('home', 'refused'), ('home', 'expired'), ('home', 'unavailable'),
                             ('power_off', 'confirmed')):
            self.titles.key_seen(key, outcome)
        self.assertIsNotNone(self.frame()['opened'])
        self.assertEqual(self.changes, 0)
        self.titles.key_seen('home', 'unknown')                     # it may have reached the TV
        self.assertIsNone(self.frame()['opened'])

    async def test_the_key_lane_tells_it(self):
        lane = asyncio.ensure_future(self.tv.run())
        try:
            self.tv.submit(A, None, 'a1', 'volume_up')
            await asyncio.sleep(0.2)
            self.assertIsNotNone(self.frame()['opened'])
            self.tv.submit(A, None, 'a2', 'home')
            await asyncio.sleep(0.2)
            self.assertIsNone(self.frame()['opened'])
            self.assertEqual(self.ha.sent, ['volume_up', 'home'])
        finally:
            lane.cancel()
            await asyncio.gather(lane, return_exceptions=True)

    async def test_cleared_when_the_tv_is_reported_off_and_not_when_it_is_not_reported(self):
        self.ha.state = OSError('home assistant is restarting')
        await self.tv.refresh()
        self.assertIsNotNone(self.frame()['opened'])
        self.ha.state = {'available': True, 'power': False, 'muted': None}
        await self.tv.refresh()
        self.assertIsNone(self.frame()['opened'])
        self.assertEqual(self.changes, 1)
        self.assertEqual([r['title'] for r in self.frame()['recent']], ['The Kite'])       # the recent stays

    async def test_cleared_four_hours_after_it_was_opened(self):
        self.assertEqual(tv_titles.OPENED_SECONDS, 4 * 3600)
        with mock.patch.object(tv_titles, 'OPENED_SECONDS', 0.05):
            self.assertEqual(await self.titles.open(A, await self.ref('lanterns adrift')), ('opened', None))
        self.assertEqual(self.frame()['opened']['title'], 'Lanterns Adrift')
        await asyncio.sleep(0.1)
        self.assertIsNone(self.frame()['opened'])

    async def test_another_title_replaces_it(self):
        self.assertEqual(await self.titles.open(B, await self.ref('lanterns adrift')), ('opened', None))
        self.assertEqual((self.frame()['opened']['title'], self.frame()['opened']['by']), ('Lanterns Adrift', 'other'))


class Thumbnails(Engine):
    async def test_a_picture_for_a_handle_this_gateway_issued(self):
        thumb = (await self.found())[0]['thumb']
        picture = await self.titles.thumb(thumb)
        self.assertEqual(picture, catalogue.clean_jpeg(POSTER))
        self.assertEqual(self.catalogue.pictures, ['fake:poster-1'])
        self.assertEqual(await self.titles.thumb('never-issued-thumb'), b'')
        self.assertEqual(len(self.catalogue.pictures), 1)

    async def test_no_picture_is_an_empty_answer(self):
        thumb = (await self.found())[0]['thumb']
        for answer in (None, b'', b'GIF89a' + b'\x00' * 40, b'\xff\xd8\xff' + b'\x00' * tv_titles.THUMB_BYTES, 'text'):
            self.catalogue.poster_bytes = answer
            self.assertEqual(await self.titles.thumb(thumb), b'')

    async def test_a_recents_picture_is_still_known_after_ten_minutes_and_a_restart(self):
        await self.titles.open(A, await self.ref())
        thumb = self.frame()['recent'][0]['thumb']
        self.titles.close()
        self.titles = self.make()
        self.assertEqual(self.frame()['recent'][0]['thumb'], thumb)
        self.assertEqual(await self.titles.thumb(thumb), catalogue.clean_jpeg(POSTER))


class TheAttendedTest(Engine):
    """tv_titles.py try: what the person running the attended test is shown, and what is sent."""

    async def attempt(self, *args, **more):
        said = []
        code = await tv_titles.try_once(self.titles, *args, say=said.append, **more)
        return code, said

    async def test_a_search_alone_lists_titles_and_services_and_sends_nothing(self):
        code, said = await self.attempt('the kite')
        self.assertEqual(code, 0)
        self.assertEqual(said, ['search: found', '  1. The Kite (2022, series): app_hulu', '  2. Nowhere (1999, movie): not on these services'])
        code, said = await self.attempt('tide')
        self.assertEqual(said[1], '  1. Tide: Soundings (2024, series): app_hbo (app only)')
        code, said = await self.attempt('dead')
        self.assertEqual(said[1], '  1. Night of the Paper Moon (1968, movie): app_plex [Attic server]')
        self.assertEqual(self.link.sent, [])

    async def test_a_dry_run_says_what_would_be_asked_of_the_tv_and_sends_nothing(self):
        code, said = await self.attempt('lanterns adrift', 1, 'app_netflix')
        self.assertEqual(code, 0)
        self.assertEqual(said[-2], 'would open: row netflix -> org.tizen.netflix-app; the app is stopped first (dial-delete, then 0.0 s); then the TV: plays')
        self.assertTrue(said[-1].startswith('dry run: nothing was sent'))
        code, said = await self.attempt('the kite', 1, 'app_hulu')
        self.assertEqual(said[-2], 'would open: row hulu -> LBUAQX1exg.Hulu; the app is not stopped first; then the TV: asks-profile')
        code, said = await self.attempt('tide', 1, 'app_hbo')
        self.assertIn('the app only (app_hbo)', said[-2])
        self.assertEqual(self.link.sent, [])
        # Nothing the person is shown is an id.
        for line in said:
            self.assertNotIn(UUID, line)

    async def test_sent_only_with_send_and_the_result_is_said(self):
        code, said = await self.attempt('the kite', 1, 'app_hulu', send=True)
        self.assertEqual((code, said[-1]), (0, 'result: opened'))
        self.assertEqual(self.link.sent, [('close', '3201601007625'), ('close', 'RupLink001.deeplinkhelper'), ('open', 'RupLink001.deeplinkhelper')])

    async def test_a_pick_that_is_not_there(self):
        self.assertEqual((await self.attempt('the kite', 7, 'app_hulu'))[0], 2)
        self.assertEqual((await self.attempt('the kite', 1, 'app_netflix'))[0], 2)
        self.assertEqual((await self.attempt('the kite', 2, 'app_hulu'))[0], 2)
        self.assertEqual(self.link.sent, [])

    def test_the_command_line(self):
        import subprocess
        base = [sys.executable, str(HERE / 'tv_titles.py'), 'try', '--tv-config', 'x', '--titles', 'x', '--state', 'x', '--search', 'x']
        for words, why in ((['--pick', '1'], '--pick and --service go together'), (['--send'], '--send needs --pick and --service')):
            done = subprocess.run(base + words, capture_output=True, text=True)
            self.assertEqual(done.returncode, 2)
            self.assertIn(why, done.stderr)
        # Files that are not there: refused in words, nothing printed of any path's content.
        done = subprocess.run(base, capture_output=True, text=True)
        self.assertNotEqual(done.returncode, 0)


class TheChannel(unittest.IsolatedAsyncioTestCase):
    def job(self, channel, nonce='cd' * 8):
        return channel.collect(nonce)

    def report(self, job, outcome='launched', detail='', key=KEY):
        return {'job': job['job'], 'outcome': outcome, 'detail': detail, 'mac': tv_titles.report_mac(key, job['job'], outcome, detail)}

    async def test_one_job_once_signed_for_the_helpers_nonce(self):
        channel = tv_titles.Channel(KEY, TABLE.tag_for(FAMILY))
        self.assertIsNone(self.job(channel))                        # nothing armed
        channel.arm('hulu', UUID)
        for bad in ('', 'short', 'XYZ' * 8, 'cd' * 40, None, 7):
            self.assertIsNone(channel.collect(bad))
        job = self.job(channel)
        self.assertEqual(sorted(job), ['id', 'job', 'mac', 'n', 'row', 'tag'])
        self.assertEqual((job['row'], job['id'], job['n'], job['tag']), ('hulu', UUID, 'cd' * 8, TABLE.tag_for(FAMILY)))
        self.assertRegex(job['job'], '^[0-9a-f]{32}$')
        self.assertEqual(job['mac'], tv_titles.job_mac(KEY, job['job'], 'hulu', UUID, 'cd' * 8, TABLE.tag_for(FAMILY)))
        self.assertIsNone(self.job(channel))                        # served once
        self.assertIsNone(self.job(channel, 'ef' * 8))
        self.assertTrue(await channel.collected())

    async def test_not_after_its_window(self):
        channel = tv_titles.Channel(KEY, TABLE.tag_for(FAMILY))
        channel.arm('hulu', UUID, 0.02)
        await asyncio.sleep(0.05)
        self.assertIsNone(self.job(channel))
        self.assertFalse(await channel.collected())
        channel.arm('hulu', UUID, 0.02)
        channel.window(1)
        await asyncio.sleep(0.05)
        self.assertIsNotNone(self.job(channel))

    async def test_only_the_first_signed_report_of_the_job_served(self):
        channel = tv_titles.Channel(KEY, TABLE.tag_for(FAMILY))
        channel.arm('hulu', UUID)
        self.assertFalse(channel.report({'job': 'a' * 32, 'outcome': 'launched', 'detail': '', 'mac': 'b' * 64}))       # before it was served
        job = self.job(channel)
        for forged in (self.report(job, key=b'\x00' * 32), dict(self.report(job), outcome='error'), dict(self.report(job), job='0' * 32),
                       dict(self.report(job), extra=1), self.report(job, 'played'), self.report(job, detail='Not A Code'), 'launched', None,
                       {'job': job['job'], 'outcome': 'launched', 'detail': '', 'mac': 7}):
            self.assertFalse(channel.report(forged), forged)
        self.assertIsNone(await channel.reported(0.01))
        self.assertTrue(channel.report(self.report(job, 'error', 'threw')))
        self.assertFalse(channel.report(self.report(job, 'launched')))          # a second report changes nothing
        self.assertEqual(await channel.reported(0.01), 'error')
        channel.disarm()
        self.assertFalse(channel.report(self.report(job)))

    async def test_the_signature_covers_every_field(self):
        base = ('j' * 32, 'hulu', UUID, 'cd' * 8, TABLE.tag_for(FAMILY))
        mac = tv_titles.job_mac(KEY, *base)
        for index in range(5):
            changed = list(base)
            changed[index] = changed[index][:-1] + ('0' if changed[index][-1] != '0' else '1')
            self.assertNotEqual(tv_titles.job_mac(KEY, *changed), mac)
        self.assertNotEqual(tv_titles.job_mac(b'\x01' * 32, *base), mac)
        self.assertNotEqual(tv_titles.report_mac(KEY, 'j' * 32, 'launched', ''), tv_titles.report_mac(KEY, 'j' * 32, 'error', ''))


class ThePrivateFile(unittest.TestCase):
    GOOD = {'host': '192.0.2.20', 'family': FAMILY, 'helper': {'key': 'ab' * 32, 'port': 9451},
            'services': ['app_netflix', 'app_hulu'], 'catalogue': {'source': 'sample', 'country': 'US'}}

    def test_a_good_file(self):
        config = tv_titles.parse_config(copy.deepcopy(self.GOOD))
        self.assertEqual((config['host'], config['family'], config['port'], config['services']), ('192.0.2.20', FAMILY, 9451, ('app_netflix', 'app_hulu')))
        self.assertEqual(config['key'], bytes.fromhex('ab' * 32))

    def test_files_that_are_refused_without_naming_a_value(self):
        def changed(**change):
            data = copy.deepcopy(self.GOOD)
            data.update(change)
            return data
        bad = [changed(host='tv.example'), changed(host='192.0.2.999'), changed(family='Samsung 2024'), changed(helper={'key': 'ab' * 32}),
               changed(helper={'key': 'ab' * 31, 'port': 9451}), changed(helper={'key': 'AB' * 32, 'port': 9451}),
               changed(helper={'key': 'ab' * 32, 'port': 9442}), changed(helper={'key': 'ab' * 32, 'port': 9460}), changed(helper={'key': 'ab' * 32, 'port': '9451'}),
               changed(services=[]), changed(services=['app_netflix', 'app_netflix']), changed(services=['netflix']), changed(services='app_netflix'),
               changed(catalogue='sample'), changed(extra=1), {k: v for k, v in self.GOOD.items() if k != 'family'}, [], None]
        for config in bad:
            with self.assertRaises(ValueError) as caught:
                tv_titles.parse_config(config)
            for secret in ('ab' * 31, '192.0.2', 'tv.example'):
                self.assertNotIn(secret, str(caught.exception))


if __name__ == '__main__':
    unittest.main()
