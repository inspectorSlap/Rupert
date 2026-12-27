"""Tests for the home-data reference validator. Run: python3 protocol/home-data/test_validate.py"""
import copy
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import validate as contract  # noqa: E402
from validate import (MAX_BUNDLE_BYTES, MAX_BYTES, Invalid, apply, check_clock, freshness,  # noqa: E402
                      new_record, validate, validate_bundle)

NOW = datetime(2026, 12, 6, 22, 42, 0, tzinfo=timezone.utc)   # 5:42 pm at the synthetic home
EARLY = datetime(1970, 1, 1, 0, 7, 0, tzinfo=timezone.utc)    # what an unset tablet clock reads


def raw(name):
    return (HERE / 'fixtures' / name).read_bytes()


def load(name):
    return json.loads(raw(name))


def pack(obj):
    return json.dumps(obj, separators=(',', ':'), ensure_ascii=False).encode('utf-8')


def code_of(call):
    try:
        call()
    except Invalid as problem:
        return problem.code
    return None


class FixtureTests(unittest.TestCase):
    VALID = ('weather-ok.json', 'weather-stale.json', 'weather-unavailable.json', 'weather-invalid-time-future.json',
             'calendar-ok.json', 'calendar-empty.json', 'calendar-stale.json', 'calendar-unavailable.json')
    REJECTED = {'weather-invalid-time-format.json': 'invalid-time', 'calendar-invalid-time.json': 'calendar-time-order'}

    def test_every_fixture_is_classified(self):
        names = {p.name for p in (HERE / 'fixtures').glob('*.json')}
        self.assertEqual(names, set(self.VALID) | set(self.REJECTED) | {'bundle-ok.json'})

    def test_valid_fixtures_pass_and_fit(self):
        for name in self.VALID:
            with self.subTest(name=name):
                self.assertLessEqual(len(pack(load(name))), MAX_BYTES)
                self.assertEqual(validate(raw(name))['version'], 1)

    def test_rejected_fixtures_fail_with_their_code(self):
        for name, code in self.REJECTED.items():
            with self.subTest(name=name):
                self.assertEqual(code_of(lambda: validate(raw(name))), code)

    def test_future_timestamp_is_rejected_only_by_a_receiver_with_a_valid_clock(self):
        envelope = validate(raw('weather-invalid-time-future.json'))
        self.assertEqual(code_of(lambda: check_clock(envelope, NOW)), 'invalid-time')
        check_clock(envelope, EARLY, clock_valid=False)        # cannot judge: accepted, never fresh
        check_clock(validate(raw('weather-ok.json')), NOW)


class StrictJsonTests(unittest.TestCase):
    def test_duplicate_keys_are_rejected_at_every_depth(self):
        text = raw('weather-ok.json').decode()
        top = text.replace('"topic": "weather",', '"topic": "calendar",\n  "topic": "weather",', 1)
        self.assertEqual(code_of(lambda: validate(top.encode())), 'duplicate-key')
        nested = text.replace('"temp": 41,', '"temp": 99,\n      "temp": 41,', 1)
        self.assertNotEqual(nested, text)
        self.assertEqual(code_of(lambda: validate(nested.encode())), 'duplicate-key')
        in_list = text.replace('"temp": 40,', '"temp": 40, "temp": 40,', 1)
        self.assertNotEqual(in_list, text)
        self.assertEqual(code_of(lambda: validate(in_list.encode())), 'duplicate-key')

    def test_non_finite_numbers_are_rejected(self):
        text = raw('weather-ok.json').decode()
        for literal in ('NaN', 'Infinity', '-Infinity', '1e999', '-1e999'):
            with self.subTest(literal=literal):
                changed = text.replace('"ttlSeconds": 3600', '"ttlSeconds": ' + literal, 1)
                self.assertNotEqual(changed, text)
                self.assertEqual(code_of(lambda: validate(changed.encode())), 'non-finite-number')

    def test_not_json(self):
        for bad in (b'', b'{"topic":', b'\xff\xfe', b'[' * 4000, b'{"a":' * 1500):
            self.assertEqual(code_of(lambda: validate(bad)), 'not-json')
        self.assertEqual(code_of(lambda: validate(b'[1,2]')), 'not-an-object')
        self.assertEqual(code_of(lambda: validate('{}')), 'too-large')         # not bytes
        self.assertEqual(code_of(lambda: validate(pack(load('weather-ok.json')) + b' ' * MAX_BYTES)), 'too-large')


