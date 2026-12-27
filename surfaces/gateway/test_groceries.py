"""The groceries on this gateway (gateway/groceries.py, gateway/capabilities/groceries.py; protocol/groceries-v1.md,
protocol/groceries/house-groceries-v1.md): against a RupertHome made here from the contract's examples. Nothing
leaves this machine.

Run: python3 -m unittest test_groceries (from this directory)
"""
import asyncio, base64, contextlib, copy, io, json, os, secrets, sys, tempfile, unittest, urllib.error, uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import groceries  # noqa: E402
import groceries_house as house  # noqa: E402
import protocol_validators as pv  # noqa: E402
import room  # noqa: E402
import server  # noqa: E402
import test_home_data as hd  # noqa: E402

EXAMPLES = json.loads((HERE.parent / 'protocol' / 'groceries' / 'examples.json').read_text())
JPEG = b'\xff\xd8\xff' + b'x' * 100000
# The examples' store is an invented one, so its pictures are a setting.
CONFIG = {**hd.CONFIG, 'pictures': {'host': 'pictures.greengrocer.test', 'path': '/shelf/', 'small': '?width=400'}}
TAKES = ['light-state-v1', 'groceries-v1']
CONTEXT = {'capabilities': TAKES}
TAKES_ALL = TAKES + ['groceries-shops-v1']
TAKES_CART = TAKES + ['groceries-cart-v1']


class RupertHome:
    """Holds a state as the contract says, takes changes, and can be away. Stands in for urllib's opener."""
    def __init__(self):
        self.state, self.orders, self.order_gets = copy.deepcopy(EXAMPLES['state']), copy.deepcopy(EXAMPLES['orders']), 0
        self.away = None
        self.refuse = {}
        self.posts, self.gets, self.pictures = [], 0, []
        self.lose = False

    def open(self, request, timeout):
        if 'greengrocer.test' in request.full_url:
            self.pictures.append(request)
            return hd.Answer(JPEG, kind='image/jpeg')
        if self.away:
            if isinstance(self.away, int):
                raise urllib.error.HTTPError(request.full_url, self.away, 'no', {}, io.BytesIO(b''))
            raise self.away
        if request.full_url.endswith('/groceries/orders'):
            self.order_gets += 1
            assert request.get_header('If-none-match') is None
            return hd.Answer(json.dumps(self.orders).encode(), tag='"o"')
        tag = '"r%d"' % self.state['revision']
        if request.get_method() == 'POST':
            body = house.changes(request.data)
            self.posts.append(body['changes'])
            results = [self.settle(c) for c in body['changes']]
            if self.lose:
                self.lose = False
                raise TimeoutError()
            return hd.Answer(json.dumps({'version': 1, 'results': results}).encode(), tag=None)
        self.gets += 1
        if request.get_header('If-none-match') == tag:
            raise urllib.error.HTTPError(request.full_url, 304, 'same', {}, io.BytesIO(b''))
        return hd.Answer(json.dumps(self.state, ensure_ascii=False).encode(), tag=tag)

    def settle(self, c):
        if c['do'] in self.refuse:
            return {'id': c['id'], 'state': 'refused', 'reason': self.refuse[c['do']]}
        self.state['revision'] += 1
        if c['do'] == 'set':
            next(i for i in self.state['plan']['items'] if i['id'] == c['item']).update({'in': c['in'], 'quantity': c['quantity']})
        elif c['do'] == 'want' and not any(l['name'] == c['name'] for l in self.state['list']):
            self.state['list'].append({'id': 'lnew' + c['id'][:8], 'product': c['product'], 'name': c['name'], 'quantity': c['quantity'], 'unit': 'each', 'addedAt': c['at'], 'by': None, 'wait': False, 'whenWhy': None})
        elif c['do'] == 'day':
            self.state['plan'].update(day=c['day'], state='making', suggest=None)
        elif c['do'] == 'line':
            self.state['list'] = [l for l in self.state['list'] if l['id'] != c['line'] or c['quantity']]
        elif c['do'] == 'look':
            self.state['looks'] = [{'id': c['id'], 'text': c['text'], 'state': 'looking', 'products': []}]
        elif c['do'] == 'cart_set':
            # A newer one about the same thing takes the older one's place.
            asked = {k: c[k] for k in ('row', 'product', 'name', 'quantity', 'unit')}
            cart = self.state['cart']
            cart['pending'] = [p for p in cart['pending'] if groceries.Groceries.thing(p) != groceries.Groceries.thing(c)]
            cart['pending'].append({'change': c['id'], 'do': 'set', **asked, 'state': 'waiting', 'why': None})
        return {'id': c['id'], 'state': 'done'}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name) / 'groceries-state.json')
        self.now, self.mono = datetime(2026, 12, 13, 23, 30, tzinfo=timezone.utc), 100.0
        self.log = io.StringIO()
        out = contextlib.redirect_stdout(self.log)
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)
        self.home = RupertHome()
        self.g = self.model()

    def model(self):
        g = groceries.Groceries(CONFIG, self.path, now=lambda: self.now, monotonic=lambda: self.mono)
        g.opener = self.home
        return g

    def ask(self, do, g=None, ident=None, **fields):
        message = {'v': 1, 'type': 'groceries_change', 'id': ident or str(uuid.uuid4()), 'do': do, **fields}
        pv.check('groceries-v1', 'groceries_change', message, CONTEXT)
        (g or self.g).change(message)
        return message['id']

    def frames(self, g=None):
        plan, lines = (g or self.g).frames()
        pv.check('groceries-v1', 'groceries', plan, CONTEXT)
        pv.check('groceries-v1', 'groceries_list', lines, CONTEXT)
        return plan, lines['lines']

    def item(self, ident, g=None):
        return next(i for i in self.frames(g)[0]['plan']['items'] if i['id'] == ident)

    def refused(self, reason, do, **fields):
        with self.assertRaises(groceries.Refused) as caught:
            self.ask(do, **fields)
        self.assertEqual(caught.exception.reason, reason)


