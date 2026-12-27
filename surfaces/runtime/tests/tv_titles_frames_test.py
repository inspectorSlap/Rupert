"""The runtime's tv-titles-v1 decoder (transport.cpp, tvTitlesFrame) against the contract's shared
frames: every example and every invalid variation of the four frames a gateway sends
(protocol/schemas/frames/tv-titles-v1.json, generated from protocol/schemas/tv-titles-v1.json).

    python3 tv_titles_frames_test.py <protocol-frames-check> <frames directory>

The schema marks those frames as validated by no one yet (`x-validated-by` is empty), so
tools/codegen's runtime equivalence test does not look at them; this test does, with the same
checker (frames_check.cpp) and the features of the contract's `titles` context. The runtime must
take every frame the schema calls valid and end the session on every one it calls invalid, apart
from the differences listed in KNOWN, each of which must still occur.
"""
import fnmatch, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

CHECK = sys.argv.pop(1)
FRAMES = Path(sys.argv.pop(1)) / 'tv-titles-v1.json'
SENT_BY_GATEWAY = ('tv_titles', 'tv_title_results', 'tv_title_result', 'tv_title_thumb')
FEATURES = ['tv', 'tv-titles']

# Where the runtime and the schema differ, and why. schema: the schema's verdict; the runtime's is
# the other one.
KNOWN = [
    {'frames': ['*.as-float@*'], 'schema': 'invalid',
     'why': 'QJsonValue cannot tell 1 from 1.0: an integer field written as a float is taken (v, year), '
            'as in every other contract (known-disagreements.json, R1).'},
]


def verdicts(entries):
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as handle:
        json.dump(entries, handle, ensure_ascii=True)
        path = handle.name
    try:
        env = dict(os.environ, QT_QPA_PLATFORM='offscreen', QT_LOGGING_RULES='*=false')
        done = subprocess.run([CHECK, path], capture_output=True, text=True, env=env, timeout=600)
    finally:
        os.unlink(path)
    if done.returncode != 0:
        raise RuntimeError('protocol-frames-check failed: ' + done.stderr[-2000:])
    return {item['name']: item['accepted'] for item in map(json.loads, (l for l in done.stdout.splitlines() if l.startswith('{')))}


class TvTitlesFrames(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frames = [e for e in json.loads(FRAMES.read_text(encoding='utf-8'))['frames'] if e['message'] in SENT_BY_GATEWAY]
        entries = []
        for e in cls.frames:
            item = {'name': e['name'], 'message': e['message'], 'features': FEATURES}
            item.update({'raw': e['raw']} if 'raw' in e else {'frame': e['frame']})
            entries.append(item)
        cls.took = verdicts(entries)

    def test_every_frame_a_gateway_sends_is_here(self):
        self.assertEqual({e['message'] for e in self.frames}, set(SENT_BY_GATEWAY))
        self.assertTrue(all(e['direction'] == 'gateway-to-tablet' for e in self.frames))
        self.assertGreater(len(self.frames), 1200)
        self.assertEqual(len(self.took), len(self.frames))
        for message in SENT_BY_GATEWAY:
            valid = [e for e in self.frames if e['message'] == message and e['valid']]
            self.assertGreaterEqual(len(valid), 2, message)

    def test_the_runtime_agrees_with_the_schema_on_every_frame(self):
        used, unexplained = set(), []
        for e in self.frames:
            if self.took[e['name']] == e['valid']:
                continue
            verdict = 'valid' if e['valid'] else 'invalid'
            hit = next((i for i, k in enumerate(KNOWN) if k['schema'] == verdict and any(fnmatch.fnmatchcase(e['name'], p) for p in k['frames'])), None)
            if hit is None:
                unexplained.append('%s: schema %s, the runtime %s' % (e['name'], verdict, 'takes it' if self.took[e['name']] else 'refuses it'))
            else:
                used.add(hit)
        self.assertEqual(unexplained, [])
        self.assertEqual([k['frames'] for i, k in enumerate(KNOWN) if i not in used], [], 'a known difference that no longer occurs: remove it')

    def test_none_of_them_is_taken_without_the_feature(self):
        valid = [e for e in self.frames if e['valid'] and 'frame' in e]
        for features in (['tv'], ['tv-titles'], []):
            took = verdicts([{'name': e['name'], 'message': e['message'], 'frame': e['frame'], 'features': features} for e in valid])
            self.assertEqual([n for n, ok in took.items() if ok], [], features)


if __name__ == '__main__':
    unittest.main()
