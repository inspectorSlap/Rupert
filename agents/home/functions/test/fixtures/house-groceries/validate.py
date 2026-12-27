"""house-groceries-v1 in executable form (house-groceries-v1.md is the text). Standard library, no I/O.

    state(raw_bytes)          -> the checked answer of GET /groceries, or raises Invalid(code); a second argument is
                                 the store's Pictures
    orders(raw_bytes)         -> the checked answer of GET /groceries/orders
    changes(raw_bytes)        -> the checked body of POST /groceries (with `cart_set`, new 2026-12-20)
    results(raw_bytes, ids)   -> the checked answer to it, one for each id in order

Every rejection is an Invalid with a short stable code that never holds content."""
import json
import re
from datetime import datetime
from urllib.parse import urlsplit

STATE_BYTES = 262144
CHANGE_BYTES = 16384
ITEMS, LINES, PRODUCTS, LOOKS, FOUND, KIN, CHANGES = 80, 120, 400, 4, 12, 4, 20
LATER, DUE, ORDERS, BOUGHT = 2, 6, 30, 150
CART_ROWS, PENDING = 150, 80                    # new 2026-12-20: the Instacart cart as it was read, and what tablets asked of it
CART_STATES = ('read', 'never', 'failed')
PENDING_STATES = ('waiting', 'sending', 'done', 'failed')
SECTIONS = ('check', 'fresh', 'ahead', 'usual', 'adds', 'maybe')
UNITS = ('each', 'lb')
REASONS = ('gone', 'invalid', 'limit')
ID = r'[a-z][a-z0-9]{3,40}'
UUID = r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'


class Invalid(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def need(ok, code):
    if not ok:
        raise Invalid(code)


class Pictures:
    """The one place a store's photos may come from, and a setting: with none, no photo is taken. It is
    https, this host, and a file under this path. `small` is what is added to an address for a picture of about 400 pixels,
    in a kind the tablet's Qt reads."""
    def __init__(self, host, path, small='', name=r'[A-Za-z0-9_-]+([./][A-Za-z0-9_-]+){0,8}'):
        need(all(isinstance(v, str) for v in (host, path, small)) and re.fullmatch(r'[a-z0-9-]+(\.[a-z0-9-]+)+', host)
             and re.fullmatch(r'/([A-Za-z0-9_-]+/)*', path) and re.fullmatch(r'(\?[A-Za-z0-9=&_.-]{1,100})?', small), 'pictures')
        self.host, self.path, self.small = host, path, small
        self.pattern = re.compile(re.escape(path) + name)


def _pairs(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out, 'duplicate-key')
        out[key] = value
    return out


def _constant(_):
    raise Invalid('number')


def parse(raw, most):
    need(isinstance(raw, bytes) and len(raw) <= most, 'size')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=_pairs, parse_constant=_constant)
    except Invalid:
        raise
    except (ValueError, RecursionError):
        raise Invalid('json') from None


def fields(value, *names):
    need(isinstance(value, dict) and set(value) == set(names), 'fields')


def text(value, most, least=1):
    need(isinstance(value, str) and least <= len(value) <= most and value.isprintable() and value == value.strip(), 'text')


def whole(value, least, most):
    need(type(value) is int and least <= value <= most, 'number')


def amount(value, least=0.1):
    """A quantity: at most 999, to a tenth."""
    need(type(value) in (int, float) and least <= value <= 999 and abs(value * 10 - round(value * 10)) < 1e-6, 'quantity')


def ident(value, pattern=ID):
    need(isinstance(value, str) and re.fullmatch(pattern, value), 'id')