class WrongTypeTests(unittest.TestCase):
    """Every value in every valid fixture is replaced by every kind of wrong value.

    The unguarded checker is called directly, so anything other than a clean rejection or a
    clean pass is a bug in a check, not something the safety net hid.
    """
    WRONG = (None, True, False, 0, -1, 1.5, 2 ** 70, '', 'x', [], [[]], {}, {'a': 1}, ['weather'])

    def paths(self, node, prefix=()):
        yield prefix
        if isinstance(node, dict):
            for key in node:
                yield from self.paths(node[key], prefix + (key,))
        elif isinstance(node, list):
            for index in range(len(node)):
                yield from self.paths(node[index], prefix + (index,))

    def replace(self, root, path, value):
        root = copy.deepcopy(root)
        if not path:
            return value
        node = root
        for step in path[:-1]:
            node = node[step]
        node[path[-1]] = value
        return root

    def test_no_wrong_type_escapes_as_anything_but_invalid(self):
        tried = 0
        for name in FixtureTests.VALID:
            base = load(name)
            for path in self.paths(base):
                for wrong in self.WRONG:
                    candidate = self.replace(base, path, wrong)
                    tried += 1
                    try:
                        contract._envelope(candidate)
                    except Invalid as problem:
                        self.assertNotEqual(problem.code, 'malformed', (name, path, wrong))
                    except Exception as problem:  # noqa: BLE001
                        self.fail('%s escaped for %s at %s = %r' % (type(problem).__name__, name, path, wrong))
        self.assertGreater(tried, 2000)

    def test_discriminators_are_type_checked_before_lookup(self):
        base = load('weather-ok.json')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'topic': []}))), 'unknown-topic')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'topic': {}}))), 'unknown-topic')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'version': '1'}))), 'unknown-version')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'version': True}))), 'unknown-version')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'status': ['ok']}))), 'status')
        self.assertEqual(code_of(lambda: validate(pack({**base, 'publisher': ['rupert-home']}))), 'publisher')


