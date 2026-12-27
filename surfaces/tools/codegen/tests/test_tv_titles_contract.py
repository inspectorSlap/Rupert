"""tv-titles-v1 (protocol/tv-titles-v1.md): what the schema says. A tablet can only send back a
ref; a result has a reason exactly where one exists; a thumbnail is a bounded JPEG or nothing.

Run: python3 -m unittest discover -s tools/codegen/tests -v
"""
import base64, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import known  # noqa: E402

pv = known.protocol_validators
C = pv.CONSTANTS
ID = '7d444840-9dc0-11d1-b245-5ffdce74fad2'
REF, OTHER, THUMB = 'Zk3vQ0b8Jw1sT5aa', 'b7Qm2LxN9dPe4RtY', 'Tq8sW2eR5tY7uI9o'
CONTEXT = {'capabilities': ['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'tv-titles-v1'],
           'tv': {'id': 'room_tv', 'keys': ['ok', 'app_netflix'], 'apps': ['app_netflix'], 'titles': True}}


def ok(name, message, context=None):
    return pv.valid('tv-titles-v1', name, message, context)


def search(text='the kite', **more):
    return dict({'v': 1, 'type': 'tv_title_search', 'search_id': ID, 'tv': 'room_tv', 'text': text}, **more)


def open_(**more):
    return dict({'v': 1, 'type': 'tv_title_open', 'action_id': ID, 'tv': 'room_tv', 'ref': REF}, **more)


def recent(ref=REF, **more):
    return dict({'ref': ref, 'title': 'The Kite', 'year': 2022, 'kind': 'series', 'service': 'app_hulu', 'at': '2026-12-10T20:41:00Z',
                 'keep': False, 'thumb': None}, **more)


def titles(**more):
    return dict({'v': 1, 'type': 'tv_titles', 'tv': 'room_tv', 'services': ['app_netflix', 'app_hulu'], 'opened': None, 'recent': [recent()]}, **more)


def result(outcome, **more):
    return dict({'v': 1, 'type': 'tv_title_result', 'action_id': ID, 'outcome': outcome}, **more)


class Requests(unittest.TestCase):
    def test_search_text_is_two_to_eighty_utf16_units_without_control_characters(self):
        self.assertEqual((C['tv_title_search_units_least'], C['tv_title_search_units_most']), (2, 80))
        self.assertTrue(ok('tv_title_search', search('ab'), CONTEXT))
        self.assertFalse(ok('tv_title_search', search('a'), CONTEXT))
        self.assertTrue(ok('tv_title_search', search('a' * 80), CONTEXT))
        self.assertFalse(ok('tv_title_search', search('a' * 81), CONTEXT))
        self.assertTrue(ok('tv_title_search', search('\U0001f3ac' * 40), CONTEXT))
        self.assertFalse(ok('tv_title_search', search('\U0001f3ac' * 40 + 'a'), CONTEXT))
        for bad in ('a\nb', 'a\tb', 'ab\x00', 'ab\x7f', '\ud83c\ud83c'):
            self.assertFalse(ok('tv_title_search', search(bad), CONTEXT), repr(bad))

    def test_an_open_carries_a_ref_and_nothing_that_names_what_to_open(self):
        self.assertTrue(ok('tv_title_open', open_(), CONTEXT))
        for field, value in (('app', 'app_netflix'), ('id', '90072593'), ('payload', '{"values":"x"}'), ('operation', 'eden_resume'),
                             ('service', 'app_netflix'), ('url', 'https://www.netflix.com/title/90072593'), ('row', 'netflix')):
            self.assertFalse(ok('tv_title_open', open_(**{field: value}), CONTEXT), field)
        # A ref is 16 to 24 characters of a URL-safe alphabet: no app id, address or JSON fits.
        for bad in ('org.tizen.netflix-app', 'amzn1.dv.gti.82750a72', 'https://x/y', '{"values":1}', 'a' * 15, 'a' * 25, '', 'app_netflix'):
            self.assertFalse(ok('tv_title_open', open_(ref=bad), CONTEXT), bad)
        self.assertTrue(ok('tv_title_open', open_(ref='a' * 16), CONTEXT))
        self.assertTrue(ok('tv_title_open', open_(ref='A-_9' * 6), CONTEXT))

    def test_only_this_gateways_tv_with_the_feature_and_the_capability(self):
        frames = {'tv_title_search': search(), 'tv_title_open': open_(),
                  'tv_title_remove': {'v': 1, 'type': 'tv_title_remove', 'tv': 'room_tv', 'ref': REF},
                  'tv_title_keep': {'v': 1, 'type': 'tv_title_keep', 'tv': 'room_tv', 'ref': REF, 'keep': True},
                  'tv_title_thumb_get': {'v': 1, 'type': 'tv_title_thumb_get', 'tv': 'room_tv', 'thumb': THUMB}}
        without_capability = dict(CONTEXT, capabilities=['light-state-v1', 'tv-key-v1', 'tv-app-v1'])
        without_feature = dict(CONTEXT, tv={'id': 'room_tv', 'keys': ['ok'], 'apps': []})
        for name, message in frames.items():
            self.assertTrue(ok(name, message, CONTEXT), name)
            self.assertFalse(ok(name, dict(message, tv='other_tv'), CONTEXT), name)
            self.assertFalse(ok(name, message, without_capability), name)
            self.assertFalse(ok(name, message, without_feature), name)
            self.assertFalse(ok(name, dict(message, extra=1), CONTEXT), name)


class Frames(unittest.TestCase):
    def test_titles_are_on_listed_services_once_and_at_most_eight(self):
        self.assertTrue(ok('tv_titles', titles()))
        self.assertTrue(ok('tv_titles', titles(recent=[])))
        self.assertFalse(ok('tv_titles', titles(services=['app_netflix'])))
        self.assertFalse(ok('tv_titles', titles(recent=[recent(), recent()])))
        most = C['tv_title_recent_most']
        self.assertEqual(most, 8)
        many = [recent('r%015d' % n) for n in range(most + 1)]
        self.assertTrue(ok('tv_titles', titles(recent=many[:most])))
        self.assertFalse(ok('tv_titles', titles(recent=many)))

    def test_at_most_four_recents_are_kept(self):
        kept = [recent('r%015d' % n, keep=True) for n in range(5)]
        self.assertTrue(ok('tv_titles', titles(recent=kept[:C['tv_title_kept_most']])))
        self.assertFalse(ok('tv_titles', titles(recent=kept)))

    def test_what_was_opened_is_a_past_fact_with_its_time(self):
        opened = {'ref': REF, 'title': 'The Kite', 'service': 'app_hulu', 'at': '2026-12-10T20:41:00Z', 'by': 'here'}
        self.assertTrue(ok('tv_titles', titles(opened=opened)))
        self.assertTrue(ok('tv_titles', titles(opened=dict(opened, by='other', label='Attic server'))))
        self.assertFalse(ok('tv_titles', titles(opened=dict(opened, by='remote'))))
        self.assertFalse(ok('tv_titles', titles(opened=dict(opened, service='app_plex'))))
        for field in ('state', 'playing', 'position', 'episode', 'id', 'app'):
            self.assertFalse(ok('tv_titles', titles(opened=dict(opened, **{field: 1}))), field)
        without_time = dict(opened)
        del without_time['at']
        self.assertFalse(ok('tv_titles', titles(opened=without_time)))

    def test_results_have_titles_exactly_when_found(self):
        title = {'title': 'The Kite', 'year': 2022, 'kind': 'series', 'description': '', 'thumb': THUMB,
                 'offers': [{'ref': REF, 'service': 'app_hulu', 'link': True}]}
        frame = {'v': 1, 'type': 'tv_title_results', 'search_id': ID, 'state': 'found', 'titles': [title]}
        self.assertTrue(ok('tv_title_results', frame))
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[])))
        for state in ('none', 'unavailable', 'refused'):
            self.assertTrue(ok('tv_title_results', dict(frame, state=state, titles=[])), state)
            self.assertFalse(ok('tv_title_results', dict(frame, state=state)), state)
        self.assertEqual(C['tv_title_results_most'], 30)
        self.assertTrue(ok('tv_title_results', dict(frame, titles=[title] * 30)))
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[title] * 31)))
        self.assertTrue(ok('tv_title_results', dict(frame, titles=[dict(title, year=None, thumb=None, offers=[])])))
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[dict(title, kind='episode')])))
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[dict(title, description='x' * 601)])))

    def test_an_offer_is_a_ref_a_service_and_whether_it_links(self):
        offers = [{'ref': REF, 'service': 'app_hulu', 'link': True}, {'ref': OTHER, 'service': 'app_plex', 'link': False, 'label': 'Attic server'}]
        title = {'title': 'T', 'year': 2000, 'kind': 'movie', 'description': '', 'thumb': None, 'offers': offers}
        frame = {'v': 1, 'type': 'tv_title_results', 'search_id': ID, 'state': 'found', 'titles': [title]}
        self.assertTrue(ok('tv_title_results', frame))
        for field, value in (('id', '60da223c'), ('url', 'https://www.hulu.com/watch/x'), ('app_id', 'LBUAQX1exg.Hulu'), ('payload', '{}')):
            bad = dict(title, offers=[dict(offers[0], **{field: value})])
            self.assertFalse(ok('tv_title_results', dict(frame, titles=[bad])), field)
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[dict(title, offers=[offers[0], offers[0]])])))
        five = [dict(offers[0], ref='r%015d' % n) for n in range(5)]
        self.assertTrue(ok('tv_title_results', dict(frame, titles=[dict(title, offers=five[:4])])))
        self.assertFalse(ok('tv_title_results', dict(frame, titles=[dict(title, offers=five)])))

    def test_a_result_has_a_reason_exactly_where_one_exists(self):
        self.assertEqual(C['tv_title_outcomes'], ['opened', 'opened-app-only', 'not-sent', 'refused', 'unknown'])
        reasons = {'refused': C['tv_title_refusals'], 'not-sent': C['tv_title_stops'], 'unknown': C['tv_title_unknowns']}
        every = sorted({r for group in reasons.values() for r in group})
        for outcome in C['tv_title_outcomes']:
            allowed = reasons.get(outcome, [])
            self.assertEqual(ok('tv_title_result', result(outcome)), not allowed, outcome)
            for reason in every:
                self.assertEqual(ok('tv_title_result', result(outcome, reason=reason)), reason in allowed, (outcome, reason))
        for outcome in ('playing', 'paused', 'confirmed', 'sent', 'failed'):
            self.assertFalse(ok('tv_title_result', result(outcome)), outcome)

    def test_a_thumbnail_is_a_bounded_jpeg_or_nothing(self):
        def thumb(data):
            return {'v': 1, 'type': 'tv_title_thumb', 'tv': 'room_tv', 'thumb': THUMB, 'data': data}
        most = C['tv_title_thumb_bytes_most']
        self.assertEqual(most, 24576)
        jpeg = b'\xff\xd8\xff\xdb' + b'\x00' * 60 + b'\xff\xd9'
        self.assertTrue(ok('tv_title_thumb', thumb(base64.b64encode(jpeg).decode())))
        self.assertTrue(ok('tv_title_thumb', thumb('')))
        self.assertTrue(ok('tv_title_thumb', thumb(base64.b64encode(b'\xff\xd8\xff' + b'\x00' * (most - 3)).decode())))
        self.assertFalse(ok('tv_title_thumb', thumb(base64.b64encode(b'\xff\xd8\xff' + b'\x00' * (most - 2)).decode())))
        self.assertFalse(ok('tv_title_thumb', thumb(base64.b64encode(b'GIF89a' + b'\x00' * 20).decode())))
        self.assertFalse(ok('tv_title_thumb', thumb('https://images.example/poster.jpg')))
        # The largest thumbnail still fits the ordinary line of every frame.
        line = len(base64.b64encode(b'\xff' * most)) + 200
        self.assertLess(line, C['line_bytes_most'])

    def test_the_bounds_fit_together(self):
        self.assertLessEqual(C['tv_title_kept_most'], C['tv_title_recent_most'])
        self.assertEqual(C['tv_title_recent_most'], C['tv_recent_most'])
        # The tablet waits longer than the gateway's whole open: the job window, the helper's
        # report, and the stop and settle before them.
        self.assertGreater(C['tv_title_result_timeout_ms'], (C['tv_title_job_seconds'] + C['tv_title_report_seconds']) * 1000 + 10000)


