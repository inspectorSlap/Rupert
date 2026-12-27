"""The reviewed launch table (gateway/tv-titles/launch-table.json, gateway/tv_launch.py): one row
per form proven on a TV with a person watching, each building exactly the launch that was
proven, and nothing built from an id that does not fit.

Run: python3 -m unittest test_tv_launch (from this directory)
"""
import copy, json, sys, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tv  # noqa: E402
import tv_launch  # noqa: E402

FAMILY = 'samsung-tizen-2024'
# A second TV's line: every row enabled, proven at its own attended test (the hbo row untapped there).
TRIAL_FAMILY = 'samsung-tizen-2022'
UUID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
MACHINE = '0123456789abcdef0123456789abcdef01234567'          # invented: never a real server's
EDEN = 'http://samsung.com/appcontrol/operation/eden_resume'
PLEX = 'https://watch.plex.tv/movie/an-example-film-1968?catalog=1&utm_content=7c22196797238a003e6b6841&utm_medium=deeplink&utm_source=justWatch-v2-catalog&autoplay=1'
# What was proven, written out by hand: row -> (target, operation,
# a good id, the data items the helper must pass).
PROVEN = {
    'prime': ('org.tizen.primevideo', EDEN, 'amzn1.dv.gti.' + UUID,
              [('PAYLOAD', '{"values":"amzn1.dv.gti.%s"}' % UUID)]),
    'youtube': ('9Ur5IzDKqV.TizenYouTube', EDEN, 'wJogk59uCAw',
                [('PAYLOAD', '{"values":"#?v=wJogk59uCAw"}')]),
    'hulu': ('LBUAQX1exg.Hulu', EDEN, UUID,
             [('PAYLOAD', '{"values":"{ \\"contentId\\":\\"%s\\", \\"autoplay\\":\\"true\\",\\"source\\":\\"search\\"}"}' % UUID)]),
    'hbo': ('5b8c3eb16b.BeamCTVDev', EDEN, UUID,
            [('PAYLOAD', '{"values":"id=%s,type=show"}' % UUID)]),
    'netflix': ('org.tizen.netflix-app', 'http://tizen.org/appcontrol/operation/default', '90072593',
                [('action_play_url', 'm=90072593&trackId=15539201&showMovieInfoOnly=false'), ('NETFLIX_SOURCE_TYPE', '4')]),
    'plex': ('kIciSQlYEM.plex', EDEN, PLEX,
             [('PAYLOAD', '{"values":"{\\"assetId\\":\\"%s\\"}"}' % PLEX)]),
    'disney': ('MCmYXNxgcu.DisneyPlus', EDEN, 'entity-' + UUID,
               [('PAYLOAD', '{"values":"{\\"page\\":\\"browse\\",\\"id\\":\\"entity-%s\\"}"}' % UUID)]),
    'plex-library': ('kIciSQlYEM.plex', EDEN, MACHINE + '/48213',
                     [('PAYLOAD', '{"values":"{\\"metadataSourceUri\\":\\"server://%s/com.plexapp.plugins.library/library/metadata/48213\\",\\"context\\":\\"deeplink\\"}"}' % MACHINE)]),
}
# Rows on trial: in the table for an attended test, written out the same way. Each moves to
# PROVEN, or out of the table, after it (hbo-video passed; its row waits for the next table change).
TRIAL = {
    'hbo-video': ('5b8c3eb16b.BeamCTVDev', EDEN, UUID,
                  [('PAYLOAD', '{"values":"id=%s,type=video"}' % UUID)]),
}
ROWS = dict(PROVEN, **TRIAL)
STOPPED_FIRST = {'netflix': 'Netflix', 'hbo': 'HBO Max', 'hbo-video': 'HBO Max', 'plex-library': 'Plex'}
HOSTILE = ['', ' ', 'x"y', 'x\\y', 'x\ny', 'x y', '%ID%', '%1%', 'x%22y', '"},"values":"', "x'y", 'x\x00y', 'x;y', 'x<y', 'ｘ', 'a' * 401]


