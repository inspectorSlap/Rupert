"""The link helper (tv/helper/main.js) run under Node against the gateway's own code, and its
build script (tv/helper/build.py).

The helper and the gateway are checked against each other: jobs are signed by
gateway/tv_titles.py and verified by main.js; main.js's reports are verified by
gateway/tv_titles.py; the launch main.js builds from a row and an id is compared with what
gateway/tv_launch.py builds from the same row. Without Node on PATH the JavaScript tests are
skipped (and say so); the build tests always run.

Run: python3 -m unittest test_helper (from this directory)
"""
import copy, hashlib, hmac, json, os, shutil, stat, subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / 'gateway'))
sys.path.insert(0, str(HERE))
import build as builder  # noqa: E402
import tv_launch  # noqa: E402
import tv_titles  # noqa: E402

NODE = shutil.which('node')
FAMILY = 'samsung-tizen-2024'
KEY = '5a' * 32
NONCE = '0102030405060708090a0b0c0d0e0f10'            # the harness's random bytes are 1, 2, 3, …
JOB = 'ab' * 16
UUID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
MACHINE = '0123456789abcdef0123456789abcdef01234567'
PLEX = 'https://watch.plex.tv/movie/an-example-film-1968?catalog=1&utm_content=5d77683585719b001f3a3946&utm_medium=deeplink&utm_source=justWatch-v2-catalog&autoplay=1'
IDS = {'prime': 'amzn1.dv.gti.' + UUID, 'youtube': 'wJogk28uCAw', 'hulu': UUID, 'hbo': UUID, 'netflix': '80057281', 'plex': PLEX,
       'disney': 'entity-' + UUID, 'plex-library': MACHINE + '/48213'}
TABLE = tv_launch.load()
CONFIG = {'gateway': 'http://192.0.2.7:9451', 'key': KEY, 'table': TABLE.for_helper(FAMILY)}


def signed(row='hulu', ident=UUID, nonce=NONCE, job=JOB, tag=None, key=KEY):
    tag = TABLE.tag_for(FAMILY) if tag is None else tag
    return {'job': job, 'row': row, 'id': ident, 'n': nonce, 'tag': tag,
            'mac': tv_titles.job_mac(bytes.fromhex(key), job, row, ident, nonce, tag)}


