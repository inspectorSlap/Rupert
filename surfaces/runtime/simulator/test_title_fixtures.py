"""The simulator's titles (TitleFixtures.js, title-art/) are in the contract's shape, are bundled,
and are invented.

The simulator keeps its own titles rather than the generated fake_responses.js (which has one
example of each frame). These tests build the frames a gateway would send from that file and
check each with the generated validators (protocol/schemas/generated/protocol_validators.py,
tv-titles-v1), so the page is never drawn from a shape no gateway could send.

    python3 -m unittest discover -s runtime/simulator -p 'test_*.py'
"""
import base64, datetime, json, re, sys, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / 'protocol' / 'schemas' / 'generated'))
import protocol_validators as pv  # noqa: E402

FIXTURES = HERE / 'TitleFixtures.js'
ART = HERE / 'title-art'
CONTRACT = 'tv-titles-v1'
TV = 'room_tv'
THUMB_MOST = 24576      # constants.json tv_title_thumb_bytes_most


def constant(name):
    """One value of protocol/schemas/constants.json."""
    return json.loads((ROOT / 'protocol' / 'schemas' / 'constants.json').read_text(encoding='utf-8'))['x-constants'][name]


def fixtures():
    """The `var name = <JSON>;` values of TitleFixtures.js."""
    text = FIXTURES.read_text(encoding='utf-8')
    return {name: json.loads(body) for name, body in re.findall(r'^var (\w+) = (.*?);$', text, re.M | re.S)}


def recent(rows, now):
    out = []
    for r in rows:
        row = {k: v for k, v in r.items() if k != 'ago'}
        row['at'] = (now - datetime.timedelta(minutes=r['ago'])).strftime('%Y-%m-%dT%H:%M:%SZ')
        out.append(row)
    return out