class SurrogateTests(unittest.TestCase):
    """An escaped unpaired surrogate is legal JSON text that cannot be carried as UTF-8.

    The bundle check once raised an encoding error instead of rejecting the topic.
    """
    LONE = ('\ud800', 'ok\udfff', '\udc00\ud800')
    paths = WrongTypeTests.paths
    replace = WrongTypeTests.replace

    @staticmethod
    def escaped(obj):
        # ASCII JSON using \uXXXX escapes, as a publisher could send it.
        return json.dumps(obj, separators=(',', ':'), ensure_ascii=True).encode('ascii')

    def test_rejected_in_every_text_position_of_one_envelope(self):
        tried = 0
        for name in FixtureTests.VALID:
            base = load(name)
            for path in self.paths(base):
                node = base
                for step in path:
                    node = node[step]
                if not isinstance(node, str):
                    continue
                for lone in self.LONE:
                    candidate = self.replace(base, path, lone)
                    tried += 1
                    self.assertEqual(code_of(lambda: validate(self.escaped(candidate))), 'invalid-unicode', (name, path))
                    # The field checks reject it on their own too, without the size check.
                    self.assertIsNotNone(code_of(lambda: contract._envelope(candidate)), (name, path))
        self.assertGreater(tried, 100)

    def test_rejected_as_a_key(self):
        base = load('weather-ok.json')
        self.assertEqual(code_of(lambda: validate(self.escaped({**base, '\ud800': 1}))), 'invalid-unicode')

    def test_one_such_topic_does_not_block_the_others(self):
        for lone in self.LONE:
            bundle = load('bundle-ok.json')
            bundle['topics'][0]['data']['location'] = lone
            result = validate_bundle(self.escaped(bundle))
            self.assertEqual([(name, code) for name, _, code in result],
                             [('weather', 'invalid-unicode'), ('calendar', None)])
            self.assertIsNone(result[0][1])
            self.assertIsNotNone(result[1][1])

    def test_a_topic_name_that_cannot_be_written_is_not_handed_back(self):
        bundle = load('bundle-ok.json')
        bundle['topics'][0]['topic'] = 'weather\ud800'
        result = validate_bundle(self.escaped(bundle))
        self.assertEqual([(name, code) for name, _, code in result], [(None, 'invalid-unicode'), ('calendar', None)])

    def test_a_proper_pair_is_ordinary_text(self):
        base = load('calendar-ok.json')
        base['data']['events'][0]['title'] = 'Dinner \U0001F35D'
        sent = self.escaped(base)
        self.assertIn(b'\\ud83c\\udf5d', sent)                       # sent as an escaped pair
        self.assertEqual(validate(sent)['data']['events'][0]['title'], 'Dinner \U0001F35D')

    def test_a_rejection_carries_none_of_the_content(self):
        base = load('weather-ok.json')
        base['data']['location'] = 'PRIVATE\ud800'
        bundle = load('bundle-ok.json')
        bundle['topics'][0]['data']['location'] = 'PRIVATE\ud800'
        calls = (lambda: validate(self.escaped(base)),                # cannot be encoded
                 lambda: validate(b'{"PRIVATE":'),                    # not JSON
                 lambda: validate(b'{"PRIVATE":1,"PRIVATE":2}'),      # duplicate key
                 lambda: validate_bundle(b'{"PRIVATE":'),
                 lambda: contract._guarded(lambda value: value['PRIVATE'], {}))   # the safety net
        for call in calls:
            try:
                call()
            except Invalid as problem:
                self.assertIsNone(problem.__context__)
                self.assertIsNone(problem.__cause__)
                self.assertNotIn('PRIVATE', repr(problem))
            else:
                self.fail('accepted')
        for _, _, code in validate_bundle(self.escaped(bundle)):
            self.assertNotIn('PRIVATE', str(code))