def node(cases):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'cases.json'
        path.write_text(json.dumps(dict({'config': CONFIG, 'digests': [], 'refusals': [], 'builds': [], 'runs': []}, **cases)))
        done = subprocess.run([NODE, str(HERE / 'harness.js'), str(path)], capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise AssertionError('harness.js failed: ' + done.stderr[-2000:])
    return json.loads(done.stdout)


@unittest.skipIf(NODE is None, 'Node is not installed: main.js is not run here')
class TheHelperUnderNode(unittest.TestCase):
    def test_its_sha256_and_hmac_are_the_standard_ones(self):
        cases = [{'key': '00' * 32, 'message': ''}, {'key': KEY, 'message': 'abc'}, {'key': 'ff' * 100, 'message': 'x' * 200},
                 {'key': '0b' * 20, 'message': 'Hi There'}, {'key': KEY, 'message': 'a' * 55}, {'key': KEY, 'message': 'a' * 56},
                 {'key': KEY, 'message': 'a' * 63}, {'key': KEY, 'message': 'a' * 64}, {'key': KEY, 'message': 'a' * 65},
                 {'key': KEY, 'message': 'Amélie 🎬 line\nline'}, {'key': '01', 'message': 'short key'}]
        got = node({'digests': cases})['digests']
        for case, result in zip(cases, got):
            message = case['message'].encode('utf-8')
            self.assertEqual(result['sha256'], hashlib.sha256(message).hexdigest(), case)
            self.assertEqual(result['hmac'], hmac.new(bytes.fromhex(case['key']), message, hashlib.sha256).hexdigest(), case)

    def test_it_takes_a_job_the_gateway_signed_for_every_row(self):
        cases = [{'job': signed(row, ident), 'nonce': NONCE, 'age': 1500} for row, ident in IDS.items()]
        self.assertEqual(node({'refusals': cases})['refusals'], [None] * len(IDS))

    def test_it_builds_from_its_row_exactly_what_the_gateway_builds(self):
        got = node({'builds': [{'row': row, 'id': ident} for row, ident in IDS.items()]})['builds']
        for (row, ident), built in zip(IDS.items(), got):
            mine = TABLE.rows[row]
            self.assertEqual(built, {'target': mine.target, 'operation': mine.operation,
                                     'data': [{'key': k, 'value': v} for k, v in mine.fill(ident)]}, row)

    def test_what_it_refuses_and_why(self):
        good = signed()
        other_table = copy.deepcopy(CONFIG)
        other_table['table']['tag'] = '0' * 16
        fewer = copy.deepcopy(CONFIG)
        del fewer['table']['rows']['netflix']
        cases = [
            ('mac', {'job': dict(good, mac='0' * 64)}),
            ('mac', {'job': signed(key='00' * 32)}),                               # signed with another TV's key
            ('mac', {'job': dict(good, id='11111111-2222-4333-8444-555555555555')}),  # an id the signature does not cover
            ('mac', {'job': dict(good, row='hbo')}),                               # the same id for another app
            ('mac', {'job': dict(good, job='cd' * 16)}),
            ('nonce', {'job': signed(nonce='ff' * 16)}),                           # a job made for another asking: a replay
            ('nonce', {'job': good, 'nonce': 'ee' * 16}),
            ('stale', {'job': good, 'age': 10001}),
            ('stale', {'job': good, 'age': -1}),
            (None, {'job': good, 'age': 10000}),
            ('table', {'job': signed(tag='0' * 16)}),                              # the gateway's table is not this helper's
            ('table', {'job': good, 'config': other_table}),
            ('row', {'job': signed('netflix', '80057281'), 'config': fewer}),      # a row this build does not carry
            ('row', {'job': signed('constructor', UUID)}),                         # not a row: a name every object has
            ('shape', {'job': signed('toString', UUID)}),                          # a row's key is lower case: not even a row's shape
            ('id', {'job': signed('netflix', UUID)}),                              # an id of another kind
            ('id', {'job': signed('hulu', UUID + '","x":"')}),
            ('id', {'job': signed('hulu', UUID + '\n')}),
            ('id', {'job': signed('hulu', UUID.upper())}),
            ('id', {'job': signed('plex', PLEX.replace('&autoplay=1', ''))}),
            ('shape', {'job': dict(good, app='org.tizen.netflix-app')}),           # a job cannot name an app
            ('shape', {'job': dict(good, operation='http://tizen.org/appcontrol/operation/view')}),
            ('shape', {'job': dict(good, data=[{'key': 'PAYLOAD', 'value': 'x'}])}),
            ('shape', {'job': {k: v for k, v in good.items() if k != 'tag'}}),
            ('shape', {'job': dict(good, id=7)}),
            ('shape', {'job': dict(good, row='Hulu')}),
            ('shape', {'job': None}), ('shape', {'job': 'launch'}), ('shape', {'job': []}),
        ]
        got = node({'refusals': [dict({'nonce': NONCE, 'age': 1500}, **case) for _, case in cases]})['refusals']
        self.assertEqual(got, [why for why, _ in cases])

    def run_one(self, **case):
        return node({'runs': [dict({'answer': json.dumps(signed()), 'launch': 'ok', 'delay': 1200}, **case)]})['runs'][0]

    def check_report(self, body, outcome, detail=''):
        self.assertEqual(sorted(body), ['detail', 'job', 'mac', 'outcome'])
        self.assertEqual((body['job'], body['outcome'], body['detail']), (JOB, outcome, detail))
        self.assertEqual(body['mac'], tv_titles.report_mac(bytes.fromhex(KEY), JOB, outcome, detail))

    def test_one_run_asks_once_launches_once_reports_and_leaves(self):
        result = self.run_one()
        self.assertEqual(result['asked'], ['GET http://192.0.2.7:9451/v1/job?n=' + NONCE, 'POST http://192.0.2.7:9451/v1/report'])
        row = TABLE.rows['hulu']
        self.assertEqual(result['launched'], [{'target': 'LBUAQX1exg.Hulu', 'operation': row.operation, 'uri': None, 'mime': None, 'category': None,
                                               'data': [{'key': k, 'value': [v]} for k, v in row.fill(UUID)], 'extra': 4}])
        self.check_report(result['reports'][0]['body'], 'launched')
        self.assertEqual(result['reports'][0]['type'], 'text/plain')        # one request, no preflight (main.js report())
        self.assertEqual(result['exitsBeforeDeadline'], 1)           # it left as soon as it had reported
        self.assertEqual(result['exits'], 1)                         # and the deadline then finds it gone
        self.assertEqual(result['timers'], [5000])

    def test_the_gateways_channel_takes_its_report(self):
        import asyncio

        async def exchange():
            channel = tv_titles.Channel(bytes.fromhex(KEY), TABLE.tag_for(FAMILY))
            channel.arm('netflix', '80057281')
            job = channel.collect(NONCE)
            result = node({'runs': [{'answer': json.dumps(job), 'launch': 'ok', 'delay': 900}]})['runs'][0]
            taken = channel.report(result['reports'][0]['body'])
            return result, taken, await channel.reported(0.1)
        result, taken, outcome = asyncio.run(exchange())
        self.assertTrue(taken)
        self.assertEqual(outcome, 'launched')
        self.assertEqual(result['launched'][0]['target'], 'org.tizen.netflix-app')
        self.assertEqual([d['key'] for d in result['launched'][0]['data']], ['action_play_url', 'NETFLIX_SOURCE_TYPE'])
        self.assertEqual(result['launched'][0]['operation'], 'http://tizen.org/appcontrol/operation/default')

    def test_nothing_to_open_and_it_leaves_at_once(self):
        for answer in ('{"idle": true}', 'not json', 'null', ''):
            result = self.run_one(answer=answer)
            self.assertEqual((result['launched'], result['reports'], result['exits']), ([], [], 1), answer)
            self.assertEqual(len(result['asked']), 1)
        result = self.run_one(answer=None)                           # the gateway is not reached
        self.assertEqual((result['launched'], result['reports'], result['exits'], result['shown']), ([], [], 1, ['gateway not reached']))

    def test_a_job_it_refuses_launches_nothing_and_says_why(self):
        for why, job, delay in (('mac', dict(signed(), mac='1' * 64), 1200), ('stale', signed(), 10500), ('id', signed('netflix', UUID), 1200),
                                ('table', signed(tag='1' * 16), 1200), ('nonce', signed(nonce='ff' * 16), 1200)):
            result = self.run_one(answer=json.dumps(job), delay=delay)
            self.assertEqual(result['launched'], [], why)
            self.check_report(result['reports'][0]['body'], 'refused', why)
            self.assertEqual(result['exits'], 1)
        # Something that is not even shaped like a job gets no report at all.
        result = self.run_one(answer=json.dumps({'app': 'org.tizen.netflix-app', 'operation': 'x', 'data': []}))
        self.assertEqual((result['launched'], result['reports'], result['exits']), ([], [], 1))

    def test_an_error_from_the_launch_is_reported_once_and_nothing_is_tried_again(self):
        result = self.run_one(launch='error')
        self.assertEqual(len(result['launched']), 1)
        self.check_report(result['reports'][0]['body'], 'error', 'notfounderror')
        self.assertEqual(len(result['reports']), 1)
        self.assertEqual(result['exits'], 1)
        result = self.run_one(launch='throw')
        self.assertEqual(result['launched'], [])
        self.check_report(result['reports'][0]['body'], 'error', 'threw')

    def test_a_build_that_is_not_set_up_asks_nothing(self):
        for config in (None, {}, {'gateway': 'http://192.0.2.7:9451', 'key': 'KEY-NOT-IN-GIT', 'table': CONFIG['table']},
                       {'gateway': 'http://192.0.2.7:9451', 'key': KEY}):
            result = self.run_one(config=config)
            self.assertEqual((result['asked'], result['launched'], result['exits'], result['shown']), ([], [], 1, ['not set up']))

    def test_the_file_in_git_carries_no_key_no_address_and_no_other_abilities(self):
        source = (HERE / 'main.js').read_text()
        for absent in ('getAppsInfo', 'getAppMetaData', 'getAppInfo', 'eval(', 'Function(', 'localStorage', 'setInterval', 'WebSocket', 'importScripts'):
            self.assertNotIn(absent, source)
        self.assertNotRegex(source, r'[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}')
        self.assertNotRegex(source, r'[0-9a-f]{64}')
        self.assertEqual(source.count('launchAppControl'), 1)


class TheManifest(unittest.TestCase):
    def test_only_the_privileges_it_needs_and_one_origin(self):
        manifest = (HERE / 'config.xml').read_text()
        self.assertEqual(sorted(__import__('re').findall(r'privilege name="([^"]+)"', manifest)),
                         ['http://tizen.org/privilege/application.launch', 'http://tizen.org/privilege/internet'])
        self.assertIn('<tizen:application id="RupLink001.deeplinkhelper"', manifest)
        self.assertEqual(TABLE.helper, 'RupLink001.deeplinkhelper')
        self.assertIn('<access origin="GATEWAY-ORIGIN" subdomains="false"/>', manifest)
        self.assertNotIn('origin="*"', manifest)

    def test_the_page_loads_the_configuration_then_the_helper(self):
        page = (HERE / 'index.html').read_text()
        self.assertLess(page.index('src="config.js"'), page.index('src="main.js"'))
        self.assertNotIn('http', page)


class Building(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.key = self.dir / 'helper.key'
        builder.new_key(self.key)

    def tearDown(self):
        self.tmp.cleanup()

    def build(self, **change):
        args = dict({'gateway': 'http://192.0.2.7:9451', 'key_file': str(self.key), 'family': FAMILY, 'out': str(self.dir / 'build')}, **change)
        return builder.build(**args)

    def test_a_new_key_is_owner_only_random_and_never_overwritten(self):
        self.assertEqual(stat.S_IMODE(os.stat(self.key).st_mode), 0o600)
        first = self.key.read_text()
        self.assertRegex(first, r'^[0-9a-f]{64}\n$')
        with self.assertRaises(builder.Refused):
            builder.new_key(self.key)
        self.assertEqual(self.key.read_text(), first)
        builder.new_key(self.dir / 'other.key')
        self.assertNotEqual((self.dir / 'other.key').read_text(), first)

    def test_the_build_copy(self):
        tag, rows = self.build()
        self.assertEqual((tag, rows), (TABLE.tag_for(FAMILY), sorted(TABLE.rows)))
        out = self.dir / 'build'
        self.assertEqual(sorted(p.name for p in out.iterdir()), ['config.js', 'config.xml', 'index.html', 'main.js'])
        self.assertEqual((out / 'main.js').read_bytes(), (HERE / 'main.js').read_bytes())      # the tested bytes are the installed bytes
        self.assertEqual(stat.S_IMODE(os.stat(out / 'config.js').st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(out).st_mode), 0o700)
        text = (out / 'config.js').read_text()
        config = json.loads(text[text.index('{'):text.rindex('}') + 1])
        self.assertEqual(config, {'gateway': 'http://192.0.2.7:9451', 'key': self.key.read_text().strip(), 'table': TABLE.for_helper(FAMILY)})
        manifest = (out / 'config.xml').read_text()
        self.assertIn('<access origin="http://192.0.2.7:9451" subdomains="false"/>', manifest)
        self.assertNotIn('GATEWAY-ORIGIN', manifest)

    @unittest.skipIf(NODE is None, 'Node is not installed')
    def test_the_configuration_it_writes_is_one_the_helper_runs_with(self):
        self.build()
        key = self.key.read_text().strip()
        script = ('var fs=require("fs");eval(fs.readFileSync(process.argv[1],"utf8")+";globalThis.C=RUPERT_HELPER_CONFIG");'
                  'process.stdout.write(JSON.stringify(globalThis.C))')
        done = subprocess.run([NODE, '-e', script, str(self.dir / 'build' / 'config.js')], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        config = json.loads(done.stdout)
        self.assertEqual(config['table'], TABLE.for_helper(FAMILY))
        job = signed('netflix', '80057281', key=key)
        result = node({'config': config, 'runs': [{'answer': json.dumps(job), 'launch': 'ok', 'delay': 500}]})['runs'][0]
        self.assertEqual(result['launched'][0]['target'], 'org.tizen.netflix-app')

    def test_what_is_refused(self):
        os.chmod(self.key, 0o644)
        with self.assertRaisesRegex(builder.Refused, 'only its owner'):
            self.build()
        os.chmod(self.key, 0o600)
        for change, why in (({'gateway': 'https://192.0.2.7:9451'}, '--gateway'), ({'gateway': 'http://gateway.local:9451'}, '--gateway'),
                            ({'gateway': 'http://192.0.2.7:8080'}, '--gateway'), ({'gateway': 'http://192.0.2.7:9451/x'}, '--gateway'),
                            ({'family': 'samsung-tizen-2099'}, 'family'), ({'key_file': str(self.dir / 'missing')}, 'no key file')):
            with self.assertRaisesRegex(builder.Refused, why):
                self.build(**change)
        (self.dir / 'short.key').write_text('abcd\n')
        os.chmod(self.dir / 'short.key', 0o600)
        with self.assertRaisesRegex(builder.Refused, '64 hex'):
            self.build(key_file=str(self.dir / 'short.key'))
        self.build()
        with self.assertRaisesRegex(builder.Refused, 'exists'):
            self.build()
        self.assertFalse((self.dir / 'short').exists())

    def test_never_into_the_repository(self):
        inside = HERE / 'build-copy-test-should-never-exist'
        with self.assertRaisesRegex(builder.Refused, 'inside the repository'):
            self.build(out=str(inside))
        self.assertFalse(inside.exists())

    def test_nor_beside_this_folder_in_a_larger_repository(self):
        big = self.dir / 'big'
        (big / 'surfaces').mkdir(parents=True)
        subprocess.run(['git', 'init', '-q', str(big)], check=True)
        with mock.patch.object(builder, 'ROOT', big / 'surfaces'):
            self.assertFalse(builder.outside_git(big / 'elsewhere' / 'copy'))
            self.assertFalse(builder.outside_git(big / 'surfaces' / 'copy'))
            self.assertTrue(builder.outside_git(self.dir / 'copy'))
            (big / '.gitignore').write_text('/ignored/\n')
            self.assertTrue(builder.outside_git(big / 'ignored' / 'copy'))

    def test_a_family_with_no_row_builds_nothing(self):
        raw = json.loads(tv_launch.TABLE.read_text())
        raw['families']['samsung-tizen-2099'] = 'A family with nothing proven.'
        with self.assertRaisesRegex(builder.Refused, 'no row'):
            self.build(family='samsung-tizen-2099', table=tv_launch.Table(raw))
        self.assertFalse((self.dir / 'build').exists())

    def test_the_command_line_never_shows_the_key_or_the_address(self):
        out = self.dir / 'cli'
        done = subprocess.run([sys.executable, str(HERE / 'build.py'), '--gateway', 'http://192.0.2.7:9451', '--key-file', str(self.key),
                               '--family', FAMILY, '--out', str(out), '--profile', 'a-profile'], capture_output=True, text=True,
                              env=dict(os.environ, PATH='/usr/bin:/bin'))
        self.assertEqual(done.returncode, 0, done.stderr)
        shown = done.stdout + done.stderr
        self.assertNotIn(self.key.read_text().strip(), shown)
        self.assertIn('launch table ' + TABLE.tag_for(FAMILY), shown)
        self.assertIn('tizen package -t wgt -s a-profile -- ', shown)            # no Tizen CLI here: the command to run
        done = subprocess.run([sys.executable, str(HERE / 'build.py'), '--gateway', 'http://192.0.2.7:9451'], capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)

    def test_packaging_runs_the_tizen_cli_with_the_profile(self):
        self.build()
        tools = self.dir / 'bin'
        tools.mkdir()
        fake = tools / 'tizen'
        fake.write_text('#!/bin/sh\necho "$@" > "%s"\n: > "$7/RupertLinkHelper.wgt"\n' % (self.dir / 'tizen.args'))
        os.chmod(fake, 0o755)
        old = os.environ['PATH']
        os.environ['PATH'] = str(tools) + os.pathsep + old
        try:
            made = builder.package(self.dir / 'build', 'ruperthome')
        finally:
            os.environ['PATH'] = old
        self.assertEqual(made.name, 'RupertLinkHelper.wgt')
        self.assertEqual((self.dir / 'tizen.args').read_text().split(), ['package', '-t', 'wgt', '-s', 'ruperthome', '--', str(self.dir / 'build')])
        with self.assertRaises(builder.Refused):
            builder.package(self.dir / 'build', 'a profile; rm -rf x')


if __name__ == '__main__':
    unittest.main()