class Model(Base):
    def test_what_a_tablet_is_shown(self):
        self.assertEqual(self.g.frames(), [])
        self.assertTrue(self.g.sync())
        plan, lines = self.frames()
        self.assertEqual((plan['state'], plan['waiting'], plan['plan']['day'], len(plan['plan']['items']), len(lines)), ('live', 0, '2026-12-19', 9, 2))
        crackers = self.item('icrackers')
        self.assertEqual((crackers['cents'], crackers['regular'], crackers['sale_ends'], crackers['dated'], crackers['size'], crackers['bought'], crackers['of']), (389, 489, '2026-12-26', False, '11.8 oz', 9, 14))
        self.assertEqual([i['id'] for i in plan['plan']['items'] if i['new']], ['ipotato'])
        self.assertEqual(self.item('iberries')['swap'], {'product': 'pfrozen', 'name': 'Frozen Blueberries'})
        self.assertEqual((self.item('ipasta')['cents'], self.item('ipasta')['dated'], self.item('ipasta')['picture']), (229, True, None))       # no price today: the usual one, with its asterisk
        self.assertNotIn('greengrocer.test', json.dumps([plan, lines]))                                          # no address reaches a tablet
        self.assertFalse(self.g.sync())                                                                    # 304: nothing new

    def test_a_change_shows_at_once_and_goes_on_once(self):
        self.g.sync()
        self.ask('set', item='icrackers', **{'in': False}, quantity=1)
        self.assertIs(self.item('icrackers')['in'], False)
        self.assertEqual(self.frames()[0]['waiting'], 1)
        self.g.sync()
        self.assertIs(self.item('icrackers')['in'], False)
        self.assertEqual((self.frames()[0]['waiting'], [len(p) for p in self.home.posts]), (0, [1]))
        self.g.sync()
        self.assertEqual(len(self.home.posts), 1)

    def test_without_the_internet_changes_wait_here_also_over_a_restart(self):
        self.g.sync()
        self.home.away = urllib.error.URLError('down')
        self.assertTrue(self.g.sync())
        self.ask('set', item='icrackers', **{'in': False}, quantity=1)
        self.ask('want', product=None, name='Lightbulbs', quantity=2)
        self.g.sync()
        self.assertEqual((self.frames()[0]['state'], self.frames()[0]['waiting']), ('away', 2))
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o600)
        again = self.model()                                                                               # the gateway restarted
        self.assertEqual((self.frames(again)[0]['state'], self.item('icrackers', again)['in'], self.frames(again)[1][-1]['name']), ('away', False, 'Lightbulbs'))
        self.home.away = None
        again.sync()
        self.assertEqual([c['do'] for c in self.home.posts[0]], ['set', 'want'])
        plan, lines = self.frames(again)
        self.assertEqual((plan['state'], plan['waiting'], [l['name'] for l in lines].count('Lightbulbs'), lines[-1]['waiting']), ('live', 0, 1, False))

    def test_an_answer_that_was_lost_is_asked_for_again_with_the_same_ids(self):
        self.g.sync()
        first = self.ask('want', product=None, name='Lightbulbs', quantity=2)
        self.home.lose = True
        self.g.sync()
        self.assertEqual(self.frames()[0]['waiting'], 1)
        self.g.sync()
        self.assertEqual([c['id'] for p in self.home.posts for c in p], [first, first])
        self.assertEqual([l['name'] for l in self.frames()[1]].count('Lightbulbs'), 1)

    def test_several_taps_on_one_item_are_one_change(self):
        self.g.sync()
        for n in (2, 3, 4):
            self.ask('set', item='ipopcorn', **{'in': True}, quantity=n)
        self.assertEqual((self.item('ipopcorn')['quantity'], self.frames()[0]['waiting']), (4, 1))

    def test_the_plan_goes_on_the_list_without_what_is_there_or_left_out(self):
        self.g.sync()
        self.ask('to_list', day='2026-12-19')
        plan, lines = self.frames()
        names = [l['name'] for l in lines]
        self.assertTrue(plan['plan']['listed'])
        self.assertEqual(names.count('Rizo Fresh Stacks The Original Crackers'), 1)          # it was on the list already
        self.assertNotIn('Da Forno Pizza, Rising Crust, Four Cheese, Original', names)        # unticked
        self.assertIn('Sweet Potatoes', names)
        self.assertTrue(lines[-1]['waiting'])
        self.refused('busy', 'line', line=lines[-1]['id'], quantity=0)
        self.ask('line', line='lcandles', quantity=0)
        self.assertNotIn('Birthday candles', [l['name'] for l in self.frames()[1]])

    def test_a_swap_takes_the_other_product(self):
        self.g.sync()
        self.ask('swap', item='iberries', product='pfrozen')
        row = self.item('iberries')
        self.assertEqual((row['name'], row['keeps_days'], row['swap'], row['size']), ('Frozen Blueberries', None, None, '15 oz'))

    def test_what_is_refused(self):
        self.refused('busy', 'to_list', day='2026-12-19')                                     # nothing known yet
        self.g.sync()
        self.refused('gone', 'set', item='inobody', **{'in': True}, quantity=1)
        self.refused('gone', 'to_list', day='2026-12-12')
        self.refused('gone', 'want', product='pnobody', name='x', quantity=1)
        self.refused('gone', 'line', line='lnobody', quantity=1)
        self.refused('invalid', 'want', product=None, name=' padded', quantity=1)
        self.home.refuse = {'want': 'limit'}
        ident = self.ask('want', product=None, name='Lightbulbs', quantity=1)
        self.assertTrue(self.g.sync())
        self.assertEqual(self.g.refused, [(ident, 'limit')])
        self.assertNotIn('Lightbulbs', [l['name'] for l in self.frames()[1]])

    def test_a_wrong_answer_leaves_the_last_good_one(self):
        self.g.sync()
        for spoil, word in ((lambda s: s.update(revision=1), 'answer_revision'), (lambda s: s.update(more=1), 'answer_fields')):
            good = copy.deepcopy(self.home.state)
            self.home.state['revision'] += 1
            spoil(self.home.state)
            self.g.sync()
            self.home.state = good
            self.assertEqual((self.frames()[0]['state'], len(self.frames()[0]['plan']['items'])), ('away', 9))
            self.assertIn(word, self.log.getvalue())
        for code, word in ((401, 'credential_refused'), (500, 'refused')):
            self.home.away = code
            self.g.sync()
            self.assertIn(word, self.log.getvalue())
        self.assertNotIn('Rizo', self.log.getvalue())
        self.assertNotIn(hd.CONFIG['token'], self.log.getvalue())

    def test_a_kept_file_that_is_not_ours_is_left_alone(self):
        self.g.sync()
        for spoil in (lambda p: p.write_text('{}'), lambda p: p.chmod(0o644)):
            spoil(Path(self.path))
            self.assertEqual(self.model().frames(), [])
        self.assertIn('kept_copy_refused', self.log.getvalue())

    def test_finding_is_by_the_beginnings_of_words(self):
        self.g.sync()
        for text, names in (('rizo', 2), ('RIZ orig', 2), ('fam ri', 1), ('blue', 2), ('zzz', 0), ('--', 0)):
            frame = self.g.found(text)
            pv.check('groceries-v1', 'groceries_found', frame, CONTEXT)
            self.assertEqual((len(frame['products']), frame['state']), (names, 'known'), text)

    def test_a_store_search_is_asked_once_and_followed(self):
        self.g.sync()
        look = str(uuid.uuid4())
        self.assertTrue(self.g.look(look, 'plant'))
        self.assertEqual(self.g.found('plant', look)['state'], 'looking')
        self.g.sync()
        self.assertEqual((self.g.pause(), self.g.finished()), (groceries.LOOKING, []))
        self.home.state['looks'][0].update(state='done', products=['pbars'])
        self.home.state['revision'] += 1
        self.g.sync()
        self.assertEqual(self.g.finished(), [(look, 'plant')])
        self.assertEqual([p['product'] for p in self.g.found('plant', look)['products']], ['pplantain', 'pbars'])
        self.assertEqual((self.g.pause(), self.g.finished()), (groceries.INTERVAL, []))

    def test_a_store_search_nobody_answers_is_given_up_and_never_sent_later(self):
        self.g.sync()
        self.home.away = urllib.error.URLError('down')
        self.g.look(str(uuid.uuid4()), 'plant')
        self.g.sync()
        self.mono += groceries.LOOK_MOST + 1
        self.g.pause()
        self.g.finished()
        self.home.away = None
        self.g.sync()
        self.assertEqual(self.home.posts, [])

    def test_a_plan_that_would_not_fit_loses_its_end(self):
        row = self.home.state['plan']['items'][0]
        self.home.state['plan']['items'] = [{**row, 'id': 'i%03dx' % n, 'name': 'é' * 200, 'why': 'é' * 160} for n in range(80)]
        self.g.sync()
        plan, _ = self.frames()
        self.assertLess(groceries.size_of(plan), server.MAX_LINE)
        self.assertLess(20, len(plan['plan']['items']))
        self.assertIn('groceries_cut', self.log.getvalue())

    def test_a_photo_is_fetched_once_and_without_the_credential(self):
        self.g.sync()
        handle = self.item('icrackers')['picture']
        self.assertEqual((self.g.picture(handle), self.g.picture(handle)), (JPEG, JPEG))
        self.assertEqual((len(self.home.pictures), self.home.pictures[0].get_header('Authorization')), (1, None))
        self.assertEqual(self.home.pictures[0].full_url, 'https://pictures.greengrocer.test/shelf/11.jpg?width=400')
        self.assertEqual(self.g.picture('A' * 16), b'')

    def test_with_no_store_set_no_photo_is_taken(self):
        kept = {k: v for k, v in CONFIG.items() if k != 'pictures'}
        self.assertIsNone(groceries.Groceries(kept, self.path).store)

    def test_the_store_is_a_setting_and_must_be_whole(self):
        kept = {k: v for k, v in CONFIG.items() if k != 'pictures'}
        for bad in ({}, {'host': 'pictures.greengrocer.test'}, {**CONFIG['pictures'], 'token': 'x'}, 'pictures.greengrocer.test', {'host': 'http://a.test', 'path': '/shelf/'}):
            with self.assertRaises(ValueError):
                groceries.Groceries({**kept, 'pictures': bad}, self.path)

    def test_the_room_file_and_the_options_describe_the_same(self):
        here = Path(self.tmp.name)
        obj = {'version': 1, 'room': 'kitchen', 'state': '/var/lib/x-cache', 'capabilities': {'room-lights': {'config': 'lights.json', 'file': 'room-lights.json'}, 'groceries': {'config': 'groceries.json'}, 'house': {'config': 'house.json'}}}
        args = room.options_of(room.parse_room(obj), here)
        self.assertEqual((args.groceries, args.groceries_state, args.house), (str(here / 'groceries.json'), '/var/lib/x-cache/groceries-state.json', str(here / 'house.json')))
        self.assertEqual(room.room_file_of(args, 'kitchen', obj['state'])[0], obj)