class TheTable(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.table = tv_launch.load()
        cls.raw = json.loads(tv_launch.TABLE.read_text(encoding='utf-8'))

    def test_one_row_per_proven_form_or_trial_and_no_other(self):
        self.assertEqual(sorted(self.table.rows), sorted(ROWS))
        self.assertEqual(self.table.helper, 'RupLink001.deeplinkhelper')
        self.assertEqual(self.table.families, (FAMILY, TRIAL_FAMILY))

    def test_each_row_builds_exactly_the_launch_that_was_proven(self):
        for key, (target, operation, ident, data) in ROWS.items():
            row = self.table.row(key, FAMILY)
            self.assertIsNotNone(row, key)
            self.assertEqual((row.target, row.operation), (target, operation), key)
            self.assertEqual(row.fill(ident), data, key)

    def test_every_payload_is_json_that_carries_the_id_as_one_string(self):
        for key, (_, _, ident, _) in ROWS.items():
            for name, value in self.table.rows[key].fill(ident):
                if name != 'PAYLOAD':
                    continue
                outer = json.loads(value)
                self.assertEqual(list(outer), ['values'], key)
                self.assertIsInstance(outer['values'], str, key)

    def test_netflix_has_no_payload_item(self):
        self.assertEqual([k for k, _ in self.table.rows['netflix'].data], ['action_play_url', 'NETFLIX_SOURCE_TYPE'])
        for key in ROWS:
            if key != 'netflix':
                self.assertEqual([k for k, _ in self.table.rows[key].data], ['PAYLOAD'], key)

    def test_the_rows_that_were_proven_from_a_stopped_app_stop_it_first(self):
        for key, row in self.table.rows.items():
            if key in STOPPED_FIRST:
                self.assertEqual(row.stop_first, {'how': 'dial-delete', 'name': STOPPED_FIRST[key], 'settle_ms': 3000}, key)
            else:
                self.assertIsNone(row.stop_first, key)

    def test_every_row_names_the_record_of_its_attended_test(self):
        for row in self.raw['rows']:
            self.assertEqual(row['proven']['date'], '2026-12-12' if row['row'] in TRIAL else '2026-12-10', row['row'])
            if (HERE.parent / 'docs').is_dir():     # not in the bundle's build container
                self.assertTrue((HERE.parent / row['proven']['record']).is_file(), row['row'])
            self.assertEqual(row['enabled_for'], [FAMILY, TRIAL_FAMILY], row['row'])
            self.assertIn(row['then'], ('plays', 'opens-title', 'asks-profile', 'may-sign-in'))

    def test_every_app_is_one_of_the_gateways_app_keys(self):
        for row in self.table.rows.values():
            self.assertIn(row.app, tv.APPS, row.key)
        self.assertEqual({row.app for row in self.table.rows.values()}, set(tv.APPS))

    def test_nothing_is_built_from_an_id_that_does_not_fit(self):
        for key, row in self.table.rows.items():
            for bad in HOSTILE:
                self.assertFalse(row.accepts(bad), (key, bad))
                with self.assertRaises(ValueError):
                    row.fill(bad)
            good = ROWS[key][2]
            for bad in (good + 'x', 'x' + good, good + '!', good + '"', good + '&x', good + '\n'):
                self.assertFalse(row.accepts(bad), (key, bad))
            self.assertFalse(row.accepts(None), key)
            self.assertFalse(row.accepts(90072593), key)

    def test_an_id_of_one_service_is_not_an_id_of_another(self):
        # Hulu and HBO Max both take a uuid: the row, never the id, says which app. Every other
        # pair of rows refuses each other's ids.
        same = {frozenset(('hulu', 'hbo')), frozenset(('hulu', 'hbo-video')), frozenset(('hbo', 'hbo-video'))}
        for a in ROWS:
            for b in ROWS:
                if a != b and frozenset((a, b)) not in same:
                    self.assertFalse(self.table.rows[a].accepts(ROWS[b][2]), (a, b))

    def test_particular_ids(self):
        rows = self.table.rows
        self.assertFalse(rows['netflix'].accepts('m=90072593'))
        self.assertFalse(rows['netflix'].accepts('90072593&trackId=1'))
        self.assertFalse(rows['hbo'].accepts('id=%s,type=video' % UUID))
        self.assertFalse(rows['hbo-video'].accepts('id=%s,type=show' % UUID))
        self.assertFalse(rows['disney'].accepts(UUID))                       # a bare id only opened the app
        self.assertFalse(rows['prime'].accepts(UUID))
        self.assertFalse(rows['plex'].accepts(PLEX.replace('&autoplay=1', '')))
        self.assertFalse(rows['plex'].accepts(PLEX.replace('watch.plex.tv', 'watch.plex.tv.example')))
        self.assertFalse(rows['plex'].accepts(PLEX.replace('https://', 'http://')))
        self.assertFalse(rows['plex'].accepts('server://%s/com.plexapp.plugins.library/library/metadata/1' % MACHINE))
        self.assertTrue(rows['plex'].accepts(PLEX.replace('/movie/an-example-film-1968', '/show/an-example/season/1/episode/1')))
        self.assertFalse(rows['plex-library'].accepts(MACHINE[:-1] + '/48213'))
        self.assertFalse(rows['plex-library'].accepts(MACHINE + '/'))
        self.assertFalse(rows['plex-library'].accepts(MACHINE + '/48213/children'))
        self.assertFalse(rows['plex-library'].accepts(MACHINE.upper() + '/48213'))

    def test_a_row_is_used_only_for_a_family_it_is_enabled_for(self):
        self.assertIsNone(self.table.row('netflix', 'samsung-tizen-2099'))
        self.assertIsNone(self.table.row('no-such-row', FAMILY))
        self.assertEqual(self.table.enabled('samsung-tizen-2099'), [])
        off = copy.deepcopy(self.raw)
        off['rows'][0]['enabled_for'] = []
        table = tv_launch.Table(off)
        self.assertIsNone(table.row(off['rows'][0]['row'], FAMILY))
        self.assertNotIn(off['rows'][0]['row'], table.for_helper(FAMILY)['rows'])

    def test_what_a_helper_carries(self):
        carried = self.table.for_helper(FAMILY)
        self.assertEqual(carried['tag'], self.table.tag_for(FAMILY))
        self.assertEqual(sorted(carried['rows']), sorted(ROWS))
        for key, row in carried['rows'].items():
            self.assertEqual(sorted(row), ['data', 'operation', 'pattern', 'target'], key)
        self.assertEqual(self.table.for_helper('samsung-tizen-2099')['rows'], {})

    def test_the_tag_names_the_rows_not_the_spacing(self):
        again = tv_launch.Table(json.loads(json.dumps(self.raw, indent=4)))
        self.assertEqual(again.tag_for(FAMILY), self.table.tag_for(FAMILY))
        self.assertRegex(self.table.tag_for(FAMILY), '^[0-9a-f]{16}$')
        changed = copy.deepcopy(self.raw)
        changed['rows'][0]['data'][0]['value'] += ' '
        self.assertNotEqual(tv_launch.Table(changed).tag_for(FAMILY), self.table.tag_for(FAMILY))

    def test_a_tag_names_only_its_own_familys_part(self):
        # Rows tried or enabled for another family's TV leave this family's tag, and so the
        # helper installed on its TV, as they were; a change to one of its own rows does not.
        other = 'samsung-tizen-2099'
        changed = copy.deepcopy(self.raw)
        changed['families'][other] = 'another line of TVs'
        for row in changed['rows']:
            row['enabled_for'] = sorted(set(row['enabled_for']) | {other})
        extra = copy.deepcopy(changed['rows'][0])
        extra.update(row='prime-other', enabled_for=[other])
        changed['rows'].append(extra)
        table = tv_launch.Table(changed)
        self.assertEqual(table.tag_for(FAMILY), self.table.tag_for(FAMILY))
        self.assertNotEqual(table.tag_for(other), table.tag_for(FAMILY))
        self.assertIn('prime-other', table.for_helper(other)['rows'])
        self.assertNotIn('prime-other', table.for_helper(FAMILY)['rows'])
        changed['rows'][0]['data'][0]['value'] += ' '
        self.assertNotEqual(tv_launch.Table(changed).tag_for(FAMILY), self.table.tag_for(FAMILY))


class TablesThatAreRefused(unittest.TestCase):
    def setUp(self):
        self.raw = json.loads(tv_launch.TABLE.read_text(encoding='utf-8'))

    def refused(self, change):
        data = copy.deepcopy(self.raw)
        change(data)
        with self.assertRaises(ValueError):
            tv_launch.Table(data)

    def test_shapes(self):
        self.refused(lambda t: t['rows'][0].update(operation='http://tizen.org/appcontrol/operation/view'))
        self.refused(lambda t: t['rows'][0].update(target='not an app id'))
        self.refused(lambda t: t['rows'][0].update(app='app_other'))
        self.refused(lambda t: t['rows'][0].pop('proven'))
        self.refused(lambda t: t['rows'][0].update(enabled_for=['a-family-not-named']))
        self.refused(lambda t: t['rows'].append(copy.deepcopy(t['rows'][0])))
        self.refused(lambda t: t['rows'][0].update(extra=1))
        self.refused(lambda t: t.update(rows=[]))
        self.refused(lambda t: t['rows'][0].update(stop_first={'how': 'kill', 'name': 'Netflix', 'settle_ms': 0}))
        self.refused(lambda t: t['rows'][0].update(stop_first={'how': 'dial-delete', 'name': '../x', 'settle_ms': 0}))

    def test_slots_and_patterns(self):
        self.refused(lambda t: t['rows'][0]['data'][0].update(value='no slot'))
        self.refused(lambda t: t['rows'][0]['data'][0].update(value='%2%'))
        self.refused(lambda t: t['rows'][0]['data'][0].update(value='%ID% and 50%'))
        self.refused(lambda t: t['rows'][0]['id'].update(pattern='('))
        self.refused(lambda t: t['rows'][0]['id'].update(pattern='(?P<name>x)'))

    def test_the_file(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'table.json'
            path.write_text('{"version": 1, "version": 1}')
            with self.assertRaises(ValueError):
                tv_launch.load(path)
            path.write_text('not json')
            with self.assertRaises(ValueError):
                tv_launch.load(path)
            path.write_text(json.dumps(self.raw) + ' ' * 40000)
            with self.assertRaises(ValueError):
                tv_launch.load(path)
            path.write_text(json.dumps(self.raw))
            self.assertEqual(tv_launch.load(path).tag_for(FAMILY), tv_launch.load().tag_for(FAMILY))


if __name__ == '__main__':
    unittest.main()