class ShapeTests(unittest.TestCase):
    def reject(self, obj, code):
        self.assertEqual(code_of(lambda: validate(pack(obj))), code)

    def test_envelope_rules(self):
        base = load('weather-ok.json')
        for change, code in (({'version': 2}, 'unknown-version'), ({'topic': 'recipes'}, 'unknown-topic'),
                             ({'publisher': 'rupert-life'}, 'publisher'),
                             ({'revision': 0}, 'revision'), ({'revision': 1.5}, 'revision'), ({'revision': True}, 'revision'),
                             ({'revision': 2 ** 53}, 'revision'),
                             ({'ttlSeconds': 30}, 'ttl'), ({'ttlSeconds': 90000}, 'ttl'), ({'status': 'fine'}, 'status'),
                             ({'extra': 1}, 'unknown-field'), ({'epoch': 'synthetic-0001'}, 'unknown-field'),
                             ({'reason': 'source-error'}, 'reason'),
                             ({'status': 'empty', 'data': None}, 'empty-not-allowed')):
            with self.subTest(change=change):
                self.reject({**base, **change}, code)
        missing = dict(base)
        del missing['ttlSeconds']
        self.reject(missing, 'missing-field')

    def test_unavailable_and_empty_carry_no_data(self):
        self.reject({**load('weather-unavailable.json'), 'data': {}}, 'data-with-unavailable')
        self.reject({**load('weather-unavailable.json'), 'reason': 'because'}, 'reason')
        self.reject({**load('calendar-empty.json'), 'data': {}}, 'data-with-empty')

    def weather(self, edit):
        obj = load('weather-ok.json')
        edit(obj['data'])
        return obj

    def test_weather_rules(self):
        w = self.weather
        self.reject(w(lambda d: d.update(units='K')), 'weather-units')
        self.reject(w(lambda d: d['current'].update(temp=200)), 'weather-temp')
        self.reject(w(lambda d: d['current'].update(temp=41.5)), 'weather-temp')
        self.reject(w(lambda d: d['current'].update(condition='sunny')), 'weather-condition')
        self.reject(w(lambda d: d['current'].update(high=30, low=40)), 'weather-range')
        self.reject(w(lambda d: d['hourly'][1].update(at='2026-12-06T21:00:00-05:00')), 'weather-hour-order')
        self.reject(w(lambda d: d['hourly'][0].update(at='2026-12-06T18:30:00-05:00')), 'weather-time')
        self.reject(w(lambda d: d['hourly'][0].update(at='2026-12-06T18:00:00')), 'weather-time')      # no offset
        self.reject(w(lambda d: d['hourly'][0].update(hour=18)), 'unknown-field')
        self.reject(w(lambda d: d.update(hourly=d['hourly'] * 2)), 'weather-hourly')
        self.reject(w(lambda d: d['daily'].reverse()), 'weather-date-order')
        self.reject(w(lambda d: d.update(location='12 Example Street\n')), 'weather-location')
        self.reject(w(lambda d: d.update(lat=1.0)), 'unknown-field')
        validate(pack(w(lambda d: d['current'].update(high=None, low=None))))
        validate(pack(w(lambda d: d.update(hourly=[], daily=[]))))

    def test_hourly_rows_survive_daylight_saving_changes(self):
        def rows(*stamps):
            return [{'at': s, 'temp': 50, 'condition': 'clear'} for s in stamps]
        # Clocks go back: 1 am happens twice, with two different offsets.
        back = rows('2026-11-01T00:00:00-04:00', '2026-11-01T01:00:00-04:00',
                    '2026-11-01T01:00:00-05:00', '2026-11-01T02:00:00-05:00')
        validate(pack(self.weather(lambda d: d.update(hourly=back))))
        # Clocks go forward: 2 am does not exist.
        forward = rows('2027-03-14T01:00:00-05:00', '2027-03-14T03:00:00-04:00', '2027-03-14T04:00:00-04:00')
        validate(pack(self.weather(lambda d: d.update(hourly=forward))))
        # The same wall-clock hours without the offset change are a real two-hour gap.
        gap = rows('2027-03-14T01:00:00-05:00', '2027-03-14T03:00:00-05:00')
        self.reject(self.weather(lambda d: d.update(hourly=gap)), 'weather-hour-order')
        # A repeated hour with the same offset is a duplicate, not a daylight-saving change.
        twice = rows('2026-11-01T01:00:00-04:00', '2026-11-01T01:00:00-04:00')
        self.reject(self.weather(lambda d: d.update(hourly=twice)), 'weather-hour-order')

    def calendar(self, edit):
        obj = load('calendar-ok.json')
        edit(obj['data'])
        return obj

    def test_calendar_rules(self):
        c = self.calendar
        first = lambda d: d['events'][0]
        self.reject(c(lambda d: d.update(events=[])), 'calendar-events')       # use status empty
        self.reject(c(lambda d: d.update(events=d['events'] * 4)), 'calendar-events')
        self.reject(c(lambda d: d['events'][1].update(id='ev-dinner')), 'calendar-id')
        self.reject(c(lambda d: first(d).update(title='')), 'calendar-title')
        self.reject(c(lambda d: first(d).update(title='x' * 81)), 'calendar-title')
        self.reject(c(lambda d: first(d).update(title='Dinner‮')), 'calendar-title')   # hidden direction override
        self.reject(c(lambda d: first(d).update(title='a\tb')), 'calendar-title')
        self.reject(c(lambda d: first(d).update(who='x' * 25)), 'calendar-who')
        self.reject(c(lambda d: first(d).update(start='2026-12-06T18:00:00')), 'calendar-time')   # no offset
        self.reject(c(lambda d: first(d).update(start='2026-13-06T18:00:00-05:00')), 'calendar-time')
        self.reject(c(lambda d: first(d).update(start='2026-12-06T18:00:00+19:00')), 'calendar-time')
        self.reject(c(lambda d: first(d).update(start='2026-12-20T18:00:00-05:00', end=None)), 'calendar-window')
        self.reject(c(lambda d: first(d).update(allDay=True)), 'calendar-all-day')
        self.reject(c(lambda d: d['events'].reverse()), 'calendar-order')
        self.reject(c(lambda d: first(d).update(url='https://example.invalid')), 'unknown-field')
        self.reject(c(lambda d: d.update(timezone='America/New_York')), 'unknown-field')

    def test_calendar_across_an_offset_change(self):
        def event(ident, start, end=None, all_day=False):
            return {'id': ident, 'title': 'x', 'start': start, 'end': end, 'allDay': all_day, 'who': ''}
        # The day the clocks go back: an all-day event, and two events an hour apart in real
        # time that share the wall-clock time 01:30.
        data = {'day': '2026-11-01', 'events': [
            event('all-day', '2026-11-01T00:00:00-04:00', all_day=True),
            event('first-0130', '2026-11-01T01:30:00-04:00', '2026-11-01T01:45:00-04:00'),
            event('second-0130', '2026-11-01T01:30:00-05:00', '2026-11-01T01:45:00-05:00'),
            event('next-all-day', '2026-11-02T00:00:00-05:00', all_day=True)]}
        validate(pack({**load('calendar-ok.json'), 'data': data}))
        # Order is by instant, so listing the later 01:30 first is out of order.
        data['events'][1], data['events'][2] = data['events'][2], data['events'][1]
        self.reject({**load('calendar-ok.json'), 'data': data}, 'calendar-order')
        # An event that ends before it starts in real time, though later on the wall clock.
        crossing = {'day': '2026-11-01', 'events': [event('x', '2026-11-01T01:50:00-04:00', '2026-11-01T01:10:00-05:00')]}
        validate(pack({**load('calendar-ok.json'), 'data': crossing}))       # 05:50Z to 06:10Z: fine
        backwards = {'day': '2026-11-01', 'events': [event('x', '2026-11-01T01:10:00-05:00', '2026-11-01T01:50:00-04:00')]}
        self.reject({**load('calendar-ok.json'), 'data': backwards}, 'calendar-time-order')

    def test_the_largest_allowed_topics_fit_the_byte_limit(self):
        wide = '\U0001F600'                                   # four bytes per code point in UTF-8
        cal = load('calendar-ok.json')
        cal['data']['events'] = [{'id': 'e%02d' % i + 'x' * 29, 'title': wide * 80,
                                  'start': '2026-12-06T%02d:00:00-05:00' % i, 'end': '2026-12-06T%02d:30:00-05:00' % i,
                                  'allDay': False, 'who': wide * 24} for i in range(12)]
        cal['revision'] = 2 ** 53 - 1
        self.assertLessEqual(len(pack(cal)), MAX_BYTES)
        validate(pack(cal))
        wx = load('weather-ok.json')
        start = datetime(2026, 12, 6, 18, tzinfo=timezone(timedelta(hours=-5)))
        wx['data']['location'] = wide * 40
        wx['data']['hourly'] = [{'at': (start + timedelta(hours=h)).isoformat(), 'temp': -90, 'condition': 'partly-cloudy'} for h in range(12)]
        wx['data']['daily'] = [{'date': '2026-12-%02d' % d, 'high': 140, 'low': -90, 'condition': 'thunderstorm'} for d in range(7, 12)]
        self.assertLessEqual(len(pack(wx)), MAX_BYTES)
        validate(pack(wx))


