"""The generated files are up to date, stand alone, and say what the schemas say."""
import io, json, re, shutil, subprocess, sys, tempfile, unittest
from contextlib import redirect_stderr
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import known  # noqa: E402

ROOT = known.ROOT
GENERATED = ROOT / 'protocol' / 'schemas' / 'generated'
generate = known.generate
pv = known.protocol_validators


class Generator(unittest.TestCase):
    def test_the_generated_files_are_up_to_date(self):
        with redirect_stderr(io.StringIO()) as err:
            status = generate.main(['--check'])
        self.assertEqual(status, 0, 'run python3 tools/codegen/generate.py:\n' + err.getvalue())

    def test_every_generated_file_says_it_is_generated(self):
        paths = [p for p in list(GENERATED.iterdir()) + list((ROOT / 'protocol' / 'schemas' / 'frames').iterdir()) if p.suffix in ('.py', '.h', '.js', '.json')]
        self.assertEqual(len(paths), 3 + len(known.CONTRACTS))
        for path in paths:
            head = path.read_text(encoding='utf-8')[:400]
            self.assertIn('generate.py', head, path.name)
            self.assertTrue('do not edit' in head.lower(), path.name)

    def test_the_gateway_imports_the_generated_validators_and_nothing_else(self):
        # gateway/protocol_validators.py is a link to the generated module, never a copy that
        # could fall behind; installers copy it beside server.py by following the link.
        link = ROOT / 'gateway' / 'protocol_validators.py'
        self.assertTrue(link.is_symlink(), 'gateway/protocol_validators.py must link to the generated module')
        self.assertEqual(link.resolve(), (GENERATED / 'protocol_validators.py').resolve())
        refresh = (ROOT / 'gateway' / 'home-assistant' / 'refresh_gateway.sh').read_text(encoding='utf-8')
        self.assertIn('known="protocol_validators.py ', refresh)

    def test_the_bundle_carries_every_module_the_refresh_installer_knows(self):
        # build-bundle.sh reads the installer's list and stops without it, after half an hour of
        # tests: so read it here the same way, in a second.
        refresh = (ROOT / 'gateway/home-assistant/refresh_gateway.sh').read_text(encoding='utf-8')
        build = (ROOT / 'runtime/appliance/build-bundle.sh').read_text(encoding='utf-8')
        pattern = re.search(r'refreshed=\$\((sed -n "[^\n]*") /src/gateway/home-assistant/refresh_gateway.sh\)', build).group(1)
        read = subprocess.run(['sh', '-c', pattern], input=refresh, capture_output=True, text=True).stdout.split()
        self.assertEqual(read, re.search(r'^known="(.*)"$', refresh, re.M).group(1).split())
        code = re.search(r'gateway_code="([^"]*)"', build).group(1).split()
        self.assertEqual([f for f in read if f not in code], [])
        self.assertEqual([f for f in code if not (ROOT / 'gateway' / f).exists()], [])

    def test_the_python_validators_stand_alone(self):
        script = 'import sys; sys.path[:0]=[%r]; import protocol_validators as pv; ' \
                 'print(pv.valid("light-groups-v1", "light_set", {"v":1,"type":"light_set","event_id":"6ba7b810-9dad-11d1-80b4-00c04fd430c8","group":"bedroom","kind":"level","value":40}))' % str(GENERATED)
        done = subprocess.run([sys.executable, '-I', '-c', script], capture_output=True, text=True, cwd=tempfile.gettempdir())
        self.assertEqual(done.stdout.strip(), 'True', done.stderr)

    def test_the_frames_files_hold_the_generated_validators_verdicts(self):
        import frames as framegen
        for contract in known.CONTRACTS:
            frames = known.frames(contract)
            for entry in frames['frames']:
                context = frames['contexts'][entry['context']]
                value = framegen.parse_wire(entry['raw']) if 'raw' in entry else entry['frame']
                verdict = value is not None and pv.valid(contract, entry['message'], value, context)
                self.assertEqual(verdict, entry['valid'], '%s:%s' % (contract, entry['name']))

    def test_every_contract_has_valid_and_invalid_frames_for_each_message(self):
        for contract in known.CONTRACTS:
            by_message = {}
            for entry in known.frames(contract)['frames']:
                by_message.setdefault(entry['message'], set()).add(entry['valid'])
            for message, verdicts in by_message.items():
                self.assertEqual(verdicts, {True, False}, '%s %s' % (contract, message))

    def test_the_cpp_header_compiles(self):
        compiler = shutil.which('c++')
        if compiler is None:
            self.skipTest('no C++ compiler')
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'use.cpp'
            source.write_text('#include "protocol_limits.h"\nstatic_assert(rupert_protocol::level_most == 100, "");\n'
                              'static_assert(rupert_protocol::tones_count == 8, "");\nint main() { return rupert_protocol::uuid_pattern[0] == 0; }\n')
            done = subprocess.run([compiler, '-std=c++17', '-fsyntax-only', '-I', str(GENERATED), str(source)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)

    def test_the_cpp_patterns_anchor_the_whole_string(self):
        text = (GENERATED / 'protocol_limits.h').read_text(encoding='utf-8')
        patterns = [line for line in text.splitlines() if '_pattern = ' in line]
        self.assertGreater(len(patterns), 10)
        for line in patterns:
            self.assertIn('"\\\\A(?:', line)
            self.assertTrue(line.endswith(')\\\\z";'), line)


class Semantics(unittest.TestCase):
    """The few places the validators differ from JSON Schema's defaults, as the gateway does."""

    def test_integers_are_integer_literals(self):
        level = {'$ref': 'constants.json#/$defs/level'}
        v = pv.VALIDATOR
        self.assertTrue(v.passes('constants.json', level, 5, None, ()))
        for bad in (5.0, True, '5', None):
            self.assertFalse(v.passes('constants.json', level, bad, None, ()), repr(bad))

    def test_const_keeps_types_apart(self):
        self.assertFalse(pv.same(1, True))
        self.assertFalse(pv.same(1, 1.0))
        self.assertFalse(pv.same([1], [True]))
        self.assertTrue(pv.same({'a': [1, None]}, {'a': [1, None]}))

    def test_patterns_match_the_whole_string(self):
        uuid = {'$ref': 'constants.json#/$defs/uuid'}
        good = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
        self.assertTrue(pv.VALIDATOR.passes('constants.json', uuid, good, None, ()))
        for bad in (good + '\n', ' ' + good, good.upper(), good + 'a'):
            self.assertFalse(pv.VALIDATOR.passes('constants.json', uuid, bad, None, ()), repr(bad))

    def test_utf16_lengths(self):
        label = {'type': 'string', 'maxLength': 4, 'x-length-unit': 'utf16'}
        self.assertTrue(pv.VALIDATOR.passes('constants.json', label, '\U0001f4a1\U0001f4a1', None, ()))
        self.assertFalse(pv.VALIDATOR.passes('constants.json', label, '\U0001f4a1\U0001f4a1a', None, ()))
        self.assertFalse(pv.VALIDATOR.passes('constants.json', label, '\ud83d', None, ()))

    def test_context_narrows_and_its_absence_does_not(self):
        message = {'v': 1, 'type': 'tv_key', 'action_id': 'e4eaaaf2-d142-11e1-b3e4-080027620cdd', 'tv': 'room_tv', 'key': 'source'}
        self.assertTrue(pv.valid('tv-keys-v1', 'tv_key', message))
        context = {'capabilities': ['light-state-v1', 'tv-key-v1'], 'tv': {'id': 'room_tv', 'keys': ['ok'], 'apps': []}}
        self.assertFalse(pv.valid('tv-keys-v1', 'tv_key', message, context))
        self.assertTrue(pv.valid('tv-keys-v1', 'tv_key', dict(message, key='ok'), context))
        self.assertFalse(pv.valid('tv-keys-v1', 'tv_key', dict(message, key='ok'), dict(context, capabilities=['light-state-v1'])))

    def test_one_uuid_pattern(self):
        constants = json.loads((ROOT / 'protocol' / 'schemas' / 'constants.json').read_text(encoding='utf-8'))
        uuid = constants['$defs']['uuid']['pattern']
        for contract in known.CONTRACTS:
            text = (ROOT / 'protocol' / 'schemas' / (contract + '.json')).read_text(encoding='utf-8')
            self.assertNotIn('[0-9a-f]{8}', text, '%s writes the UUID pattern again; use constants.json#/$defs/uuid' % contract)
        self.assertEqual(uuid, '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')


if __name__ == '__main__':
    unittest.main()
