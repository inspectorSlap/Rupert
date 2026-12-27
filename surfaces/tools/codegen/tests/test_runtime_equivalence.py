"""The generated validators and the tablet runtime's own checks (runtime/transport.cpp,
runtime/model.cpp) agree on every shared frame, apart from the known disagreements.

Needs cmake and Qt 6 (RUPERT_QT_PREFIX, or the repository's local Qt); skipped without them, or
with RUPERT_SKIP_RUNTIME=1.
"""
import os, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import known  # noqa: E402
import runtime_harness  # noqa: E402

SKIP = os.environ.get('RUPERT_SKIP_RUNTIME')
PROBLEM = None if SKIP else runtime_harness.build()


@unittest.skipIf(SKIP or PROBLEM, 'runtime check not built: %s' % (PROBLEM or 'RUPERT_SKIP_RUNTIME'))
class RuntimeEquivalence(unittest.TestCase):
    def test_the_runtime_and_the_generated_validators_agree_on_every_frame(self):
        found = {}
        checked = 0
        for contract in known.CONTRACTS:
            frames = known.frames(contract)
            verdicts = runtime_harness.verdicts(frames, known.schema_contexts(contract))
            for entry in frames['frames']:
                if entry['name'] not in verdicts:
                    continue
                checked += 1
                if verdicts[entry['name']] != entry['valid']:
                    found['%s:%s' % (contract, entry['name'])] = (entry['valid'], verdicts[entry['name']])
        self.assertGreater(checked, 2500)
        unexplained, unused = known.compare('runtime', found)
        self.assertEqual(unexplained, [], 'the runtime and the schemas disagree')
        self.assertEqual(unused, [], 'known disagreements that no longer occur: remove them')


if __name__ == '__main__':
    unittest.main()
