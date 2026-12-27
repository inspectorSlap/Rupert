"""The generated validators and the live gateway's own checks agree on every shared frame.

Run: python3 -m unittest discover -s tools/codegen/tests -v
"""
import contextlib, io, sys, tempfile, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gateway_harness  # noqa: E402
import known  # noqa: E402


class GatewayEquivalence(unittest.TestCase):
    def test_the_contexts_say_what_the_gateways_built_from_them_are_configured_with(self):
        for contract in known.CONTRACTS:
            contexts = known.schema_contexts(contract)
            for name, spec in contexts.items():
                if 'file' in spec['gateway'] or spec['gateway'].get('wired') is False:
                    continue        # a file's context, or a contract no gateway is built with yet (tv-grid-v1)
                with self.subTest(contract=contract, context=name), tempfile.TemporaryDirectory() as tmp, gateway_harness.no_network(), \
                        contextlib.redirect_stdout(io.StringIO()):
                    built = gateway_harness.Built(spec['gateway'], tmp)
                    try:
                        configured = built.context()
                        # The context the live gateway builds for a session and checks its messages
                        # against (server.Gateway.context) says the same.
                        ident = sorted(spec['gateway']['devices'])[0]
                        live = built.gateway.context(ident)
                    finally:
                        built.close()
                    stated = spec['context']
                    for key, value in configured.items():
                        self.assertEqual(stated.get(key), value, key)
                        self.assertEqual(live.get(key), value, 'server.Gateway.context: %s' % key)
                    for key in ('doorbell', 'calls'):
                        self.assertEqual(live[key], bool(configured.get(key)), 'server.Gateway.context: %s' % key)
                    self.assertEqual(live['capabilities'], [])
                    self.assertEqual(stated.get('devices'), spec['gateway']['devices'])

    def test_the_gateway_and_the_generated_validators_agree_on_every_frame(self):
        found = {}
        checked = 0
        for contract in known.CONTRACTS:
            frames = known.frames(contract)
            verdicts = gateway_harness.verdicts(frames, known.schema_contexts(contract))
            for entry in frames['frames']:
                if entry['name'] not in verdicts:
                    continue
                checked += 1
                generated = self.generated(contract, entry, frames['contexts'][entry['context']])
                self.assertEqual(generated, entry['valid'], '%s: the frames file is stale' % entry['name'])
                if verdicts[entry['name']] != generated:
                    found['%s:%s' % (contract, entry['name'])] = (generated, verdicts[entry['name']])
        self.assertGreater(checked, 2500)
        unexplained, unused = known.compare('gateway', found)
        self.assertEqual(unexplained, [], 'the gateway and the schemas disagree')
        self.assertEqual(unused, [], 'known disagreements that no longer occur: remove them')

    @staticmethod
    def generated(contract, entry, context):
        if 'raw' in entry:
            import frames as framegen
            parsed = framegen.parse_wire(entry['raw'])
            return parsed is not None and known.protocol_validators.valid(contract, entry['message'], parsed, context)
        return known.protocol_validators.valid(contract, entry['message'], entry['frame'], context)


if __name__ == '__main__':
    unittest.main()
