"""house-groceries-v1's validator: the examples pass, and one thing wrong at a time is refused."""
import copy
import json
import unittest
from pathlib import Path

import validate as v

E = json.loads((Path(__file__).parent / 'examples.json').read_text())
STORE = v.Pictures('pictures.greengrocer.test', '/shelf/', '?width=400')
raw = lambda value: json.dumps(value, ensure_ascii=False).encode()
state = lambda data: v.state(data, STORE)


class Examples(unittest.TestCase):
    def test_they_are_taken(self):
        self.assertEqual(state(raw(E['state'])), E['state'])
        self.assertEqual(v.orders(raw(E['orders'])), E['orders'])
        self.assertEqual(v.changes(raw(E['changes'])), E['changes'])
        self.assertEqual(v.results(raw(E['results']), [c['id'] for c in E['changes']['changes']]), E['results']['results'])
        self.assertEqual({c['do'] for c in E['changes']['changes']}, set(v.CHANGE))

    def test_nothing_yet_is_an_answer(self):
        state(raw({**E['state'], 'plan': None, 'list': [], 'products': [], 'looks': [], 'later': [], 'orders': None,
                             'cart': {'readAt': None, 'state': 'never', 'rows': [], 'pending': []}}))
        v.orders(raw({'version': 1, 'revision': 1, 'orders': []}))

    def test_all_of_what_came_later_or_none_of_it(self):
        s = copy.deepcopy(E['state'])
        for key in ('later', 'orders'):
            del s[key]
        del s['plan']['suggest']
        for row in s['plan']['items'] + s['list']:
            for key in ('by', 'wait', 'whenWhy'):
                del row[key]
        self.assertEqual(state(raw(s)), s)
        for change in ((lambda s: s.pop('orders')), (lambda s: s.pop('later')), (lambda s: s['plan'].pop('suggest')), (lambda s: s['plan']['items'][3].pop('by')), (lambda s: s['list'][0].pop('wait'))):
            self.refused(change, 'fields')

    def test_when_and_later(self):
        for change, code in (
                (lambda s: s['plan']['suggest'].update(day=s['plan']['day']), 'suggest'), (lambda s: s['plan']['suggest'].update(why=''), 'text'),
                (lambda s: s['plan']['items'][0].update(by='2026-12-17', wait=True), 'when'), (lambda s: s['list'][0].update(whenWhy='Why?'), 'when'),
                (lambda s: s['later'].reverse(), 'later'), (lambda s: s['later'][0].update(day=s['plan']['day']), 'later'), (lambda s: s['later'][0].update(due=['pnobody']), 'product'),
                (lambda s: s['later'][0].update(due=['pberries'] * 2), 'repeated'), (lambda s: s.update(later=s['later'] + s['later'][1:]), 'rows'), (lambda s: s.update(orders=0), 'number')):
            self.refused(change, code)

    def test_past_orders(self):
        for change, code in (
                (lambda s: s.update(at=1), 'fields'), (lambda s: s['orders'].reverse(), 'order'), (lambda s: s['orders'][1].update(id=s['orders'][0]['id']), 'repeated'),
                (lambda s: s.update(orders=s['orders'] * 16), 'rows'), (lambda s: s['orders'][0]['items'][0].update(paidCents=-1), 'number'),
                (lambda s: s['orders'][0]['items'][0].update(quantity=0), 'quantity'), (lambda s: s['orders'][0].update(store=' '), 'text')):
            s = copy.deepcopy(E['orders'])
            change(s)
            with self.assertRaises(v.Invalid) as caught:
                v.orders(raw(s))
            self.assertEqual(caught.exception.code, code)

    def test_the_cart(self):
        # New 2026-12-20, by itself: an answer without it is the answer of before.
        s = copy.deepcopy(E['state'])
        del s['cart']
        self.assertEqual(state(raw(s)), s)
        state(raw({**E['state'], 'cart': {'readAt': None, 'state': 'never', 'rows': [], 'pending': []}}))
        state(raw({**E['state'], 'cart': {'readAt': None, 'state': 'failed', 'rows': [], 'pending': []}}))
        row, pending = (lambda s: s['cart']['rows'][0]), (lambda s: s['cart']['pending'][0])
        for change, code in (
                (lambda s: s['cart'].update(state='full'), 'cart'), (lambda s: s['cart'].update(readAt=None), 'cart'), (lambda s: s['cart'].update(state='never'), 'cart'),
                (lambda s: s['cart'].update(state='failed', readAt=None), 'cart'), (lambda s: s['cart'].update(extra=1), 'fields'),
                (lambda s: row(s).update(product='pnobody'), 'product'), (lambda s: row(s).update(quantity=0), 'quantity'), (lambda s: row(s).update(unit='oz'), 'unit'),
                (lambda s: row(s).update(id=s['cart']['rows'][1]['id']), 'repeated'), (lambda s: row(s).update(size='x' * 25), 'text'), (lambda s: row(s).pop('size'), 'fields'),
                (lambda s: s['cart'].update(rows=s['cart']['rows'] * 51), 'rows'),
                (lambda s: pending(s).update(do='clear'), 'do'), (lambda s: pending(s).update(state='ordered'), 'pending'), (lambda s: pending(s).update(why='Because'), 'pending'),
                (lambda s: pending(s).update(change='c1'), 'id'), (lambda s: pending(s).update(quantity=-1), 'quantity'),
                (lambda s: pending(s).update(change=s['cart']['pending'][1]['change']), 'repeated'), (lambda s: s['cart'].update(pending=s['cart']['pending'] * 21), 'rows')):
            self.refused(change, code)
        # A pending one may name a product the house no longer lists, and a row the cart no longer has.
        state(raw({**E['state'], 'cart': {**E['state']['cart'], 'pending': [{**E['state']['cart']['pending'][0], 'product': 'pgone', 'row': 'cgone'}]}}))

    def test_an_order_from_the_cart(self):
        o = copy.deepcopy(E['orders'])
        for order in o['orders']:
            del order['fromCart']
        self.assertEqual(v.orders(raw(o)), o)
        for change, code in ((lambda s: s['orders'][1].pop('fromCart'), 'fields'), (lambda s: s['orders'][0].update(fromCart=1), 'order')):
            s = copy.deepcopy(E['orders'])
            change(s)
            with self.assertRaises(v.Invalid) as caught:
                v.orders(raw(s))
            self.assertEqual(caught.exception.code, code)

    def test_a_cart_change(self):
        base = {'id': '00000000-0000-4000-8000-000000000009', 'at': '2026-12-13T23:11:08Z', 'do': 'cart_set', 'row': None, 'product': 'pfamily', 'name': 'Rizo', 'quantity': 2, 'unit': 'each'}
        v.changes(raw({'version': 1, 'changes': [base]}))
        for bad, code in (({'quantity': -1}, 'quantity'), ({'quantity': 1.25}, 'quantity'), ({'unit': 'pack'}, 'unit'), ({'row': 'C1'}, 'id'), ({'name': ''}, 'text'), ({'order': True}, 'fields')):
            with self.assertRaises(v.Invalid) as caught:
                v.changes(raw({'version': 1, 'changes': [{**base, **bad}]}))
            self.assertEqual(caught.exception.code, code)
        for words in ('order', 'checkout', 'clear', 'address', 'store', 'delivery'):
            self.assertNotIn(words, v.CHANGE)

    def refused(self, change, code):
        s = copy.deepcopy(E['state'])
        change(s)
        with self.assertRaises(v.Invalid) as caught:
            state(raw(s))
        self.assertEqual(caught.exception.code, code)

    def test_one_thing_wrong(self):
        item, product = (lambda s: s['plan']['items'][0]), (lambda s: s['products'][0])
        for change, code in (
                (lambda s: s.update(extra=1), 'fields'), (lambda s: s.update(revision=0), 'number'), (lambda s: s.update(revision=True), 'number'),
                (lambda s: item(s).update(section='soon'), 'item'), (lambda s: item(s).update(product='pnobody'), 'product'),
                (lambda s: item(s).update(quantity=0), 'quantity'), (lambda s: item(s).update(quantity=1.25), 'quantity'), (lambda s: item(s).update(keepsDays=7), 'number'),
                (lambda s: item(s).update(id=s['plan']['items'][1]['id']), 'repeated'), (lambda s: item(s).update(name='two\nlines'), 'text'),
                (lambda s: product(s).update(kin=['pnobody']), 'product'), (lambda s: product(s).update(dated=1), 'dated'), (lambda s: product(s).update(dated=True, nowCents=None), 'dated'),
                (lambda s: product(s).update(saleEnds='2026-12'), 'day'), (lambda s: item(s).update(new=None), 'item'), (lambda s: s['plan'].update(day='2026-02-30'), 'day'),
                (lambda s: s.update(list=s['list'] * 61), 'rows'), (lambda s: s['looks'][0].update(state='looking'), 'look')):
            self.refused(change, code)

    def test_a_picture_is_from_the_one_host(self):
        base = 'https://pictures.greengrocer.test/shelf/11.jpg'
        for bad in ('http' + base[5:], base.replace('.test/', '.test.example.com/'), base.replace('https://', 'https://me@'), base + '?x=1',
                    base.replace('/shelf/', '/other/'), base.replace('11', '../11'), base.replace('/11', '//11'), base.replace('.test/', '.test:8443/')):
            self.refused(lambda s: s['products'][0].update(picture=bad), 'picture')

    def test_without_a_setting_no_photo_is_taken(self):
        with self.assertRaises(v.Invalid) as caught:
            v.state(raw(E['state']))
        self.assertEqual(caught.exception.code, 'picture')
        s = copy.deepcopy(E['state'])
        for product in s['products']:
            product['picture'] = None
        self.assertEqual(v.state(raw(s)), s)

    def test_a_store_is_a_host_and_a_path(self):
        for host, path, small in (('*', '/', ''), ('a.test', 'shelf/', ''), ('a.test', '/shelf', ''), ('a.test', '/a/../', ''), ('a.test', '/', 'width=400'), ('a.test', None, '')):
            with self.assertRaises(v.Invalid):
                v.Pictures(host, path, small)

    def test_the_bytes(self):
        for bad, code in ((b'{', 'json'), (b'{"version":1,"version":1}', 'duplicate-key'), (b'x' * (v.STATE_BYTES + 1), 'size'), (b'NaN', 'number'), (b'\xff', 'json')):
            with self.assertRaises(v.Invalid) as caught:
                state(bad)
            self.assertEqual(caught.exception.code, code)

    def test_an_answer_settles_each_change_in_order(self):
        ids = [c['id'] for c in E['changes']['changes']]
        for bad in (ids[::-1], ids[:-1]):
            with self.assertRaises(v.Invalid):
                v.results(raw(E['results']), bad)


if __name__ == '__main__':
    unittest.main()