class Negotiation(unittest.TestCase):
    def capabilities(self, actions):
        return {'v': 1, 'type': 'capabilities', 'runtime': C['runtime_name'], 'schema_versions': C['schema_versions'],
                'controls': ['text'], 'actions': actions}

    def test_it_comes_after_the_keyboard_before_the_call_and_needs_the_tv_apps(self):
        order = C['capability_optional_order']
        # Every capability that was there keeps its place: this one was added at the end.
        self.assertEqual(order, ['light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1', 'tv-app-v1', 'room-lights-v1',
                                 'doorbell-v1', 'tv-text-v1', 'tv-titles-v1', 'comms-v1', 'home-data-v1', 'groceries-v1', 'groceries-shops-v1', 'groceries-cart-v1', 'house-v1', 'scene-save-v1', 'recipes-v1', 'room-names-v1'])      # comms-v1 came after it, 2026-12-13; groceries-cart-v1 and scene-save-v1 2026-12-20
        self.assertEqual(C['capability_last'], 'doorbell-call-v1')
        self.assertEqual(C['capability_requires']['tv-titles-v1'], 'tv-app-v1')
        everything = {'doorbell': True, 'tv': {'id': 'room_tv', 'text': True, 'titles': True}}
        whole = ['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'room-lights-v1', 'doorbell-v1', 'tv-text-v1', 'tv-titles-v1', 'doorbell-call-v1']
        self.assertTrue(pv.valid('transport-v1', 'capabilities', self.capabilities(whole), everything))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', self.capabilities(['light-state-v1', 'tv-key-v1', 'tv-titles-v1']), everything))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', self.capabilities(['light-state-v1', 'tv-key-v1', 'tv-titles-v1', 'tv-app-v1']), everything))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', self.capabilities(['light-state-v1', 'tv-titles-v1']), everything))

    def test_only_a_gateway_whose_room_has_titles_takes_it(self):
        actions = self.capabilities(['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'tv-titles-v1'])
        self.assertTrue(pv.valid('transport-v1', 'capabilities', actions, {'doorbell': False, 'tv': {'titles': True}}))
        for context in ({'doorbell': False}, {'doorbell': True, 'tv': {'id': 'room_tv'}}, {'tv': {'titles': False}}, {'tv': {'text': True}}):
            self.assertFalse(pv.valid('transport-v1', 'capabilities', actions, context), context)
        # The keyboard and titles are separate: one does not bring the other.
        both = self.capabilities(['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'tv-text-v1', 'tv-titles-v1'])
        self.assertFalse(pv.valid('transport-v1', 'capabilities', both, {'tv': {'titles': True}}))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', both, {'tv': {'text': True}}))
        self.assertTrue(pv.valid('transport-v1', 'capabilities', both, {'tv': {'text': True, 'titles': True}}))
        # Today's lists, without it, are taken as before by every gateway.
        for today in (['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'tv-app-v1'],
                      ['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'light-attempts-v1', 'tv-text-v1'],
                      ['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'room-lights-v1', 'doorbell-v1', 'doorbell-call-v1']):
            self.assertTrue(pv.valid('transport-v1', 'capabilities', self.capabilities(today), {'doorbell': True, 'tv': {'text': True}}))

    def test_the_gateway_checks_what_a_tablet_sends_and_nothing_checks_what_it_is_sent_yet(self):
        frames = known.frames('tv-titles-v1')
        by_message = {}
        for entry in frames['frames']:
            by_message.setdefault(entry['message'], set()).add(tuple(entry['validated_by']))
        for message in ('tv_title_search', 'tv_title_open', 'tv_title_remove', 'tv_title_keep', 'tv_title_thumb_get', 'capabilities',
                        'capabilities_without_titles', 'launch_table'):
            self.assertEqual(by_message[message], {('gateway',)}, message)
        # The tablet side (the runtime's decoder) is not built: nothing claims to check these.
        for message in ('tv_titles', 'tv_title_results', 'tv_title_result', 'tv_title_thumb'):
            self.assertEqual(by_message[message], {()}, message)


if __name__ == '__main__':
    unittest.main()