class BundleTests(unittest.TestCase):
    def test_a_good_bundle(self):
        result = validate_bundle(raw('bundle-ok.json'))
        self.assertEqual([(name, code) for name, _, code in result], [('weather', None), ('calendar', None)])

    def test_one_bad_topic_does_not_block_the_others(self):
        bundle = load('bundle-ok.json')
        bundle['topics'][0]['data']['units'] = 'K'
        result = validate_bundle(pack(bundle))
        self.assertEqual([(name, code) for name, _, code in result], [('weather', 'weather-units'), ('calendar', None)])
        self.assertIsNone(result[0][1])

    def test_frame_rules(self):
        bundle = load('bundle-ok.json')
        self.assertEqual(code_of(lambda: validate_bundle(pack({**bundle, 'version': 2}))), 'unknown-version')
        self.assertEqual(code_of(lambda: validate_bundle(pack({**bundle, 'extra': 1}))), 'unknown-field')
        self.assertEqual(code_of(lambda: validate_bundle(pack({**bundle, 'topics': {}}))), 'too-many-topics')
        self.assertEqual(code_of(lambda: validate_bundle(pack({**bundle, 'topics': bundle['topics'] * 5}))), 'too-many-topics')
        self.assertEqual(code_of(lambda: validate_bundle(pack(bundle) + b' ' * MAX_BUNDLE_BYTES)), 'too-large')
        repeated = validate_bundle(pack({**bundle, 'topics': [bundle['topics'][0], bundle['topics'][0]]}))
        self.assertEqual([code for _, _, code in repeated], [None, 'duplicate-topic'])
        odd = validate_bundle(pack({**bundle, 'topics': [7, [], {'topic': []}]}))
        self.assertEqual([code for _, _, code in odd], ['not-an-object', 'not-an-object', 'unknown-topic'])