class Shops(Base):
    """groceries-shops-v1: the suggested day, later shops, past orders."""
    def shops(self, g=None):
        frame, = (g or self.g).shops()
        pv.check('groceries-shops-v1', 'groceries_shops', frame, {'capabilities': TAKES_ALL})
        return frame

    def day(self, day):
        message = {'v': 1, 'type': 'groceries_day', 'id': str(uuid.uuid4()), 'day': day}
        pv.check('groceries-shops-v1', 'groceries_day', message, {'capabilities': TAKES_ALL})
        self.g.change({'do': 'day', **message})

    def test_what_goes_with_the_plan(self):
        self.assertEqual(self.g.shops(), [])
        self.g.sync()
        s = self.shops()
        self.assertEqual((s['suggest']['day'], [d['day'] for d in s['later']], s['later'][1]['due'][0]['name']), ('2026-12-17', ['2026-12-26', '2027-01-02'], 'Rizo Fresh Stacks The Original Crackers'))
        self.assertEqual([(w['id'], w['by'], w['wait']) for w in s['when']], [('iberries', '2026-12-17', False), ('ibars2', None, True), ('lcandles', '2026-12-18', False)])
        self.assertEqual([(o['day'], o['count'], o['cents'], o['unpriced'], len(o['pictures'])) for o in s['orders']], [('2026-12-19', 2, 918, 1, 1), ('2026-12-09', 4, 1225, 0, 3), ('2026-12-05', 2, 978, 1, 1)])
        order = self.g.order('o1209')
        pv.check('groceries-shops-v1', 'groceries_order', order, {'capabilities': TAKES_ALL})
        self.assertEqual([(i['product'], i['paid'], i['size']) for i in order['items']], [('pplantain', 237, '1 each'), ('pberries', 579, '1 pt'), ('ppotato', 310, 'per lb'), (None, 99, None)])
        self.assertEqual(self.g.order('onobody')['items'], [])
        self.assertNotIn('greengrocer.test', json.dumps([s, order]))

    def test_a_day_moves_the_shop_at_once_and_goes_on_once(self):
        self.g.sync()
        self.day('2026-12-18')
        self.day('2026-12-17')                                                                  # the last word is enough
        plan = self.frames()[0]
        self.assertEqual((plan['waiting'], plan['plan']['day'], plan['plan']['state'], len(plan['plan']['items']), self.shops()['suggest']), (1, '2026-12-17', 'making', 9, None))
        self.g.sync()
        self.assertEqual([c['day'] for p in self.home.posts for c in p], ['2026-12-17'])
        self.assertEqual((self.frames()[0]['waiting'], self.frames()[0]['plan']['day']), (0, '2026-12-17'))

    def test_the_plans_own_day_keeps_it(self):
        self.g.sync()
        self.day('2026-12-19')
        self.assertEqual((self.frames()[0]['plan']['day'], self.frames()[0]['plan']['state'], self.shops()['suggest']), ('2026-12-19', 'ready', None))

    def test_a_day_rupert_home_refuses_is_put_back(self):
        self.g.sync()
        self.home.refuse = {'day': 'invalid'}
        self.day('2026-12-17')
        self.assertTrue(self.g.sync())
        self.assertEqual((self.g.refused[0][1], self.frames()[0]['plan']['day'], self.shops()['suggest']['day']), ('invalid', '2026-12-19', '2026-12-17'))
        with self.assertRaises(groceries.Refused):
            self.day('2026-02-30')

    def test_past_orders_are_asked_for_when_there_are_other_ones(self):
        self.g.sync()
        self.assertFalse(self.g.sync())
        self.assertEqual(self.home.order_gets, 1)
        self.home.orders['orders'][0]['id'] = 'o1212'
        self.home.orders['revision'] = self.home.state['orders'] = 8
        self.home.state['revision'] += 1
        self.assertTrue(self.g.sync())
        self.assertEqual((self.shops()['orders'][0]['id'], self.home.order_gets), ('o1212', 2))

    def test_past_orders_that_are_wrong_cost_nothing_else(self):
        good = copy.deepcopy(self.home.orders)
        self.home.orders['orders'].reverse()
        self.g.sync()
        self.g.sync()
        self.assertEqual((self.frames()[0]['state'], self.shops()['orders'], self.log.getvalue().count('groceries_orders')), ('live', [], 1))
        self.home.orders = good
        self.assertTrue(self.g.sync())
        self.assertEqual(len(self.shops()['orders']), 3)

    def test_an_answer_from_before_has_none_of_it(self):
        s = self.home.state
        for row in s['plan']['items'] + s['list']:
            for key in ('by', 'wait', 'whenWhy'):
                del row[key]
        del s['plan']['suggest'], s['later'], s['orders']
        self.g.sync()
        self.assertEqual((self.frames()[0]['state'], self.home.order_gets), ('live', 0))
        self.assertEqual(self.g.shops(), [])
        with self.assertRaises(groceries.Refused):                                              # it would not know the word
            self.day('2026-12-17')