class TitleFixtures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = fixtures()
        cls.services = json.loads(re.search(r'"tv_app_keys": (\[.*?\])', (ROOT / 'protocol' / 'schemas' / 'constants.json').read_text(encoding='utf-8'), re.S).group(1))

    def test_the_file_has_its_four_values(self):
        self.assertEqual(set(self.data), {'art', 'results', 'many', 'opened'})

    def test_the_results_are_a_frame_a_gateway_could_send(self):
        frame = {'v': 1, 'type': 'tv_title_results', 'search_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2', 'state': 'found', 'titles': self.data['results']}
        pv.check(CONTRACT, 'tv_title_results', frame)
        self.assertEqual(len(self.data['results']), 6)          # more than fit above the keyboard's bar: the sixth peeks in
        offers = [o for t in self.data['results'] for o in t['offers']]
        self.assertEqual(len({o['ref'] for o in offers}), len(offers))
        # The states the page has to draw are all here.
        self.assertTrue(any(not t['offers'] for t in self.data['results']), 'a title on none of the services')
        self.assertTrue(any(t['thumb'] is None and t['offers'] for t in self.data['results']), 'a title with no thumbnail')
        self.assertTrue(any(not o['link'] for o in offers), 'an offer that opens only the app')
        self.assertTrue(any('label' in o for o in offers), 'a title in a library server')

    def test_the_long_answer_is_the_most_a_gateway_could_send(self):
        many = self.data['many']
        frame = {'v': 1, 'type': 'tv_title_results', 'search_id': '7d444840-9dc0-11d1-b245-5ffdce74fad2', 'state': 'found', 'titles': many}
        pv.check(CONTRACT, 'tv_title_results', frame)
        self.assertEqual(len(many), constant('tv_title_results_most'))
        with self.assertRaises(Exception):
            pv.check(CONTRACT, 'tv_title_results', dict(frame, titles=many + many[:1]))
        offers = [o for t in many for o in t['offers']]
        refs = [o['ref'] for o in offers]
        self.assertEqual(len(set(refs)), len(refs))
        self.assertFalse(set(refs) & {o['ref'] for t in self.data['results'] for o in t['offers']})
        self.assertEqual(len({t['title'] for t in many}), len(many))
        # As the gateway orders them: the titles on the household's services first.
        on = [bool(t['offers']) for t in many]
        self.assertEqual(on, sorted(on, reverse=True))
        self.assertTrue(any(not t['offers'] for t in many))
        # Each offer list in the household's order.
        for t in many:
            order = [self.services.index(o['service']) for o in t['offers']]
            self.assertEqual(order, sorted(order), t['title'])
        # The states MORE / LESS has to draw: a description near the contract's most, short ones, none.
        most = constant('tv_title_description_units_most')
        longest = max(len(t['description']) for t in many)
        self.assertLessEqual(longest, most)
        self.assertGreater(longest, most * 0.8)
        self.assertEqual(len(many[0]['description']), longest, 'the first row is the long one')
        self.assertTrue(any(t['description'] == '' for t in many))
        self.assertTrue(any(t['thumb'] is None and t['offers'] for t in many), 'a title with no thumbnail')
        # The fake answers it to the saga's words and the six titles to any others.
        text = FIXTURES.read_text(encoding='utf-8')
        self.assertIn('return /star/i.test(String(text)) ? many : results', text)

    def test_the_fake_holds_the_contracts_bound_on_pictures_outstanding(self):
        fake = (HERE / 'FakeTransport.qml').read_text(encoding='utf-8')
        found = re.search(r'readonly property int titleThumbsOutstandingMost: (\d+)', fake)
        self.assertEqual(int(found.group(1)), constant('tv_title_thumbs_outstanding_most'))

    def test_the_recents_are_a_frame_a_gateway_could_send(self):
        now = datetime.datetime(2026, 12, 7, 3, 42)
        rows = recent(self.data['opened'], now)
        first = rows[0]
        opened = {'ref': first['ref'], 'title': first['title'], 'service': first['service'], 'at': first['at'], 'by': 'here'}
        for value in (opened, None):
            pv.check(CONTRACT, 'tv_titles', {'v': 1, 'type': 'tv_titles', 'tv': TV, 'services': self.services, 'opened': value, 'recent': rows})
        self.assertEqual(len(rows), 8)                          # the most the contract carries
        self.assertEqual([r['at'] for r in rows], sorted((r['at'] for r in rows), reverse=True), 'newest first')
        self.assertTrue(any(r['keep'] for r in rows)); self.assertTrue(any(r['thumb'] is None for r in rows))
        # A recent that is also an offer of the search is the same title on the same service.
        offers = {o['ref']: (t['title'], o['service']) for t in self.data['results'] for o in t['offers']}
        for r in rows:
            if r['ref'] in offers:
                self.assertEqual(offers[r['ref']], (r['title'], r['service']))

    def test_every_picture_is_a_thumbnail_a_gateway_could_send(self):
        handles = {t['thumb'] for t in self.data['results'] + self.data['many']} | {r['thumb'] for r in self.data['opened']}
        handles.discard(None)
        self.assertEqual(handles, set(self.data['art']), 'every handle has its picture, and no picture is unused')
        cmake = (ROOT / 'runtime' / 'CMakeLists.txt').read_text(encoding='utf-8')
        self.assertIn('simulator/TitleFixtures.js', cmake)
        for handle, url in self.data['art'].items():
            self.assertTrue(url.startswith('qrc:/simulator/title-art/'), url)
            name = url.rsplit('/', 1)[1]
            data = (ART / name).read_bytes()
            self.assertLessEqual(len(data), THUMB_MOST, name)
            pv.check(CONTRACT, 'tv_title_thumb', {'v': 1, 'type': 'tv_title_thumb', 'tv': TV, 'thumb': handle, 'data': base64.b64encode(data).decode()})
            self.assertIn('simulator/title-art/' + name, cmake, 'bundled in the simulator')
        self.assertEqual({p.name for p in ART.glob('*.jpg')}, {u.rsplit('/', 1)[1] for u in self.data['art'].values()})

    def test_the_fake_asks_the_fixtures_and_keeps_no_title_of_its_own(self):
        fake = (HERE / 'FakeTransport.qml').read_text(encoding='utf-8')
        self.assertIn('import "TitleFixtures.js" as Titles', fake)
        for title in {t['title'] for t in self.data['results'] + self.data['many']} | {r['title'] for r in self.data['opened']}:
            self.assertNotIn(title, fake)


if __name__ == '__main__':
    unittest.main()