class ReceiverTests(unittest.TestCase):
    def take(self, record, obj, now=NOW, clock_valid=True, mono=1000.0):
        return apply(record, obj if isinstance(obj, bytes) else pack(obj), now, clock_valid, mono)

    def test_sequence_only_moves_forward(self):
        base = load('weather-ok.json')
        record, result = self.take(new_record(), {**base, 'revision': 5})
        self.assertTrue(result['applied'])
        same, result = self.take(record, {**base, 'revision': 5})
        self.assertIs(same, record)
        self.assertEqual(result, {'applied': False, 'code': 'stale-revision'})
        record, result = self.take(record, {**base, 'revision': 9})
        self.assertTrue(result['applied'])
        # A late envelope from before, or from an earlier publisher instance, changes nothing.
        late, result = self.take(record, {**base, 'revision': 7, 'data': {**base['data'], 'location': 'Old'}})
        self.assertIs(late, record)
        self.assertEqual(result['code'], 'stale-revision')
        self.assertEqual(record['last_good']['envelope']['data']['location'], 'Home')
        # There is no in-band reset: nothing an envelope says lets a low revision back in.
        reset, result = self.take(record, {**base, 'revision': 1})
        self.assertIs(reset, record)

    def test_a_rejected_envelope_never_touches_the_record(self):
        record, _ = self.take(new_record(), raw('weather-ok.json'))
        snapshot = copy.deepcopy(record)
        for bad in (raw('weather-invalid-time-future.json'), raw('weather-invalid-time-format.json'), b'{"topic":',
                    pack({**load('weather-ok.json'), 'revision': 99, 'version': 2})):
            after, result = self.take(record, bad)
            self.assertIs(after, record)
            self.assertFalse(result['applied'])
        self.assertEqual(record, snapshot)
        # The existing content is still fresh: a rejected future envelope is a diagnostic only.
        self.assertEqual(freshness(record, NOW, True, 1000.0)['state'], 'fresh')

    def test_unavailable_moves_the_sequence_but_keeps_the_content(self):
        record, _ = self.take(new_record(), raw('weather-ok.json'))
        record, result = self.take(record, raw('weather-unavailable.json'))
        self.assertTrue(result['applied'])
        self.assertEqual((record['revision'], record['status']), (18, 'unavailable'))
        self.assertEqual(record['last_good']['revision'], 17)
        self.assertEqual(freshness(record, NOW, True, 1000.0)['reason'], 'publisher-unavailable')
        self.assertEqual(freshness(record, NOW, True, 1000.0)['state'], 'stale')
        # Unavailable with nothing ever good is missing, not an empty calendar.
        alone, _ = self.take(new_record(), raw('calendar-unavailable.json'))
        self.assertEqual(freshness(alone, NOW, True, 1000.0)['state'], 'missing')
        empty, _ = self.take(new_record(), raw('calendar-empty.json'))
        self.assertEqual(freshness(empty, NOW, True, 1000.0)['state'], 'fresh')     # "nothing today" is current
        self.assertEqual(freshness(new_record(), NOW, True, 1000.0)['reason'], 'never-received')


