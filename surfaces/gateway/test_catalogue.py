"""The catalogue clients (gateway/catalogue.py) on fixtures: invented titles, invented Plex answers in Plex's shapes, Watchmode's documented
shapes. Nothing here reaches a network: every request goes to an in-process opener, and sockets
refuse to connect.

Run: python3 -m unittest test_catalogue (from this directory)
"""
import io, json, os, socket, stat, sys, tempfile, types, unittest, urllib.error, urllib.parse
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import catalogue  # noqa: E402
import tv_launch  # noqa: E402

FIXTURES = HERE / 'test-fixtures' / 'catalogue'
SERVICES = ('app_netflix', 'app_hulu', 'app_hbo', 'app_disney', 'app_prime', 'app_plex', 'app_youtube')
TABLE = tv_launch.load()
POSTER = (FIXTURES / 'poster.jpg').read_bytes()
ATTIC = '0123456789abcdef0123456789abcdef01234567'
SHED = 'fedcba9876543210fedcba9876543210fedcba98'
HASH = '0123456789abcdef0123456789abcdef'
ATTIC_URI = 'https://203-0-113-40.%s.plex.direct:32400' % HASH
ATTIC_RELAY = 'https://198-51-100-7.%s.plex.direct:8443' % HASH
SHED_LOCAL = 'https://192-0-2-30.%s.plex.direct:32400' % HASH
SHED_REMOTE = 'https://203-0-113-41.%s.plex.direct:32400' % HASH
ANNEX = '89abcdef0123456789abcdef0123456789abcdef'
ANNEX_URI = 'https://203-0-113-42.%s.plex.direct:32400' % HASH
RESOURCES = 'https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1'


def fixture(name):
    return (FIXTURES / name).read_bytes()


UUID_FILM = 'e0b4e568-0a72-42f5-b68b-74ea81857f13'

