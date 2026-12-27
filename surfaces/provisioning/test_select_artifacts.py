import contextlib
import copy
import io
import json
import re
import unittest
from pathlib import Path

import manifest as m
import select_artifacts as s
from fixtures import make_bundle

HERE = Path(__file__).resolve().parent
EXAMPLE = json.loads((HERE / 'facts.example.json').read_text())


def facts(**sections):
    """The example facts with fields replaced; a value of None removes the field."""
    out = copy.deepcopy(EXAMPLE)
    for section, fields in sections.items():
        for key, value in fields.items():
            if value is None:
                out[section].pop(key, None)
            else:
                out[section][key] = value
    return out


def rules(result):
    return [stop['rule'] for stop in result['stops']]


class Decision(unittest.TestCase):
    def test_example_proceeds_and_decides_every_artifact(self):
        result = s.decide(EXAMPLE)
        self.assertEqual(result['overall'], 'proceed')
        decisions = {c['rule']: c['decision'] for c in result['components']}
        self.assertEqual(len(decisions), 12)
        # Nothing board specific from the first tablet is ever reused.
        for rule in ('C1', 'C3', 'C4', 'C5', 'C6', 'C7', 'C9', 'C11'):
            self.assertEqual(decisions[rule], 'rebuild', rule)
        for rule in ('C2', 'C8', 'C10', 'C12'):
            self.assertEqual(decisions[rule], 'reuse', rule)

    def test_each_stop(self):
        cases = [
            ('S1', facts(android={'product_model': 'SM-T385'})),
            ('S1', facts(download_mode={'model': 'SM-T385'})),
            ('S1', facts(android={'product_model': None})),
            ('S1', facts(download_mode={'model': None})),
            ('S1', facts(android={'product_device': 'gta2slte'})),
            ('S2', facts(android={'soc_id': None})),
            ('S2', facts(android={'soc_id': 303})),
            ('S2', facts(android={'soc_id': 294})),
            ('S2', facts(android={'soc_id': '307'})),
            ('S3', facts(android={'hardware_revision': None})),
            ('S4', facts(battery={'percent': 49})),
            ('S4', facts(battery={'percent': None})),
            ('S4', facts(battery={'temperature_c': 41.0})),
            ('S4', facts(battery={'temperature_c': 5})),
            ('S4', facts(battery={'health': 'overheat'})),
            ('S5', facts(operator={'oem_unlock_enabled': False})),
            ('S5', facts(android={'oem_unlock_allowed': False})),
            ('S5', facts(android={'oem_unlock_allowed': None})),
            ('S6', facts(operator={'frp_clear': None})),
            ('S7', facts(operator={'backup_decision': None})),
            ('S7', facts(operator={'backup_decision': 'inherited'})),
            ('S7', facts(operator={'knox_trip_acknowledged': False})),
            ('S8', facts(storage={'pre_eol': 2})),
            ('S8', facts(storage={'life_a': 0x0b})),
            ('S9', facts(download_mode={'pit': None})),
            ('S9', facts(download_mode={'pit': {'USERDATA': {'id': 48, 'bytes': 0}}})),
            ('S9', facts(download_mode={'pit': {'BOOT': {'id': 23}, 'USERDATA': {'id': 48}}})),
        ]
        for rule, case in cases:
            result = s.decide(case)
            self.assertEqual(result['overall'], 'stop', rule)
            self.assertIn(rule, rules(result))
            self.assertEqual(result['components'], [], 'a stopped unit gets no artifact decisions')

    def test_a_first_tablet_soc_on_a_unit_called_t380_selects_nothing(self):
        result = s.decide(facts(android={'soc_id': 303}))
        self.assertIn('select nothing', result['stops'][0]['reason'])

    def test_unknown_is_a_stop_not_a_pass(self):
        result = s.decide({'format': s.FORMAT})
        self.assertEqual(result['overall'], 'stop')
        self.assertEqual(sorted(set(rules(result))), ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S9'])

    def test_missing_wear_and_surface_are_reported_without_stopping(self):
        result = s.decide(facts(storage={'pre_eol': None}, operator={'surface': None}))
        self.assertEqual(result['overall'], 'proceed')
        self.assertEqual(len(result['unknown']), 2)

    def test_unit_identifiers_are_refused(self):
        for bad in ({'android': {'serial': 'x'}}, {'download_mode': {'pit': {'BOOT': {'IMEI': 'x'}}}},
                    {'network': [{'wifi_mac': 'x'}]}, {'hostname': 'x'}):
            with self.assertRaisesRegex(s.FactsError, 'identifiers'):
                s.decide(dict(EXAMPLE, **bad))
        with self.assertRaisesRegex(s.FactsError, 'format'):
            s.decide({'format': 'other'})

    def test_bundle_must_cover_this_board(self):
        good = m.validate(make_bundle('/nonexistent', write=False))
        result = s.decide(EXAMPLE, good)
        self.assertEqual(result['overall'], 'proceed')
        self.assertTrue(result['bundle']['covers_this_board'])

        result = s.decide(facts(android={'hardware_revision': 5}), good)
        self.assertEqual(rules(result), ['B1', 'B1'])   # target revision, bootloader coverage

        def big(x): x['components']['bootloader']['files'][0]['bytes'] = 33554433
        result = s.decide(EXAMPLE, m.validate(make_bundle('/nonexistent', big, write=False)))
        self.assertIn('does not fit the BOOT partition', result['stops'][0]['reason'])

        result = s.decide(facts(operator={'surface': 'kitchen'}), good)
        self.assertIn('kitchen', result['stops'][0]['reason'])

    def test_command_line(self):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(s.main(['x', str(HERE / 'facts.example.json')]), 0)
            # The example manifest is a draft, so it cannot be used to select anything.
            self.assertEqual(s.main(['x', str(HERE / 'facts.example.json'), str(HERE / 'manifest.example.json')]), 1)
            self.assertEqual(s.main(['x', str(HERE / 'nothing.json')]), 1)
            self.assertEqual(s.main(['x']), 2)


DOCUMENT = HERE.parent / 'docs/release/second-tablet-t380.md'


@unittest.skipUnless(DOCUMENT.is_file(), 'the release records are not in this copy')
class Document(unittest.TestCase):
    def test_every_rule_is_a_row_in_the_release_document(self):
        text = DOCUMENT.read_text()
        source = (HERE / 'select_artifacts.py').read_text()
        used = set(re.findall(r"'([SCB][0-9]+)'", source))
        self.assertEqual(used, {f'S{i}' for i in range(1, 10)} | {f'C{i}' for i in range(1, 13)} | {'B1'})
        for rule in sorted(used):
            self.assertRegex(text, rf'\| {rule} \|', f'{rule} is not in the decision table')
        for rule, artifact, decision, reason in s.COMPONENT_DECISIONS:
            row = re.search(rf'\| {rule} \|[^\n]*', text).group(0)
            self.assertIn(f'**{decision}**', row, f'{rule}: document and code disagree')


if __name__ == '__main__':
    unittest.main()