class Cart(Base):
    """groceries-cart-v1: the Instacart cart as RupertHome read it, and a person's changes to it (2026-12-20)."""
    def cart(self, g=None):
        frame, = (g or self.g).cart()
        pv.check('groceries-cart-v1', 'groceries_cart', frame, {'capabilities': TAKES_CART})
        return frame

    def put(self, row, product, name, quantity, unit='each', g=None):
        message = {'v': 1, 'type': 'groceries_cart_set', 'changes': [{'id': str(uuid.uuid4()), 'row': row, 'product': product, 'name': name, 'quantity': quantity, 'unit': unit}]}
        pv.check('groceries-cart-v1', 'groceries_cart_set', message, {'capabilities': TAKES_CART})
        (g or self.g).change({'do': 'cart_set', **message['changes'][0]})
        return message['changes'][0]['id']

    def rows(self, g=None):
        return {r['id']: r for r in self.cart(g)['rows']}

    def test_the_cart_as_it_was_read_with_what_was_asked_of_it(self):
        self.assertEqual(self.g.cart(), [])
        self.g.sync()
        frame = self.cart()
        self.assertEqual((frame['state'], frame['read_at'], frame['as_listed']), ('read', '2026-12-13T22:58:00Z', ['o1219']))
        rows = {r['name'].split(',')[0]: r for r in frame['rows']}
        pick = lambda r: (r['quantity'], r['held'], r['going'], r['why'])
        self.assertEqual(pick(rows['Skylark White Cheddar Popcorn']), (1, 2, 'going', None))        # waiting: going down to one
        self.assertEqual(pick(rows['Blueberries']), (1, 1, None, None))                               # done: the cart as read says
        self.assertEqual(pick(rows['Taco Seasoning']), (1, 1, None, None))
        self.assertEqual(pick(rows['Rizo Crackers']), (1, 0, 'going', None))                          # an add, not in the cart yet
        self.assertEqual(pick(rows['Sweet Potatoes']), (2, 0, 'failed', 'Instacart did not find it at this store.'))
        # What Rupert knows of each: price and picture from the products, how long it keeps from the plan.
        berries = rows['Blueberries']
        self.assertEqual((berries['cents'], berries['keeps_days'], berries['item'], berries['row'], rows['Rizo Crackers']['row'], rows['Taco Seasoning']['cents']), (579, 4, 'iberries', 'cberries', None, None))
        self.assertIsNotNone(berries['picture'])

    def test_a_change_shows_at_once_and_goes_on_once(self):
        self.g.sync()
        posts = len(self.home.posts)
        self.put(None, 'pcrackers', 'Rizo Fresh Stacks The Original Crackers', 1)
        self.put('ctaco', None, 'Taco Seasoning, Mild', 0)
        rows = {r['name'].split(',')[0]: r for r in self.cart()['rows']}
        self.assertEqual(((rows['Rizo Fresh Stacks The Original Crackers']['held'], rows['Rizo Fresh Stacks The Original Crackers']['going']), (rows['Taco Seasoning']['quantity'], rows['Taco Seasoning']['going'])), ((0, 'going'), (0, 'going')))
        self.assertEqual(self.frames()[0]['waiting'], 2)
        self.assertTrue(self.g.sync())
        self.assertEqual([c['do'] for c in self.home.posts[posts]], ['cart_set', 'cart_set'])
        self.g.sync()
        self.assertEqual(len(self.home.posts), posts + 1)
        self.assertEqual(self.rows()['ctaco']['going'], 'going')                                     # RupertHome has it, not done
        self.home.state['cart']['pending'][-1]['state'] = 'done'
        self.home.state['cart']['rows'] = [r for r in self.home.state['cart']['rows'] if r['id'] != 'ctaco']
        self.home.state['revision'] += 1
        self.g.sync()
        self.assertNotIn('ctaco', self.rows())

    def test_taken_back_before_it_went_nothing_goes(self):
        self.g.sync()
        self.home.away = OSError('down')
        posts = len(self.home.posts)
        self.put(None, 'pcrackers', 'Rizo Fresh Stacks The Original Crackers', 1)
        self.put(None, 'pcrackers', 'Rizo Fresh Stacks The Original Crackers', 2)
        self.assertEqual(len(self.g.waiting), 1)                                                    # the last word about one thing
        self.put(None, 'pcrackers', 'Rizo Fresh Stacks The Original Crackers', 0)
        self.put('cpopcorn', 'ppopcorn', 'Skylark White Cheddar Popcorn', 3)
        self.put('cpopcorn', 'ppopcorn', 'Skylark White Cheddar Popcorn', 2)                     # back to what the cart holds, but RupertHome has one about it
        self.assertEqual([(c['row'], c['quantity']) for c in self.g.waiting], [('cpopcorn', 2)])
        self.assertNotIn('Rizo Fresh Stacks The Original Crackers', [r['name'] for r in self.cart()['rows']])
        self.home.away = None
        self.g.sync()
        self.assertEqual([(c['do'], c['quantity']) for c in self.home.posts[posts]], [('cart_set', 2)])

    def test_what_is_refused(self):
        self.g.sync()
        for row, reason in (('cnobody', 'gone'),):
            with self.assertRaises(groceries.Refused) as caught:
                self.put(row, None, 'Something', 0)
            self.assertEqual(caught.exception.reason, reason)
        with self.assertRaises(groceries.Refused) as caught:
            self.g.change({'do': 'cart_set', 'id': str(uuid.uuid4()), 'row': None, 'product': None, 'name': 'Something', 'quantity': 1.25, 'unit': 'each'})
        self.assertEqual(caught.exception.reason, 'invalid')
        # A RupertHome that does not send the cart would not know the word.
        del self.home.state['cart']
        self.home.state['revision'] += 1
        self.g.sync()
        self.assertEqual(self.g.cart(), [])
        with self.assertRaises(groceries.Refused) as caught:
            self.put(None, 'pcrackers', 'Rizo', 1)
        self.assertEqual(caught.exception.reason, 'gone')

    def test_a_failed_one_is_tried_again_and_kept_over_a_restart(self):
        self.g.sync()
        self.home.away = OSError('down')
        self.put(None, 'ppotato', 'Sweet Potatoes', 2, 'lb')
        g = self.model()
        rows = {r['name']: r for r in self.cart(g)['rows']}
        self.assertEqual((rows['Sweet Potatoes']['going'], rows['Sweet Potatoes']['why'], len(g.waiting)), ('going', None, 1))
        self.home.away = None
        g.sync()
        self.assertEqual([p['state'] for p in self.home.state['cart']['pending'] if p['name'] == 'Sweet Potatoes'], ['waiting'])

    def test_an_order_from_the_cart_is_named(self):
        self.g.sync()
        self.assertEqual(self.cart()['as_listed'], ['o1219'])
        for o in self.home.orders['orders']:
            del o['fromCart']
        self.home.orders['revision'] = self.home.state['orders'] = 9
        self.home.state['revision'] += 1
        self.g.sync()
        self.assertEqual(self.cart()['as_listed'], [])


