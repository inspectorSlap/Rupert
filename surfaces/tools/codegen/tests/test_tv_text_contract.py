"""tv-text-v1 (protocol/tv-text-v1.md): what the schema says, and that a session negotiates it
only with a gateway that has the keyboard path to its TV (the context's tv.text).

Run: python3 -m unittest discover -s tools/codegen/tests -v
"""
import sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import known  # noqa: E402

pv = known.protocol_validators
C = pv.CONSTANTS
ID = '7d444840-9dc0-11d1-b245-5ffdce74fad2'
CONTEXT = {'capabilities': ['light-state-v1', 'tv-key-v1', 'tv-text-v1'], 'tv': {'id': 'room_tv', 'keys': ['ok'], 'apps': [], 'text': True}}


def text(value, **extra):
    message = {'v': 1, 'type': 'tv_text', 'action_id': ID, 'tv': 'room_tv', 'action': 'send', 'text': value}
    message.update(extra)
    return message


class TvTextContract(unittest.TestCase):
    def capabilities(self, actions):
        return {'v': 1, 'type': 'capabilities', 'runtime': C['runtime_name'], 'schema_versions': C['schema_versions'],
                'controls': ['text'], 'actions': actions}

    def test_it_comes_after_the_doorbell_before_the_call_and_needs_the_tv_keys(self):
        order = C['capability_optional_order']
        self.assertEqual(order[-12:-3], ['doorbell-v1', 'tv-text-v1', 'tv-titles-v1', 'comms-v1', 'home-data-v1', 'groceries-v1', 'groceries-shops-v1', 'groceries-cart-v1', 'house-v1'])     # tv-titles-v1 came after it, 2026-12-10
        self.assertEqual(C['capability_last'], 'doorbell-call-v1')
        self.assertEqual(C['capability_requires']['tv-text-v1'], 'tv-key-v1')
        with_text = {'doorbell': True, 'tv': {'id': 'room_tv', 'text': True}}
        kitchen = ['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'room-lights-v1', 'doorbell-v1', 'tv-text-v1', 'doorbell-call-v1']
        self.assertTrue(pv.valid('transport-v1', 'capabilities', self.capabilities(kitchen), with_text))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', self.capabilities(['light-state-v1', 'tv-text-v1']), with_text))
        self.assertFalse(pv.valid('transport-v1', 'capabilities', self.capabilities(['light-state-v1', 'tv-key-v1', 'doorbell-v1', 'doorbell-call-v1', 'tv-text-v1']), with_text))

    def test_only_a_gateway_with_the_keyboard_path_takes_it(self):
        actions = self.capabilities(['light-state-v1', 'tv-key-v1', 'tv-text-v1'])
        self.assertTrue(pv.valid('transport-v1', 'capabilities', actions, {'doorbell': False, 'tv': {'text': True}}))
        for context in ({'doorbell': False}, {'doorbell': True, 'tv': {'id': 'room_tv'}}, {'tv': {'text': False}}):
            self.assertFalse(pv.valid('transport-v1', 'capabilities', actions, context), context)
        # Today's lists, without it, are taken as before by every gateway.
        for today in (['light-state-v1', 'light-group-v1', 'light-room-v1', 'tv-key-v1', 'tv-app-v1'],
                      ['light-state-v1', 'tv-key-v1', 'tv-app-v1', 'room-lights-v1', 'doorbell-v1', 'doorbell-call-v1']):
            self.assertTrue(pv.valid('transport-v1', 'capabilities', self.capabilities(today), {'doorbell': True}))

    def test_the_runtime_checks_what_the_gateway_sends(self):
        frames = known.frames('tv-text-v1')
        by_message = {}
        for entry in frames['frames']:
            by_message.setdefault(entry['message'], set()).add(tuple(entry['validated_by']))
        for message in ('tv_text_state', 'tv_text_result'):
            self.assertEqual(by_message[message], {('runtime',)}, message)
        for message in ('tv_keyboard', 'tv_text', 'capabilities', 'capabilities_keys_only'):
            self.assertEqual(by_message[message], {('gateway',)}, message)

    def test_text_is_counted_in_utf16_units(self):
        most = C['tv_text_units_most']
        self.assertEqual(most, 200)
        self.assertTrue(pv.valid('tv-text-v1', 'tv_text', text('a' * most), CONTEXT))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('a' * (most + 1)), CONTEXT))
        self.assertTrue(pv.valid('tv-text-v1', 'tv_text', text('\U0001f3ac' * (most // 2)), CONTEXT))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('\U0001f3ac' * (most // 2) + 'a'), CONTEXT))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('\ud83c'), CONTEXT))

    def test_no_control_characters(self):
        for bad in ('a\nb', 'a\tb', 'a\x00', 'a\x7f', 'a\rb'):
            self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text(bad), CONTEXT), repr(bad))
        self.assertTrue(pv.valid('tv-text-v1', 'tv_text', text('Amélie: "2001" & co.'), CONTEXT))

    def test_send_needs_text_and_end_takes_none(self):
        end = {'v': 1, 'type': 'tv_text', 'action_id': ID, 'tv': 'room_tv', 'action': 'end'}
        self.assertTrue(pv.valid('tv-text-v1', 'tv_text', end, CONTEXT))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', dict(end, text='x'), CONTEXT))
        send = text('x')
        del send['text']
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', send, CONTEXT))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('x', action='key'), CONTEXT))

    def test_only_this_gateways_tv_and_only_with_the_capability(self):
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('x', tv='other_tv'), CONTEXT))
        keyboard = {'v': 1, 'type': 'tv_keyboard', 'tv': 'room_tv', 'open': True}
        self.assertTrue(pv.valid('tv-text-v1', 'tv_keyboard', keyboard, CONTEXT))
        without = dict(CONTEXT, capabilities=['light-state-v1', 'tv-key-v1'])
        self.assertFalse(pv.valid('tv-text-v1', 'tv_keyboard', keyboard, without))
        no_path = dict(CONTEXT, tv={'id': 'room_tv', 'keys': ['ok'], 'apps': []})
        self.assertFalse(pv.valid('tv-text-v1', 'tv_keyboard', keyboard, no_path))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('x'), no_path))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text', text('x'), without))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_keyboard', keyboard, {'capabilities': CONTEXT['capabilities']}))

    def test_a_text_box_is_reported_only_on_an_open_link(self):
        for link in C['tv_text_links']:
            for field in (True, False, None):
                frame = {'v': 1, 'type': 'tv_text_state', 'tv': 'room_tv', 'link': link, 'field': field}
                self.assertEqual(pv.valid('tv-text-v1', 'tv_text_state', frame), link == 'open' or field is None, (link, field))

    def test_results(self):
        self.assertEqual(C['tv_text_outcomes'], ['sent', 'unknown', 'not-sent', 'refused'])
        for outcome in C['tv_text_outcomes']:
            self.assertTrue(pv.valid('tv-text-v1', 'tv_text_result', {'v': 1, 'type': 'tv_text_result', 'action_id': ID, 'outcome': outcome}))
        self.assertFalse(pv.valid('tv-text-v1', 'tv_text_result', {'v': 1, 'type': 'tv_text_result', 'action_id': ID, 'outcome': 'confirmed'}))


if __name__ == '__main__':
    unittest.main()