class FreshnessTests(unittest.TestCase):
    def received(self, name, now=NOW, clock_valid=True, mono=1000.0):
        record, result = apply(new_record(), raw(name), now, clock_valid, mono)
        self.assertTrue(result['applied'], result)
        return record

    def test_age_has_two_parts(self):
        record = self.received('weather-ok.json')                 # fetched 120 s before receipt
        view = freshness(record, NOW, True, 1000.0)
        self.assertEqual((view['state'], view['sourceAgeSeconds'], view['receivedAgeSeconds']), ('fresh', 120.0, 0.0))
        later = freshness(record, NOW + timedelta(seconds=600), True, 1600.0)
        self.assertEqual((later['sourceAgeSeconds'], later['receivedAgeSeconds']), (720.0, 600.0))
        self.assertEqual(freshness(record, NOW, True, 1000.0 + 3600)['reason'], 'expired')

    def test_receiving_old_content_does_not_make_it_new(self):
        record = self.received('weather-stale.json')              # fetched 3 h 42 min before receipt
        view = freshness(record, NOW, True, 1000.0)
        self.assertEqual((view['state'], view['reason'], view['receivedAgeSeconds']), ('stale', 'expired', 0.0))
        # The same revision arriving again restarts nothing.
        again, result = apply(record, raw('weather-stale.json'), NOW + timedelta(hours=1), True, 4600.0)
        self.assertIs(again, record)
        self.assertEqual(freshness(record, NOW + timedelta(hours=1), True, 4600.0)['receivedAgeSeconds'], 3600.0)

    def test_a_wall_clock_jump_cannot_make_content_younger(self):
        record = self.received('weather-ok.json')
        # Two hours pass on the monotonic clock while the wall clock is set back a day.
        view = freshness(record, NOW - timedelta(days=1), True, 1000.0 + 7200)
        self.assertEqual((view['state'], view['reason'], view['sourceAgeSeconds']), ('stale', 'expired', 7320.0))

    def test_after_a_restart_age_comes_from_a_trusted_clock_or_not_at_all(self):
        record = self.received('weather-ok.json')
        ok = freshness(record, NOW + timedelta(seconds=300), True, 5.0, same_boot=False)
        self.assertEqual((ok['state'], ok['sourceAgeSeconds'], ok['receivedAgeSeconds']), ('fresh', 420.0, None))
        unknown = freshness(record, EARLY, False, 5.0, same_boot=False)
        self.assertEqual((unknown['state'], unknown['reason'], unknown['sourceAgeSeconds']), ('stale', 'clock-unset', None))
        rolled_back = freshness(record, NOW - timedelta(days=2), True, 5.0, same_boot=False)
        self.assertEqual((rolled_back['state'], rolled_back['reason']), ('stale', 'invalid-time'))

    def test_content_taken_in_with_an_unknown_clock_is_stale_until_a_clock_is_trusted(self):
        record = self.received('weather-ok.json', now=EARLY, clock_valid=False)
        self.assertEqual(freshness(record, EARLY, False, 1000.0)['reason'], 'clock-unset')
        self.assertEqual(freshness(record, EARLY, False, 1000.0 + 86400)['reason'], 'clock-unset')
        self.assertEqual(freshness(record, NOW, True, 1060.0)['state'], 'fresh')
        # Taken in blind, then found to be stamped ahead of the real time: not fresh.
        future = self.received('weather-invalid-time-future.json', now=EARLY, clock_valid=False)
        self.assertEqual(freshness(future, NOW, True, 1060.0)['reason'], 'invalid-time')


if __name__ == '__main__':
    unittest.main()