class Sessions(hd.Sessions):
    """hd.Sessions' TLS gateway, with groceries in place of the weather."""
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.home = RupertHome()
        self.g = groceries.Groceries(CONFIG, str(self.root / 'groceries-state.json'))
        self.g.opener = self.home
        self.gateway = server.Gateway({'test-tablet': self.token, 'tablet-b': self.token_b}, hd.INTERFACE, groceries=self.g)

    async def tablet(self, *args):
        reader = await self.session(TAKES, *args)
        return reader

    async def until(self, reader, kind):
        for _ in range(20):
            frame = await hd.read(reader)
            if frame['type'] == kind:
                return frame
        self.fail(kind)

    async def test_two_tablets_see_one_change_and_a_photo_comes_in_parts(self):
        real = asyncio.open_connection
        made = []

        async def noted(*args, **kwargs):
            made.append(await real(*args, limit=2 ** 18, **kwargs))
            return made[-1]
        asyncio.open_connection = noted
        self.addCleanup(setattr, asyncio, 'open_connection', real)
        one, two = await self.tablet(), await self.tablet('tablet-b', self.token_b)
        self.assertEqual((await hd.read(one))['type'], 'pong')
        poll = asyncio.create_task(self.gateway.caps['groceries'].tasks()[0])
        self.addCleanup(poll.cancel)
        plan = await self.until(one, 'groceries')
        await self.until(one, 'groceries_list')
        await self.until(two, 'groceries_list')

        async def send(message):
            made[0][1].write(json.dumps({'v': 1, **message}).encode() + b'\n')
            await made[0][1].drain()
        await send({'type': 'groceries_change', 'id': str(uuid.uuid4()), 'do': 'set', 'item': 'icrackers', 'in': False, 'quantity': 1})
        for reader in (one, two):
            row = (await self.until(reader, 'groceries'))['plan']['items'][0]
            self.assertEqual((row['id'], row['in']), ('icrackers', False))
        await send({'type': 'groceries_change', 'id': str(uuid.uuid4()), 'do': 'line', 'line': 'lnobody', 'quantity': 0})
        self.assertEqual((await self.until(one, 'groceries_refused'))['reason'], 'gone')
        await send({'type': 'groceries_find', 'text': 'rizo', 'store': False})
        self.assertEqual(len((await self.until(one, 'groceries_found'))['products']), 2)
        await send({'type': 'groceries_picture_get', 'picture': plan['plan']['items'][0]['picture']})
        parts = [await self.until(one, 'groceries_picture') for _ in range(3)]
        self.assertEqual(b''.join(base64.b64decode(p['data']) for p in parts), JPEG)
        await send({'type': 'groceries_find', 'text': 'plant', 'store': True})
        self.assertEqual((await self.until(one, 'groceries_found'))['state'], 'looking')
        for _ in range(100):
            if self.home.state['looks'][0]['text'] == 'plant':
                break
            await asyncio.sleep(.05)
        self.home.state['looks'][0].update(state='done', products=['pbars'])
        self.home.state['revision'] += 1
        self.gateway.caps['groceries'].soon()
        self.assertEqual((await self.until(one, 'groceries_found'))['state'], 'done')

    async def test_only_a_tablet_that_takes_the_other_shops_is_told_of_them(self):
        made, real = [], asyncio.open_connection

        async def noted(*args, **kwargs):
            made.append(await real(*args, limit=2 ** 18, **kwargs))
            return made[-1]
        asyncio.open_connection = noted
        self.addCleanup(setattr, asyncio, 'open_connection', real)
        old, new = await self.tablet(), await self.session(TAKES_ALL, 'tablet-b', self.token_b)
        poll = asyncio.create_task(self.gateway.caps['groceries'].tasks()[0])
        self.addCleanup(poll.cancel)
        self.assertEqual(len((await self.until(new, 'groceries_shops'))['orders']), 3)

        async def send(message):
            made[1][1].write(json.dumps({'v': 1, **message}).encode() + b'\n')
            await made[1][1].drain()
        await send({'type': 'groceries_order_get', 'id': 'o1205'})
        self.assertEqual((await self.until(new, 'groceries_order'))['items'][0]['paid'], 978)
        await send({'type': 'groceries_day', 'id': str(uuid.uuid4()), 'day': '2026-12-17'})
        self.assertIsNone((await self.until(new, 'groceries_shops'))['suggest'])
        seen = []
        while True:
            frame = await hd.read(old)
            seen.append(frame['type'])
            if frame['type'] == 'groceries' and frame['plan']['day'] == '2026-12-17':
                break
        self.assertNotIn('groceries_shops', seen)

    async def test_only_a_tablet_that_takes_the_cart_is_told_of_it_and_each_change_is_its_own(self):
        made, real = [], asyncio.open_connection

        async def noted(*args, **kwargs):
            made.append(await real(*args, limit=2 ** 18, **kwargs))
            return made[-1]
        asyncio.open_connection = noted
        self.addCleanup(setattr, asyncio, 'open_connection', real)
        old, new = await self.tablet(), await self.session(TAKES_CART, 'tablet-b', self.token_b)
        poll = asyncio.create_task(self.gateway.caps['groceries'].tasks()[0])
        self.addCleanup(poll.cancel)
        self.assertEqual((await self.until(new, 'groceries_cart'))['state'], 'read')

        async def send(message):
            made[1][1].write(json.dumps({'v': 1, **message}).encode() + b'\n')
            await made[1][1].drain()
        good, bad = str(uuid.uuid4()), str(uuid.uuid4())
        await send({'type': 'groceries_cart_set', 'changes': [{'id': good, 'row': None, 'product': 'pcrackers', 'name': 'Rizo Fresh Stacks The Original Crackers', 'quantity': 1, 'unit': 'each'},
                                                              {'id': bad, 'row': 'cnobody', 'product': None, 'name': 'Gone', 'quantity': 0, 'unit': 'each'}]})
        refused = await self.until(new, 'groceries_refused')
        self.assertEqual((refused['id'], refused['reason']), (bad, 'gone'))
        cart = await self.until(new, 'groceries_cart')
        self.assertIn(('Rizo Fresh Stacks The Original Crackers', 'going'), [(r['name'], r['going']) for r in cart['rows']])
        seen = []
        while True:
            frame = await hd.read(old)
            seen.append(frame['type'])
            if frame['type'] == 'groceries' and frame['waiting'] == 1:
                break
        self.assertNotIn('groceries_cart', seen)

    # hd.Sessions' own tests are about the weather.
    test_only_a_tablet_that_takes_it_is_told_then_once_for_each_change = None
    test_before_anything_has_arrived_nothing_is_sent = None
    test_a_gateway_without_weather_still_takes_the_tablet = None
    test_the_poll_fetches_tells_and_waits_about_a_minute = None


if __name__ == '__main__':
    unittest.main()