def moment(value):
    need(isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', value), 'time')
    try:
        datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ')
    except ValueError:
        raise Invalid('time') from None


def day(value):
    need(isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', value), 'day')
    try:
        datetime.strptime(value, '%Y-%m-%d')
    except ValueError:
        raise Invalid('day') from None


def maybe(check, value, *rest):
    if value is not None:
        check(value, *rest)


def rows(value, most):
    need(isinstance(value, list) and len(value) <= most, 'rows')
    return value


def unique(ids):
    need(len(set(ids)) == len(ids), 'repeated')


def picture(value, store=None):
    need(store is not None and isinstance(value, str) and len(value) <= 300 and value.isascii() and value.isprintable(), 'picture')
    url = urlsplit(value)
    need(url.scheme == 'https' and url.netloc == store.host and not url.query and not url.fragment
         and store.pattern.fullmatch(url.path), 'picture')


def when(row):
    """When a thing is needed, if not simply at the shop."""
    maybe(day, row['by'])
    need(type(row['wait']) is bool and not (row['wait'] and row['by'] is not None), 'when')
    maybe(text, row['whenWhy'], 160)
    need(row['whenWhy'] is None or row['wait'] or row['by'] is not None, 'when')


def state(raw, store=None):
    s = parse(raw, STATE_BYTES)
    # An answer has all of what came on 2026-12-14 or none of it, so either side could go first.
    full = isinstance(s, dict) and 'later' in s
    more = lambda *names: names if full else ()
    # The cart (new 2026-12-20) is there or not, by itself.
    carted = isinstance(s, dict) and 'cart' in s
    fields(s, 'version', 'revision', 'at', 'plan', 'list', 'products', 'looks', *more('later', 'orders'), *(('cart',) if carted else ()))
    need(type(s['version']) is int and s['version'] == 1, 'version')
    whole(s['revision'], 1, 2**53 - 1)
    moment(s['at'])
    known = set()
    for p in rows(s['products'], PRODUCTS):
        fields(p, 'id', 'name', 'size', 'usualCents', 'bestCents', 'nowCents', 'nowAt', 'dated', 'regularCents', 'saleEnds', 'picture', 'weeksBought', 'weeks', 'lastBought', 'kin')
        ident(p['id'])
        text(p['name'], 200)
        maybe(text, p['size'], 24)
        for cents in ('usualCents', 'bestCents', 'nowCents', 'regularCents'):
            maybe(whole, p[cents], 0, 1000000)
        maybe(moment, p['nowAt'])
        need(type(p['dated']) is bool and (not p['dated'] or p['nowCents'] is not None and p['nowAt'] is not None), 'dated')
        maybe(day, p['saleEnds'])
        maybe(picture, p['picture'], store)
        whole(p['weeksBought'], 0, 5000)
        whole(p['weeks'], 0, 5000)
        maybe(day, p['lastBought'])
        for k in rows(p['kin'], KIN):
            ident(k)
        known.add(p['id'])
    need(len(known) == len(s['products']), 'repeated')

    def product(value):
        need(isinstance(value, str) and value in known, 'product')
    for p in s['products']:
        for k in p['kin']:
            product(k)
    plan = s['plan']
    if plan is not None:
        fields(plan, 'day', 'state', 'headline', 'listed', 'items', *more('suggest'))
        day(plan['day'])
        need(plan['state'] in ('ready', 'making'), 'state')
        maybe(text, plan['headline'], 200)
        need(type(plan['listed']) is bool, 'listed')
        if full and plan['suggest'] is not None:
            fields(plan['suggest'], 'day', 'why')
            day(plan['suggest']['day'])
            need(plan['suggest']['day'] != plan['day'], 'suggest')
            text(plan['suggest']['why'], 160)
        for i in rows(plan['items'], ITEMS):
            fields(i, 'id', 'product', 'name', 'section', 'in', 'quantity', 'unit', 'why', 'keepsDays', 'swap', 'weeks', 'new', *more('by', 'wait', 'whenWhy'))
            ident(i['id'])
            maybe(product, i['product'])
            text(i['name'], 200)
            need(i['section'] in SECTIONS and type(i['in']) is bool and type(i['new']) is bool and i['unit'] in UNITS, 'item')
            amount(i['quantity'])
            maybe(text, i['why'], 160)
            maybe(whole, i['keepsDays'], 1, 6)
            maybe(product, i['swap'])
            maybe(whole, i['weeks'], 2, 52)
            if full:
                when(i)
        unique([i['id'] for i in plan['items']])
    for line in rows(s['list'], LINES):
        fields(line, 'id', 'product', 'name', 'quantity', 'unit', 'addedAt', *more('by', 'wait', 'whenWhy'))
        ident(line['id'])
        maybe(product, line['product'])
        text(line['name'], 200)
        amount(line['quantity'])
        need(line['unit'] in UNITS, 'unit')
        moment(line['addedAt'])
        if full:
            when(line)
    unique([line['id'] for line in s['list']])
    for look in rows(s['looks'], LOOKS):
        fields(look, 'id', 'text', 'state', 'products')
        ident(look['id'], UUID)
        text(look['text'], 80, 2)
        need(look['state'] in ('looking', 'done', 'failed'), 'look')
        for p in rows(look['products'], FOUND):
            product(p)
        need(look['state'] == 'done' or not look['products'], 'look')
    if full:
        last = plan['day'] if plan is not None else ''
        for shop in rows(s['later'], LATER):
            fields(shop, 'day', 'due')
            day(shop['day'])
            need(shop['day'] > last, 'later')
            last = shop['day']
            for p in rows(shop['due'], DUE):
                product(p)
            unique(shop['due'])
        maybe(whole, s['orders'], 1, 2**53 - 1)
    if carted:
        cart(s['cart'], product)
    return s


def cart(c, product):
    """The Instacart cart as RupertHome last read it, and what the tablets asked of it (new 2026-12-20)."""
    fields(c, 'readAt', 'state', 'rows', 'pending')
    need(c['state'] in CART_STATES, 'cart')
    maybe(moment, c['readAt'])
    # `never`: not read yet. `read`: read at `readAt`. `failed`: the last read did not work; the rows are those of `readAt`.
    need((c['state'] == 'never') == (c['readAt'] is None) or c['state'] == 'failed', 'cart')
    for r in rows(c['rows'], CART_ROWS):
        fields(r, 'id', 'product', 'name', 'size', 'quantity', 'unit')
        ident(r['id'])
        maybe(product, r['product'])
        text(r['name'], 200)
        maybe(text, r['size'], 24)
        amount(r['quantity'])
        need(r['unit'] in UNITS, 'unit')
    need(c['readAt'] is not None or not c['rows'], 'cart')
    unique([r['id'] for r in c['rows']])
    for p in rows(c['pending'], PENDING):
        fields(p, 'change', 'do', 'row', 'product', 'name', 'quantity', 'unit', 'state', 'why')
        ident(p['change'], UUID)
        need(p['do'] == 'set', 'do')
        maybe(ident, p['row'])
        maybe(ident, p['product'])
        text(p['name'], 200)
        amount(p['quantity'], 0)
        need(p['unit'] in UNITS, 'unit')
        need(p['state'] in PENDING_STATES, 'pending')
        maybe(text, p['why'], 160)
        need(p['why'] is None or p['state'] == 'failed', 'pending')
    unique([p['change'] for p in c['pending']])


def orders(raw):
    s = parse(raw, STATE_BYTES)
    fields(s, 'version', 'revision', 'orders')
    need(type(s['version']) is int and s['version'] == 1, 'version')
    whole(s['revision'], 1, 2**53 - 1)
    last = None
    # `fromCart` (new 2026-12-20) is on every order or on none.
    marked = isinstance(s['orders'], list) and bool(s['orders']) and isinstance(s['orders'][0], dict) and 'fromCart' in s['orders'][0]
    for o in rows(s['orders'], ORDERS):
        fields(o, 'id', 'day', 'store', 'items', *(('fromCart',) if marked else ()))
        if marked:
            need(type(o['fromCart']) is bool, 'order')
        ident(o['id'])
        day(o['day'])
        need(last is None or o['day'] <= last, 'order')
        last = o['day']
        text(o['store'], 40)
        for i in rows(o['items'], BOUGHT):
            fields(i, 'product', 'name', 'quantity', 'unit', 'paidCents')
            maybe(ident, i['product'])
            text(i['name'], 200)
            amount(i['quantity'])
            need(i['unit'] in UNITS, 'unit')
            maybe(whole, i['paidCents'], 0, 1000000)
    unique([o['id'] for o in s['orders']])
    return s


CHANGE = {'set': ('item', 'in', 'quantity'), 'swap': ('item', 'product'), 'to_list': ('day',),
          'want': ('product', 'name', 'quantity'), 'line': ('line', 'quantity'), 'look': ('text',), 'day': ('day',),
          'cart_set': ('row', 'product', 'name', 'quantity', 'unit')}


def change(c):
    need(isinstance(c, dict) and isinstance(c.get('do'), str) and c['do'] in CHANGE, 'do')
    fields(c, 'id', 'at', 'do', *CHANGE[c['do']])
    ident(c['id'], UUID)
    moment(c['at'])
    do = c['do']
    if do == 'set':
        ident(c['item'])
        need(type(c['in']) is bool, 'in')
        amount(c['quantity'])
    elif do == 'swap':
        ident(c['item'])
        ident(c['product'])
    elif do in ('to_list', 'day'):
        day(c['day'])
    elif do == 'want':
        maybe(ident, c['product'])
        text(c['name'], 200)
        amount(c['quantity'])
    elif do == 'line':
        ident(c['line'])
        amount(c['quantity'], 0)
    elif do == 'cart_set':
        maybe(ident, c['row'])
        maybe(ident, c['product'])
        text(c['name'], 200)
        amount(c['quantity'], 0)
        need(c['unit'] in UNITS, 'unit')
    else:
        text(c['text'], 80, 2)
    return c


def changes(raw):
    body = parse(raw, CHANGE_BYTES)
    fields(body, 'version', 'changes')
    need(type(body['version']) is int and body['version'] == 1, 'version')
    need(isinstance(body['changes'], list) and 1 <= len(body['changes']) <= CHANGES, 'rows')
    unique([change(c)['id'] for c in body['changes']])
    return body


def results(raw, ids):
    body = parse(raw, CHANGE_BYTES)
    fields(body, 'version', 'results')
    need(type(body['version']) is int and body['version'] == 1, 'version')
    need(isinstance(body['results'], list) and len(body['results']) == len(ids), 'rows')
    for wanted, r in zip(ids, body['results']):
        need(isinstance(r, dict) and r.get('id') == wanted, 'id')
        if r.get('state') == 'done':
            fields(r, 'id', 'state')
        else:
            fields(r, 'id', 'state', 'reason')
            need(r['state'] == 'refused' and r['reason'] in REASONS, 'state')
    return body['results']