class Reply(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


class Opener:
    """Answers by address; records every request (method, address, headers, body)."""

    def __init__(self, answers=None):
        self.answers = dict(answers or {})          # address or address prefix -> bytes, an exception, or a function
        self.asked = []

    def open(self, request, timeout=None):
        url = request.full_url
        self.asked.append({'method': request.get_method(), 'url': url, 'headers': dict(request.header_items()), 'body': request.data, 'timeout': timeout})
        for prefix, answer in self.answers.items():
            if url.startswith(prefix):
                if callable(answer):
                    answer = answer(request)
                if isinstance(answer, BaseException):
                    raise answer
                return Reply(answer)
        raise urllib.error.URLError('no answer in this test')


def http_error(url, code):
    return urllib.error.HTTPError(url, code, 'error', {}, io.BytesIO(b''))


class Offline(unittest.TestCase):
    def setUp(self):
        def refuse(*args, **kwargs):
            raise AssertionError('a test reached for the network')
        for target, name in ((socket, 'getaddrinfo'), (socket, 'create_connection'), (socket.socket, 'connect')):
            patch = mock.patch.object(target, name, refuse)
            patch.start()
            self.addCleanup(patch.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name) / 'cache'


def offers(found):
    return {(o['service'], o['row'], o['id']) for o in found['offers']}


class IdRules(unittest.TestCase):
    def one(self, service, url=None, entry=None):
        return catalogue.offer_id(TABLE, service, url, entry)

    def test_netflix(self):
        self.assertEqual(self.one('app_netflix', 'https://www.netflix.com/title/90072593'), ('netflix', '90072593'))
        self.assertEqual(self.one('app_netflix', 'https://www.netflix.com/watch/90072593?trackId=1'), ('netflix', '90072593'))
        self.assertEqual(self.one('app_netflix', 'https://www.netflix.com/us-en/title/90072593'), ('netflix', '90072593'))
        for bad in ('http://www.netflix.com/title/90072593', 'https://www.netflix.com.example/title/90072593', 'https://www.netflix.com/title/abc',
                    'https://www.netflix.com/browse', 'https://www.netflix.com/title/90072593/extra', None, 7):
            self.assertEqual(self.one('app_netflix', bad), (None, None), bad)

    def test_hulu(self):
        uuid = '10cb556d-c5b0-433b-87d8-117b968623e8'
        entry = json.dumps({'id': 'LBUAQX1exg.Hulu', 'action_data': json.dumps({'showId': uuid, 'autoplay': False})})
        self.assertEqual(self.one('app_hulu', None, entry), ('hulu', uuid))
        film = json.dumps({'id': 'LBUAQX1exg.Hulu', 'action_data': json.dumps({'contentId': uuid, 'autoplay': False})})
        self.assertEqual(self.one('app_hulu', None, film), ('hulu', uuid))
        self.assertEqual(self.one('app_hulu', 'https://www.hulu.com/watch/' + uuid), ('hulu', uuid))
        # An entry for another app, a slug, an EAB id: nothing.
        other = json.dumps({'id': 'SomeOther.App', 'action_data': json.dumps({'contentId': uuid})})
        self.assertEqual(self.one('app_hulu', None, other), (None, None))
        self.assertEqual(self.one('app_hulu', 'https://www.hulu.com/series/the-kite-' + uuid), (None, None))
        self.assertEqual(self.one('app_hulu', 'https://www.hulu.com/watch/EAB::' + uuid), (None, None))

    def test_hbo_max(self):
        uuid = 'e0b4e568-0a72-42f5-b68b-74ea81857f13'
        self.assertEqual(self.one('app_hbo', 'https://play.hbomax.com/show/%s?utm_source=universal_search' % uuid), ('hbo', uuid))
        self.assertEqual(self.one('app_hbo', 'https://play.hbomax.com/movie/' + uuid), ('hbo', uuid))
        # HBO Max's own US page, with its name or without; a country's page is not the US id.
        for path in ('shows/deadliest-catch/', 'show/', 'movies/tide-part-two/', 'movie/'):
            self.assertEqual(self.one('app_hbo', 'https://www.hbomax.com/%s%s' % (path, uuid)), ('hbo', uuid), path)
        for path in ('au/en/show/', 'collections/', 'shows/a/b/', 'shows/x/s1/%s/e1-x/' % uuid):
            self.assertEqual(self.one('app_hbo', 'https://www.hbomax.com/%s%s' % (path, uuid)), (None, None), path)
        self.assertEqual(self.one('app_hbo', 'https://play.hbomax.com/video/watch/' + uuid), ('hbo-video', uuid))   # on trial from 2026-12-12
        self.assertEqual(self.one('app_hbo', 'https://play.hbomax.com/video/watch/%s/%s' % (uuid, uuid)), (None, None))

    def test_disney(self):
        uuid = '455e1cdd-551e-44f2-89c4-55cf18a63de6'
        self.assertEqual(self.one('app_disney', 'https://www.disneyplus.com/browse/entity-' + uuid), ('disney', 'entity-' + uuid))
        self.assertEqual(self.one('app_disney', 'https://www.disneyplus.com/play/' + uuid), (None, None))       # a play id is another id

    def test_prime(self):
        gti = 'amzn1.dv.gti.550b96da-a8a4-4dbc-a9b0-f219aa106eb2'
        entry = json.dumps({'id': 'org.tizen.primevideo', 'action_data': gti})
        self.assertEqual(self.one('app_prime', None, entry), ('prime', gti))
        self.assertEqual(self.one('app_prime', 'https://watch.amazon.com/detail?gti=' + gti), ('prime', gti))
        self.assertEqual(self.one('app_prime', 'https://www.amazon.com/dp/B0CN4GGGQ2'), (None, None))            # another kind of id

    def test_youtube(self):
        self.assertEqual(self.one('app_youtube', None, json.dumps({'id': '9Ur5IzDKqV.TizenYouTube', 'action_data': '#v=wJogk59uCAw'})), ('youtube', 'wJogk59uCAw'))
        self.assertEqual(self.one('app_youtube', 'https://www.youtube.com/watch?v=wJogk59uCAw'), ('youtube', 'wJogk59uCAw'))
        self.assertEqual(self.one('app_youtube', 'https://tv.youtube.com/browse/UCVG3FIYhwgDZLNgSnohbAAg'), (None, None))

    def test_plex(self):
        address = 'https://watch.plex.tv/movie/afterglow-1999?catalog=1&utm_content=7c22195a9b2793003e35d76b&utm_medium=deeplink&utm_source=justWatch-v2-catalog&autoplay=1'
        entry = json.dumps({'id': 'kIciSQlYEM.plex', 'action_data': json.dumps({'assetId': address})})
        self.assertEqual(self.one('app_plex', None, entry), ('plex', address))
        self.assertEqual(self.one('app_plex', address), ('plex', address))
        self.assertEqual(self.one('app_plex', address.replace('&autoplay=1', '')), (None, None))
        self.assertEqual(self.one('app_plex', 'https://app.plex.tv/desktop/#!/provider/x'), (None, None))

    def test_a_service_without_a_rule_or_a_row(self):
        self.assertEqual(self.one('app_other', 'https://example.com/1234'), (None, None))


class Posters(Offline):
    def test_metadata_is_dropped_and_the_picture_kept(self):
        self.assertIn(b'Exif', POSTER)
        self.assertIn(b'Photoshop', POSTER)
        clean = catalogue.clean_jpeg(POSTER)
        self.assertTrue(clean.startswith(b'\xff\xd8') and clean.endswith(b'\xff\xd9'))
        for word in (b'Exif', b'Photoshop', b'JFIF'):
            self.assertNotIn(word, clean)
        self.assertLess(len(clean), len(POSTER))
        self.assertEqual(catalogue.clean_jpeg(clean), clean)            # already clean: unchanged
        # A comment and bytes after the end are dropped too.
        commented = POSTER[:2] + b'\xff\xfe\x00\x0bsecret123' + POSTER[2:] + b'trailing bytes'
        self.assertEqual(catalogue.clean_jpeg(commented), clean)
        # The scan data itself is byte for byte the source's.
        self.assertEqual(clean[clean.index(b'\xff\xda'):], POSTER[POSTER.index(b'\xff\xda'):])

    def test_bounds(self):
        clean = catalogue.clean_jpeg(POSTER)
        self.assertIsNone(catalogue.clean_jpeg(POSTER, most=len(clean) - 1))
        self.assertIsNotNone(catalogue.clean_jpeg(POSTER, most=len(clean)))
        self.assertIsNone(catalogue.clean_jpeg(POSTER, side=100))        # 96 x 144: too tall for 100
        self.assertIsNotNone(catalogue.clean_jpeg(POSTER, side=144))
        self.assertEqual(catalogue.THUMB_BYTES, __import__('protocol_validators').CONSTANTS['tv_title_thumb_bytes_most'])

    def test_broken_structures(self):
        sof = POSTER.index(b'\xff\xc0')
        sos = POSTER.index(b'\xff\xda')
        for broken in (POSTER[:sos], POSTER[:-2], POSTER[:sof] + POSTER[sof + 19:], POSTER[:sof + 2] + b'\xff\xff' + POSTER[sof + 4:],
                       POSTER[:2] + b'\xff\xc9\x00\x02' + POSTER[2:], b'\xff\xd8\xff\xd9', None, 'text'):
            self.assertIsNone(catalogue.clean_jpeg(broken))
        twice = POSTER[:sos] + POSTER[sof:sof + 19] + POSTER[sos:]
        self.assertIsNone(catalogue.clean_jpeg(twice))


class Cache(Offline):
    def test_owner_only_and_keys_are_not_file_names(self):
        cache = catalogue.DiskCache(self.state)
        cache.put('title', 'sample:t1', b'{}')
        self.assertEqual(stat.S_IMODE(os.stat(self.state).st_mode), 0o700)
        names = os.listdir(self.state)
        self.assertEqual(len(names), 1)
        self.assertRegex(names[0], '^title-[0-9a-f]{32}$')
        self.assertEqual(stat.S_IMODE(os.stat(self.state / names[0]).st_mode), 0o600)
        self.assertEqual(cache.get('title', 'sample:t1'), b'{}')
        self.assertIsNone(cache.get('title', 'sample:t2'))
        self.assertIsNone(cache.get('poster', 'sample:t1'))
        with self.assertRaises(ValueError):
            cache.put('../x', 'k', b'')

    def test_nothing_older_than_seven_days_is_used(self):
        clock = [5_000_000.0]
        cache = catalogue.DiskCache(self.state, clock=lambda: clock[0])
        cache.put('title', 'a', b'1')
        clock[0] += 7 * 24 * 3600 - 1
        self.assertEqual(cache.get('title', 'a'), b'1')
        clock[0] += 2
        self.assertIsNone(cache.get('title', 'a'))
        self.assertEqual(os.listdir(self.state), [])

    def test_bounded_in_files_and_bytes_oldest_first(self):
        clock = [5_000_000.0]
        cache = catalogue.DiskCache(self.state, files=3, total=4000, clock=lambda: clock[0])
        for n in range(5):
            clock[0] += 1
            cache.put('title', 'k%d' % n, b'x' * 10)
        self.assertEqual([cache.get('title', 'k%d' % n) is not None for n in range(5)], [False, False, True, True, True])
        clock[0] += 1
        cache.put('poster', 'big', b'y' * 900)
        clock[0] += 1
        cache.put('poster', 'big2', b'y' * 900)
        clock[0] += 1
        cache.put('poster', 'huge', b'z' * 1001)            # more than a quarter of the whole: not kept
        self.assertIsNone(cache.get('poster', 'huge'))
        self.assertLessEqual(sum(os.path.getsize(self.state / n) for n in os.listdir(self.state)), 4000)
        self.assertLessEqual(len(os.listdir(self.state)), 3)

    def test_a_broken_entry_is_no_entry(self):
        cache = catalogue.DiskCache(self.state)
        cache.put('title', 'a', b'not json')
        self.assertIsNone(cache.get_json('title', 'a'))
        os.symlink('/etc/hosts', cache.path('title', 'link'))
        self.assertIsNone(cache.get('title', 'link'))


def plex_file(directory, mode=0o600, **change):
    path = Path(directory) / 'plex.json'
    # The file tools/ops/plex-link.py writes: {"version", "token", "client_id", "product"}.
    path.write_text(json.dumps(dict({'version': 1, 'token': 'fixture-account-token-000001', 'client_id': '0f0e0d0c-0b0a-4908-8706-050403020100',
                                     'product': 'Home TV search'}, **change)))
    os.chmod(path, mode)
    return str(path)


def plex_answers(**more):
    answers = {'https://plex.tv/api/v2/resources': fixture('plex-resources.json'),
               ATTIC_URI + '/hubs/search': fixture('plex-search-attic.json'),
               SHED_LOCAL + '/hubs/search': fixture('plex-search-shed.json'),
               ANNEX_URI + '/hubs/search': fixture('plex-search-annex.json'),
               ATTIC_URI + '/library/metadata/48213': fixture('plex-metadata-attic-48213.json'),
               ATTIC_URI + '/photo/:/transcode': POSTER}
    answers.update(more)
    return answers


class PlexLibraries(Offline):
    def source(self, answers=None, **more):
        self.opener = Opener(plex_answers() if answers is None else answers)
        return catalogue.PlexLibrary(TABLE, plex_file(self.tmp.name), opener=self.opener, **more)

    def test_the_accounts_servers_then_one_search_each(self):
        found = self.source().search('night of the paper moon')
        urls = [a['url'] for a in self.opener.asked]
        self.assertEqual(urls[0], RESOURCES)
        # All three shared servers are asked (at once: in any order), each once.
        self.assertEqual(sorted(urls[1:]), sorted(uri + '/hubs/search?query=night+of+the+paper+moon&limit=12' for uri in (ATTIC_URI, SHED_LOCAL, ANNEX_URI)))
        self.assertEqual([(t['title'], t['year'], t['kind']) for t in found],
                         [('Night of the Paper Moon', 1968, 'movie'), ('An Invented Film', 2019, 'movie'), ('The Kite', 2022, 'series'),
                          ('Night of the paper moon', 1968, 'movie')])

    def test_an_offer_is_the_library_row_with_machine_and_rating_key_labelled_with_the_server(self):
        found = self.source().search('x')
        first, last = found[0]['offers'], found[-1]['offers']
        self.assertEqual(first, [{'service': 'app_plex', 'row': 'plex-library', 'id': ATTIC + '/48213', 'label': 'Attic server',
                                  'object': 'plex:%s/48213' % ATTIC, 'tags': '4K · HDR · REMUX · 58 MBPS · 2 VERSIONS'}])
        # What tells copies apart: the best file of a film, a series' seasons and episodes, else nothing.
        self.assertEqual([t['offers'][0]['tags'] for t in found], ['4K · HDR · REMUX · 58 MBPS · 2 VERSIONS', None, '3 SEASONS · 28 EPISODES', None])
        self.assertEqual((last[0]['id'], last[0]['label']), (SHED + '/77', 'Shed'))
        row = TABLE.rows['plex-library']
        self.assertEqual(row.fill(first[0]['id']),
                         [('PAYLOAD', '{"values":"{\\"metadataSourceUri\\":\\"server://%s/com.plexapp.plugins.library/library/metadata/48213\\",\\"context\\":\\"deeplink\\"}"}' % ATTIC)])
        self.assertEqual(found[0]['poster'], 'plex:%s/library/metadata/48213/thumb/1765400000' % ATTIC)

    def test_tokens_travel_in_headers_only_and_each_server_gets_its_own(self):
        self.source().search('x')
        by_host = {a['url'].split('/')[2]: a for a in self.opener.asked}
        self.assertEqual(len(by_host), 4)
        self.assertEqual(by_host['plex.tv']['headers']['X-plex-token'], 'fixture-account-token-000001')
        self.assertEqual(by_host[ATTIC_URI.split('/')[2]]['headers']['X-plex-token'], 'fixture-attic-server-token-0001')
        self.assertEqual(by_host[SHED_LOCAL.split('/')[2]]['headers']['X-plex-token'], 'fixture-shed-server-token-00002')
        self.assertEqual(by_host[ANNEX_URI.split('/')[2]]['headers']['X-plex-token'], 'fixture-annex-server-token-0003')
        for asked in self.opener.asked:
            self.assertNotIn('token', asked['url'].lower())
            # The link's own identifier and product name, on every Plex request.
            self.assertEqual(asked['headers']['X-plex-client-identifier'], '0f0e0d0c-0b0a-4908-8706-050403020100')
            self.assertEqual(asked['headers']['X-plex-product'], 'Home TV search')
            self.assertIsNone(asked['body'])

    def test_the_server_list_is_asked_once_and_never_written_to_disk(self):
        cache = catalogue.DiskCache(self.state)
        source = self.source(cache=cache)
        source.search('x')
        source.search('y')
        self.assertEqual([a['url'] for a in self.opener.asked].count(RESOURCES), 1)
        for name in os.listdir(self.state):
            self.assertNotIn(b'fixture-', (self.state / name).read_bytes())
        self.assertEqual(os.listdir(self.state), [])

    def test_the_server_list_is_asked_again_after_a_day(self):
        clock = [0.0]
        source = self.source(clock=lambda: clock[0])
        source.search('x')
        clock[0] += 24 * 3600 + 1
        source.search('x')
        self.assertEqual(sum(1 for a in self.opener.asked if a['url'].startswith('https://plex.tv/')), 2)

    def test_only_servers_with_an_https_plex_direct_address_and_no_players(self):
        servers = self.source().servers()
        self.assertEqual([(s['machine'], s['name']) for s in servers], [(ATTIC, 'Attic server'), (SHED, 'Shed'), (ANNEX, 'Annex')])
        self.assertEqual(servers[0]['uris'], [ATTIC_URI, ATTIC_RELAY])              # direct before Plex's relay
        # A server on this home network (publicAddressMatches): its local addresses first.
        self.assertEqual((servers[1]['uris'][0], servers[1]['uris'][-1]), (SHED_LOCAL, SHED_REMOTE))
        self.assertLessEqual(len(servers[1]['uris']), 4)

    def test_a_shared_server_elsewhere_is_asked_at_its_direct_address_before_its_local_ones(self):
        # 2026-12-11, live: with local addresses first and two kept, the only address that
        # answered was dropped. A server elsewhere: direct, then local, then Plex's relay.
        resources = json.loads(fixture('plex-resources.json'))
        for device in resources:
            if device.get('name') == 'Shed':
                device['publicAddressMatches'] = False
        answers = plex_answers()
        answers['https://plex.tv/api/v2/resources'] = json.dumps(resources).encode()
        uris = self.source(answers).servers()[1]['uris']
        self.assertEqual(uris[0], SHED_REMOTE)
        self.assertIn(SHED_LOCAL, uris[1:])

    def test_a_server_that_does_not_answer_is_tried_at_its_next_address_and_remembered(self):
        answers = plex_answers()
        answers[ATTIC_URI + '/hubs/search'] = urllib.error.URLError('unreachable')
        answers[ATTIC_RELAY + '/hubs/search'] = fixture('plex-search-attic.json')
        source = self.source(answers)
        self.assertEqual(len(source.search('x')), 4)
        self.assertEqual(source.servers()[0]['uris'], [ATTIC_RELAY, ATTIC_URI])

    def test_one_server_down_leaves_the_other_and_all_down_is_unavailable(self):
        answers = plex_answers()
        del answers[ATTIC_URI + '/hubs/search']
        found = self.source(answers).search('x')
        self.assertEqual([t['offers'][0]['label'] for t in found], ['Shed'])
        del answers[SHED_LOCAL + '/hubs/search']
        self.assertEqual(self.source(answers).search('x'), [])            # the third answered: it has nothing
        del answers[ANNEX_URI + '/hubs/search']
        with self.assertRaises(catalogue.Unavailable):
            self.source(answers).search('x')

    def test_a_server_that_is_slow_is_left_out_when_the_time_is_up(self):
        import threading
        slow = threading.Event()
        answers = plex_answers()
        answers[ATTIC_URI + '/hubs/search'] = lambda request: (slow.wait(5), fixture('plex-search-attic.json'))[1]
        source = self.source(answers, deadline=0.2)
        started = __import__('time').monotonic()
        found = source.search('x')
        self.assertLess(__import__('time').monotonic() - started, 2)
        self.assertEqual([t['offers'][0]['label'] for t in found], ['Shed'])
        slow.set()

    def test_plex_tv_down_is_unavailable(self):
        with self.assertRaises(catalogue.Unavailable):
            self.source({'https://plex.tv/': TimeoutError()}).search('x')
        with self.assertRaises(catalogue.Unavailable):
            self.source({'https://plex.tv/': http_error('https://plex.tv/', 401)}).search('x')
        with self.assertRaises(catalogue.Unavailable):
            self.source({'https://plex.tv/': b'{"not": "a list"}'}).search('x')

    def test_the_private_file_must_be_owner_only_and_exactly_token_and_client(self):
        for path in (plex_file(self.tmp.name, mode=0o644), plex_file(self.tmp.name, token='short'), plex_file(self.tmp.name, extra=1),
                     plex_file(self.tmp.name, client_id='has spaces in it'), plex_file(self.tmp.name, version=2), plex_file(self.tmp.name, product=''),
                     plex_file(self.tmp.name, token='a-token-with\nanother: header'), plex_file(self.tmp.name, product='name\r\nX-Other: 1'),
                     str(Path(self.tmp.name) / 'missing.json')):
            opener = Opener(plex_answers())
            with self.assertRaises(catalogue.Unavailable) as caught:
                catalogue.PlexLibrary(TABLE, path, opener=opener).search('x')
            self.assertEqual(caught.exception.reason, 'config')
            self.assertEqual(opener.asked, [])

    def test_lookup_and_gone(self):
        source = self.source()
        found = source.lookup('plex:%s/48213' % ATTIC)
        self.assertEqual((found['title'], found['offers'][0]['id']), ('Night of the Paper Moon', ATTIC + '/48213'))
        answers = plex_answers()
        answers[ATTIC_URI + '/library/metadata/48213'] = http_error(ATTIC_URI, 404)
        self.assertIsNone(self.source(answers).lookup('plex:%s/48213' % ATTIC))
        self.assertIsNone(self.source().lookup('plex:%s/1' % ('1' * 40)))             # a server that is no longer the account's
        answers[ATTIC_URI + '/library/metadata/48213'] = TimeoutError()
        answers[ATTIC_RELAY + '/library/metadata/48213'] = TimeoutError()
        with self.assertRaises(catalogue.Unavailable):
            self.source(answers).lookup('plex:%s/48213' % ATTIC)
        for bad in ('plex:%s/1/children' % ATTIC, 'plex:short/1', 'sample:t1'):
            self.assertIsNone(self.source().lookup(bad))

    def test_the_poster_comes_through_the_servers_transcoder_cleaned(self):
        source = self.source(cache=catalogue.DiskCache(self.state))
        key = 'plex:%s/library/metadata/48213/thumb/1765400000' % ATTIC
        picture = source.poster(key)
        self.assertEqual(picture, catalogue.clean_jpeg(POSTER))
        asked = self.opener.asked[-1]
        parts = urllib.parse.urlsplit(asked['url'])
        self.assertEqual((parts.scheme + '://' + parts.netloc, parts.path), (ATTIC_URI, '/photo/:/transcode'))
        self.assertEqual(urllib.parse.parse_qs(parts.query), {'width': ['166'], 'height': ['250'], 'minSize': ['1'], 'upscale': ['0'], 'format': ['jpeg'],
                                                              'url': ['/library/metadata/48213/thumb/1765400000']})
        self.assertNotIn('token', asked['url'].lower())
        before = len(self.opener.asked)
        self.assertEqual(source.poster(key), picture)
        self.assertEqual(len(self.opener.asked), before)
        for bad in ('plex:%s/library/metadata/1/thumb/1?url=http://x' % ATTIC, 'plex:%s/../../x' % ATTIC, 'plex:%s/library/metadata/1/thumb/1' % ('1' * 40)):
            self.assertIsNone(source.poster(bad))

    def test_items_that_are_not_films_or_series_are_left_out(self):
        found = self.source().search('x')
        self.assertNotIn('An Episode', [t['title'] for t in found])
        self.assertNotIn('An item with a key we do not take', [t['title'] for t in found])


class SampleSource(Offline):
    """The invented source: it asks no one, and never gives an id."""

    def test_what_it_finds_opens_an_app_at_most(self):
        source = catalogue.Sample(TABLE, SERVICES)
        found = source.search('lantern KEEPER')
        self.assertEqual([t['title'] for t in found], ['The Lantern Keeper', "The Lantern Keeper's Daughter"])
        every = [t for word in 'aeiou' for t in source.search(word)]
        self.assertEqual({t['object'] for t in every}, {'sample:t%d' % n for n in range(1, 7)})
        for t in every:
            self.assertTrue(t['offers'])
            self.assertTrue(all(o['row'] is None and o['id'] is None and o['service'] in SERVICES for o in t['offers']))
            self.assertEqual(source.lookup(t['object']), t)
            self.assertLessEqual(len(t['description']), catalogue.DESCRIPTION_UNITS)
        self.assertEqual((source.search('  '), source.search('nothing like it'), source.lookup('sample:t7'), source.poster('sample:t1')), ([], [], None, None))


class WatchmodeStub(unittest.TestCase):
    def setUp(self):
        self.source = catalogue.Watchmode(TABLE, SERVICES)

    def test_it_asks_nothing_yet(self):
        with self.assertRaises(catalogue.Unavailable):
            self.source.search('x')
        with self.assertRaises(catalogue.Unavailable):
            self.source.lookup('watchmode:1')
        self.assertIsNone(self.source.poster('watchmode:1'))

    def test_the_documented_shapes_map_to_titles_and_offers(self):
        answer = {'results': [{'name': 'Breaking Bad', 'relevance': 445.23, 'type': 'tv_series', 'id': 3173903, 'year': 2008, 'result_type': 'title'},
                              {'name': 'A Person', 'type': 'person', 'id': 7, 'result_type': 'person'},
                              {'name': 'El Camino', 'type': 'movie', 'id': 1586594, 'year': 2019, 'result_type': 'title'}]}
        self.assertEqual([(t['object'], t['title'], t['year'], t['kind']) for t in self.source.titles(answer)],
                         [('watchmode:3173903', 'Breaking Bad', 2008, 'series'), ('watchmode:1586594', 'El Camino', 2019, 'movie')])
        sources = [{'source_id': 203, 'name': 'Netflix', 'type': 'sub', 'region': 'US', 'web_url': 'https://www.netflix.com/title/70143836'},
                   {'source_id': 203, 'name': 'Netflix', 'type': 'sub', 'region': 'CA', 'web_url': 'https://www.netflix.com/title/11111111'},
                   {'source_id': 24, 'name': 'Amazon', 'type': 'buy', 'region': 'US', 'web_url': 'https://watch.amazon.com/detail?gti=amzn1.dv.gti.550b96da-a8a4-4dbc-a9b0-f219aa106eb2'},
                   {'source_id': 387, 'name': 'Max', 'type': 'sub', 'region': 'US', 'web_url': 'https://play.hbomax.com/video/watch/e0b4e568-0a72-42f5-b68b-74ea81857f13'}]
        found = self.source.offers(sources, 'watchmode:3173903')
        self.assertEqual([(o['service'], o['row'], o['id']) for o in found], [('app_netflix', 'netflix', '70143836'), ('app_hbo', 'hbo-video', 'e0b4e568-0a72-42f5-b68b-74ea81857f13')])


class Fake(catalogue.Catalogue):
    def __init__(self, name, titles=None, fails=False):
        self.name, self.titles, self.fails, self.asked = name, titles or [], fails, []

    def search(self, text):
        self.asked.append(text)
        if self.fails:
            raise catalogue.Unavailable('timeout')
        return [dict(t, offers=list(t['offers'])) for t in self.titles]

    def lookup(self, obj):
        return {'from': self.name, 'object': obj}

    def poster(self, key):
        return self.name.encode()


def offer(service, label=None):
    return {'service': service, 'row': None, 'id': None, 'label': label, 'object': 'x:1'}


class MergedSources(Offline):
    def test_titles_merge_by_title_and_year_and_offers_add_up(self):
        listed = json.loads(fixture('invented.json'))['searches']['night of the paper moon']
        plex = catalogue.PlexLibrary(TABLE, plex_file(self.tmp.name), opener=Opener(plex_answers()))
        found = catalogue.Merged([Fake('invented', listed), plex]).search('night of the paper moon')
        dead = found[0]
        self.assertEqual((dead['title'], dead['year']), ('Night of the Paper Moon', 1968))
        self.assertEqual((dead['source'], dead['poster']), ('invented', 'invented:night-of-the-paper-moon-742214'))
        labels = [(o['service'], o['row'], o['label']) for o in dead['offers']]
        self.assertIn(('app_plex', 'plex', None), labels)
        # Both library servers have it (one writes the title in lower case): both offers, each with its server's name.
        self.assertIn(('app_plex', 'plex-library', 'Attic server'), labels)
        self.assertIn(('app_plex', 'plex-library', 'Shed'), labels)
        self.assertEqual(sum(1 for t in found if catalogue.merge_key(t['title'], t['year']) == catalogue.merge_key('Night of the Paper Moon', 1968)), 1)
        # Titles only a library has come after the catalogue's.
        self.assertIn('An Invented Film', [t['title'] for t in found])
        # Another year is another title.
        self.assertIn(('Night of the Paper Moon', 1990), [(t['title'], t['year']) for t in found])

    def test_merge_key(self):
        self.assertEqual(catalogue.merge_key('Amélie', 2001), catalogue.merge_key('AMELIE!', 2001))
        self.assertEqual(catalogue.merge_key('Tide: Part Two', 2024), catalogue.merge_key('Tide Part Two', 2024))
        self.assertNotEqual(catalogue.merge_key('Tide', 2021), catalogue.merge_key('Tide', 1984))
        self.assertNotEqual(catalogue.merge_key('Tide', None), catalogue.merge_key('Tide', 1984))

    def test_a_source_that_has_not_answered_in_time_is_left_out(self):
        import threading
        slow = threading.Event()

        class Slow(Fake):
            def search(self, text):
                slow.wait(5)
                return []
        a = Fake('a', [catalogue.title('a', 'a:1', 'One', 2000, 'movie', '', None, [offer('app_netflix')])])
        merged = catalogue.Merged([Slow('slow'), a], deadline=0.2)
        started = __import__('time').monotonic()
        self.assertEqual([t['title'] for t in merged.search('x')], ['One'])
        self.assertLess(__import__('time').monotonic() - started, 2)
        self.assertEqual(merged.failed, ['slow'])
        with self.assertRaises(catalogue.Unavailable):
            catalogue.Merged([Slow('slow')], deadline=0.1).search('x')
        slow.set()

    def test_a_source_that_cannot_be_asked_is_left_out_and_none_is_unavailable(self):
        a = Fake('a', [catalogue.title('a', 'a:1', 'One', 2000, 'movie', '', None, [offer('app_netflix')])])
        b = Fake('b', fails=True)
        merged = catalogue.Merged([b, a])
        self.assertEqual([t['title'] for t in merged.search('x')], ['One'])
        self.assertEqual(merged.failed, ['b'])
        with self.assertRaises(catalogue.Unavailable):
            catalogue.Merged([b, Fake('c', fails=True)]).search('x')
        self.assertEqual((a.asked, b.asked), (['x'], ['x', 'x']))

    def test_lookups_and_posters_go_to_the_source_that_issued_them(self):
        merged = catalogue.Merged([Fake('sample'), Fake('plex')])
        self.assertEqual(merged.lookup('plex:abc/1')['from'], 'plex')
        self.assertEqual(merged.lookup('sample:t1')['from'], 'sample')
        self.assertIsNone(merged.lookup('other:1'))
        self.assertEqual(merged.poster('plex:abc/x'), b'plex')
        self.assertIsNone(merged.poster('nothing'))


class Building(Offline):
    def test_a_source_alone_or_with_the_plex_libraries(self):
        one = catalogue.build({'source': 'sample', 'country': 'US'}, TABLE, SERVICES, self.state, opener=Opener())
        self.assertIsInstance(one, catalogue.Sample)
        both = catalogue.build({'source': 'sample', 'country': 'US', 'plex': plex_file(self.tmp.name)}, TABLE, SERVICES, self.state, opener=Opener())
        self.assertEqual([s.name for s in both.sources], ['sample', 'plex'])
        # A TV that does not search Plex gets no library source.
        without = catalogue.build({'source': 'sample', 'country': 'US', 'plex': plex_file(self.tmp.name)}, TABLE, ('app_netflix',), self.state, opener=Opener())
        self.assertIsInstance(without, catalogue.Sample)

    def test_the_plex_libraries_alone(self):
        self.assertIsInstance(catalogue.build({'plex': plex_file(self.tmp.name)}, TABLE, SERVICES, self.state, opener=Opener()), catalogue.PlexLibrary)
        with self.assertRaises(ValueError):
            catalogue.build({'plex': plex_file(self.tmp.name)}, TABLE, ('app_netflix',), self.state, opener=Opener())

    def test_a_source_of_ones_own(self):
        class Source(catalogue.Catalogue):
            name = 'shelf'
            def __init__(self, table, services, country, cache=None, opener=None):
                self.country = country
        with mock.patch.dict(sys.modules, {'catalogue_shelf': types.SimpleNamespace(Source=Source), 'catalogue_empty': types.SimpleNamespace(),
                                           'catalogue_wrong': types.SimpleNamespace(Source=dict)}):
            made = catalogue.build({'source': 'shelf', 'country': 'CA'}, TABLE, SERVICES, self.state)
            self.assertEqual((type(made), made.country), (Source, 'CA'))
            for name in ('empty', 'wrong', 'not_there', '../shelf', 'Shelf', 3):
                with self.assertRaises(ValueError):
                    catalogue.build({'source': name, 'country': 'CA'}, TABLE, SERVICES, self.state)

    def test_configurations_that_are_refused(self):
        for bad in ({'source': 'watchmode', 'country': 'US'}, {'source': 'sample'}, {'country': 'US'}, {}, {'source': 'sample', 'country': 'usa'},
                    {'source': 'sample', 'country': 'US', 'plex': 'relative/path.json'}, {'source': 'sample', 'country': 'US', 'key': 'x'}, [], None):
            with self.assertRaises(ValueError):
                catalogue.build(bad, TABLE, SERVICES, self.state, opener=Opener())


class PlexTags(unittest.TestCase):
    """What tells two copies of one title apart; only listed words ever leave, never a file name."""

    def test_the_best_file_says_resolution_hdr_source_and_rate(self):
        tags = catalogue.plex_tags({'type': 'movie', 'Media': [
            {'videoResolution': '720', 'bitrate': 4000, 'Part': [{'file': '/m/A.Secret.Name.720p.HDTV.mkv'}]},
            {'videoResolution': '1080', 'bitrate': 12400, 'Part': [{'file': 'C:\\m\\A Secret Name (2001) BDRip DV.mkv'}]}]})
        self.assertEqual(tags, '1080P · DV · BLU-RAY · 12 MBPS')     # 2 VERSIONS would not fit in 40
        self.assertNotIn('Secret', tags)

    def test_little_known_says_little(self):
        self.assertEqual(catalogue.plex_tags({'type': 'movie', 'Media': [{'videoResolution': 'sd'}]}), 'SD')
        self.assertEqual(catalogue.plex_tags({'type': 'movie', 'Media': [{'bitrate': 800}]}), None)
        self.assertIsNone(catalogue.plex_tags({'type': 'movie', 'Media': 'odd'}))
        self.assertIsNone(catalogue.plex_tags({'type': 'show'}))
        self.assertEqual(catalogue.plex_tags({'type': 'show', 'childCount': 1, 'leafCount': 1}), '1 SEASON · 1 EPISODE')
        # A word inside another word is not a source: "Webster" is not WEB.
        self.assertEqual(catalogue.plex_tags({'type': 'movie', 'Media': [{'videoResolution': '1080', 'Part': [{'file': '/m/Webster.mkv'}]}]}), '1080P')


if __name__ == '__main__':
    unittest.main()
