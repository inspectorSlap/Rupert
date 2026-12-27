"""The house's groceries, between RupertHome and this gateway's tablets.

RupertHome (Google Cloud) holds the plan, the list and the products; this asks it over the house's own
dial-out (protocol/groceries/house-groceries-v1.md), checks every answer with that contract's validator
(groceries_house.py, a link to protocol/groceries/validate.py) and keeps the last good one. What a person
changes on a tablet is written down here first (the state file), shown as made at once, and sent on until
RupertHome has answered: over a lost connection, and over a restart. Each change says how something should
be and has an id, so sending one twice does nothing more.

Nothing here orders, and no change means that. The Instacart cart (new 2026-12-20) comes from RupertHome as it was read;
a person's change to it (`cart_set`: this many of this thing) is written down, shown at once as going, and sent on like
the others. Nothing here clears the cart, checks out, or touches an address, a store or a delivery. The private file, groceries.json, owner-only:
{"base_url", "token"}, RupertHome's `groceries` credential for this house, and `pictures` for a store
with photos: {"host", "path", "small"}, where its photos are and what asks for a small one. Photos come from
that one host, are held in memory only, and their addresses never reach a tablet. A log line is a fixed
word: never a product, a text, the address or the credential.
"""
import base64, collections, hashlib, json, os, re, ssl, stat, tempfile, threading, time, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path
import groceries_house as house
import protocol_validators as pv
from home_data import NoRedirect, parse_config

C = pv.CONSTANTS
INTERVAL, SOON, LOOKING, LOOK_MOST = 60, 12, 4, 150     # seconds: between fetches, with changes waiting, while the store is searched, and how long that lasts
TIMEOUT = 12
WAITING_MOST = C['groceries_waiting_most']
FRAME_MOST = 64000                                       # of 65,536: what one frame may take
PICTURES_HELD = 48
KEPT_BYTES = house.STATE_BYTES + 400000


def utc(now=None):
    return (now or datetime.now(timezone.utc)).strftime('%Y-%m-%dT%H:%M:%SZ')


def handle_of(address):
    return base64.urlsafe_b64encode(hashlib.sha256(b'grocery:' + address.encode()).digest()[:12]).decode()


def size_of(frame):
    return len(json.dumps(frame, separators=(',', ':'), ensure_ascii=False).encode())


def words(text):
    return re.findall(r'[^\W_]+', text.casefold())


class Refused(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


class Groceries:
    """The model. Its methods are quick and take the lock, except sync() and picture(), which wait on the
    network and are only called from a worker thread."""
    def __init__(self, config, state, now=None, monotonic=time.monotonic):
        self.store = None                               # no store, no photos
        if isinstance(config, dict) and 'pictures' in config:
            where = config['pictures']
            if not isinstance(where, dict) or not {'host', 'path'} <= set(where) <= {'host', 'path', 'small'}:
                raise ValueError('groceries: pictures is host, path and optionally small')
            self.store = house.Pictures(**where)
            config = {k: v for k, v in config.items() if k != 'pictures'}
        self.base, self.token = parse_config(config)
        self.path = Path(state)
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.monotonic = monotonic
        self.lock = threading.RLock()
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.etag = None
        self.said = None
        self.live = False
        self.told = None                                # the last checked answer
        self.fetched = None
        self.past = None                                # the past orders, as RupertHome last gave them: not kept over a restart
        self.waiting = []                               # changes not yet answered, oldest first
        self.settled = []                               # answered `done`; shown until the next answer holds them
        self.looked = {}                                # a store search's id -> [its text, when it was asked]
        self.pictures = collections.OrderedDict()       # handle -> bytes ('' none), newest last
        self.addresses = {}
        self.load()

    def say(self, outcome):
        if outcome != self.said:
            self.said = outcome
            print(json.dumps({'event': 'groceries', 'state': outcome}), flush=True)

    # ---- kept across a restart ------------------------------------------------------------------------
    def load(self):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError:
            return
        try:
            with os.fdopen(fd, 'rb') as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077 or info.st_size > KEPT_BYTES:
                    raise ValueError('unsafe file')
                kept = json.loads(stream.read(KEPT_BYTES + 1))
            if not isinstance(kept, dict) or set(kept) != {'version', 'told', 'fetched', 'changes'} or kept['version'] != 1 or not isinstance(kept['changes'], list):
                raise ValueError('schema')
            changes = [house.change(c) for c in kept['changes'][:WAITING_MOST]]
            told = None
            if kept['told'] is not None:
                house.moment(kept['fetched'])
                told = house.state(json.dumps(kept['told'], ensure_ascii=False).encode(), self.store)
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            self.say('kept_copy_refused')
            return
        self.waiting = changes
        if told is not None:
            self.take(told, kept['fetched'])

    def save(self):
        kept = {'version': 1, 'told': self.told, 'fetched': self.fetched, 'changes': self.waiting}
        name = None
        try:
            fd, name = tempfile.mkstemp(prefix='.groceries-', suffix='.tmp', dir=self.path.parent)      # mode 600
            with os.fdopen(fd, 'wb') as stream:
                stream.write(json.dumps(kept, ensure_ascii=False, separators=(',', ':')).encode())
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
            return True
        except OSError:
            if name is not None and os.path.exists(name):
                os.unlink(name)
            print(json.dumps({'event': 'groceries_not_kept'}), flush=True)
            return False

    def take(self, told, fetched):
        self.told, self.fetched = told, fetched
        self.products = {p['id']: p for p in told['products']}
        self.addresses = {handle_of(p['picture']): p['picture'] for p in told['products'] if p['picture']}

    # ---- RupertHome -----------------------------------------------------------------------------------
    def request(self, method, body=None, path='/groceries'):
        headers = {'Authorization': 'Bearer ' + self.token, 'Accept': 'application/json'}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        elif self.etag and path == '/groceries':
            headers['If-None-Match'] = self.etag
        asked = urllib.request.Request(self.base + path, data=body, headers=headers, method=method)
        try:
            with self.opener.open(asked, timeout=TIMEOUT) as response:
                if response.status != 200 or response.headers.get_content_type() != 'application/json':
                    raise ValueError('answer')
                return response.read(house.STATE_BYTES + 1), response.headers.get('ETag')
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            if code == 304 and 'If-None-Match' in headers:
                return None, self.etag
            raise Refused('credential_refused' if code in (401, 403) else 'refused') from None

    def sync(self):
        """Send what is waiting, then read. Never raises. True when a tablet has something new to see;
        `refused` holds [(change id, reason)] of changes that will not happen."""
        refused = []
        changed = False
        was = self.live
        try:
            while True:
                with self.lock:
                    batch = [dict(c) for c in self.waiting[:house.CHANGES]]
                if not batch:
                    break
                raw, _ = self.request('POST', json.dumps({'version': 1, 'changes': batch}, ensure_ascii=False).encode())
                results = house.results(raw, [c['id'] for c in batch])
                with self.lock:
                    done = {r['id'] for r in results}
                    sent = {c['id']: c for c in batch}
                    # One whose amount was changed again meanwhile has a new id, so it is still waiting.
                    self.waiting = [c for c in self.waiting if c['id'] not in done]
                    self.settled += [sent[r['id']] for r in results if r['state'] == 'done']
                    refused += [(r['id'], r['reason']) for r in results if r['state'] == 'refused']
                    for i, _ in refused:
                        if i in self.looked:            # a search that will not happen: say so now, not when its time is up
                            self.looked[i][1] = float('-inf')
                    self.etag = None
                    self.save()
                changed = True
            raw, tag = self.request('GET')
            with self.lock:
                if raw is not None:
                    told = house.state(raw, self.store)
                    if self.told is not None and told['revision'] < self.told['revision']:
                        raise house.Invalid('revision')
                    changed = changed or self.told is None or told != self.told
                    self.take(told, utc(self.now()))
                    self.etag = tag if isinstance(tag, str) and re.fullmatch('"[A-Za-z0-9_-]{1,128}"', tag) else None
                    self.save()
                else:
                    self.fetched = utc(self.now())
                changed = changed or bool(self.settled)
                self.settled = []
                for look in self.told['looks']:
                    if look['state'] != 'looking' and look['id'] in self.looked:
                        changed = True
            self.live = True
            changed = self.sync_orders() or changed
            self.say('live')
        except Refused as problem:
            self.live = False
            self.etag = None
            self.say(problem.reason)
        except house.Invalid as problem:
            self.live = False
            self.etag = None
            self.say('answer_' + problem.code)
        except (OSError, ValueError):
            self.live = False
            self.say('unreachable')
        except Exception:                               # whatever else: the room's other capabilities go on
            self.live = False
            self.say('error')
        self.refused = refused
        return changed or was != self.live or bool(refused)

    def sync_orders(self):
        """The past orders, when RupertHome says there are other ones. A failure keeps the last ones, and is asked again next time."""
        wanted = self.told.get('orders')
        if wanted == (self.past and self.past['revision']):
            return False
        past = None
        if wanted is not None:
            try:
                past = house.orders(self.request('GET', path='/groceries/orders')[0])
            except (Refused, house.Invalid, OSError, ValueError) as problem:
                if not self.orders_missed:
                    print(json.dumps({'event': 'groceries_orders', 'state': problem.reason if isinstance(problem, Refused) else problem.code if isinstance(problem, house.Invalid) else 'unreachable'}), flush=True)
                self.orders_missed = True
                return False
        self.orders_missed = False
        with self.lock:
            self.past = past
        return True

    orders_missed = False
    refused = ()

    def pause(self):
        with self.lock:
            now = self.monotonic()
            self.looked = {i: v for i, v in self.looked.items() if now - v[1] < LOOK_MOST}
            if any(self.look_state(i) == 'looking' for i in self.looked):
                return LOOKING
            return SOON if self.waiting else INTERVAL

    # ---- what a person changed -------------------------------------------------------------------------
    def change(self, message):
        """One groceries_change, checked by the contract. Written down, or Refused with a reason."""
        with self.lock:
            if self.told is None:
                raise Refused('busy')
            do = message['do']
            change = {'id': message['id'], 'at': utc(self.now()), 'do': do, **{k: message[k] for k in house.CHANGE[do]}}
            try:
                house.change(change)
            except house.Invalid:
                raise Refused('invalid') from None
            if any(c['id'] == change['id'] for c in self.waiting + self.settled):
                return                                  # said twice
            plan, lines = self.shown()
            if do in ('set', 'swap'):
                item = next((i for i in (plan or {'items': []})['items'] if i['id'] == change['item']), None)
                if item is None:
                    raise Refused('gone')
                if do == 'swap' and change['product'] not in self.products:
                    raise Refused('gone')
                # The last word about one item is enough.
                self.waiting = [c for c in self.waiting if not (c['do'] == do and c['item'] == change['item'])]
            elif do == 'to_list':
                if plan is None or plan['day'] != change['day']:
                    raise Refused('gone')
            elif do == 'day':
                # One that does not know the word would refuse the whole letter, and everything after it would wait.
                if plan is None or 'later' not in self.told:
                    raise Refused('gone')
                self.waiting = [c for c in self.waiting if c['do'] != 'day']
            elif do == 'want':
                if change['product'] is not None and change['product'] not in self.products:
                    raise Refused('gone')
            elif do == 'cart_set':
                # Not before RupertHome knows the word (it sends the cart): it would refuse the whole letter.
                if 'cart' not in self.told:
                    raise Refused('gone')
                rows = self.told['cart']['rows']
                if change['row'] is not None and not any(r['id'] == change['row'] for r in rows):
                    raise Refused('gone')
                # The last word about one thing is enough. Taken back before it went: nothing goes.
                key = self.thing(change)
                before = [c for c in self.waiting if c['do'] == 'cart_set' and self.thing(c) == key]
                if before:
                    self.waiting = [c for c in self.waiting if c not in before]
                    row = self.cart_row(change, rows)
                    if change['quantity'] == (row['quantity'] if row else 0) and not self.asked_of_house(key):
                        if not self.save():
                            self.waiting += before
                            raise Refused('busy')
                        return
            else:
                line = next((l for l in lines if l['id'] == change['line']), None)
                if line is None:
                    raise Refused('gone')
                if line['waiting']:
                    raise Refused('busy')
                self.waiting = [c for c in self.waiting if not (c['do'] == 'line' and c['line'] == change['line'])]
            if len(self.waiting) >= WAITING_MOST:
                raise Refused('limit')
            self.waiting.append(change)
            if not self.save():
                self.waiting.remove(change)
                raise Refused('busy')

    # ---- the Instacart cart (new 2026-12-20) ----------------------------------------------------------------
    @staticmethod
    def plain(name):
        return ' '.join(words(name))

    @classmethod
    def same(cls, a, b):
        """One thing: by its product when both have one, else by its name."""
        return a['product'] == b['product'] if a['product'] and b['product'] else cls.plain(a['name']) == cls.plain(b['name'])

    @classmethod
    def thing(cls, c):
        return ('row', c['row']) if c['row'] else ('product', c['product']) if c['product'] else ('name', cls.plain(c['name']))

    @classmethod
    def cart_row(cls, c, rows):
        """The cart's row a change is about: the one it names, else the same thing; or None."""
        if c['row']:
            return next((r for r in rows if r['id'] == c['row']), None)
        return next((r for r in rows if cls.same(c, r)), None)

    def asked(self):
        """What tablets asked of the cart, oldest first: [(change, going, why)], going 'going', 'failed' or 'done'."""
        told = self.told['cart']['pending']
        known = {p['change'] for p in told}
        out = [(p, {'waiting': 'going', 'sending': 'going', 'done': 'done', 'failed': 'failed'}[p['state']], p['why']) for p in told]
        return out + [(c, 'going', None) for c in self.settled + self.waiting if c['do'] == 'cart_set' and c['id'] not in known]

    def asked_of_house(self, key):
        """Something about this thing is still on its way (called with the Pi's own unsent ones about it taken out)."""
        return any(self.thing(c) == key and going != 'done' for c, going, _ in self.asked())

    def cart(self):
        """[groceries_cart]: the cart as it will be, for a tablet that takes it; or [] until RupertHome sends it."""
        with self.lock:
            if self.told is None or 'cart' not in self.told:
                return []
            told = self.told['cart']
            plan, lines = self.shown()
            items = plan['items'] if plan else []
            held = [{'id': r['id'], 'row': r['id'], 'product': r['product'], 'name': r['name'], 'size': r['size'], 'quantity': r['quantity'],
                     'held': r['quantity'], 'unit': r['unit'], 'going': None, 'why': None} for r in told['rows']]
            added = {}
            for c, going, why in self.asked():
                row = self.cart_row(c, held)
                if row is None:
                    if c['row']:
                        continue                        # its row has gone from the cart meanwhile
                    key = self.thing(c)
                    row = added.get(key)
                    if row is None:
                        row = added[key] = {'id': 'w' + hashlib.sha256(repr(key).encode()).hexdigest()[:20], 'row': None, 'product': c['product'], 'name': c['name'],
                                            'size': None, 'quantity': 0, 'held': 0, 'unit': c['unit'], 'going': None, 'why': None}
                if going == 'done':                     # the cart as read has it
                    row.update(quantity=row['held'], going=None, why=None)
                else:
                    row.update(quantity=c['quantity'], going=going, why=why)
            rows = []
            for r in held + [a for a in added.values() if a['quantity'] > 0]:
                facts = self.facts(r['product'])
                item = next((i for i in items if self.same(r, i)), None)
                line = next((l for l in lines if self.same(r, l)), None)
                rows.append({**r, **facts, 'size': r['size'] or facts['size'], 'keeps_days': item['keepsDays'] if item else None,
                             'item': item['id'] if item else None, 'line': line['id'] if line and not line['waiting'] else None})
            listed = [o['id'] for o in (self.past['orders'] if self.past else []) if o.get('fromCart')]
            frame = {'v': 1, 'type': 'groceries_cart', 'state': told['state'], 'read_at': told['readAt'], 'rows': rows[:C['groceries_cart_rows_most']],
                     'as_listed': listed[:C['groceries_cart_listed_most']]}
            cut = 0
            while frame['rows'] and size_of(frame) > FRAME_MOST:
                frame['rows'].pop()
                cut += 1
            if cut:
                print(json.dumps({'event': 'groceries_cut', 'rows': cut}), flush=True)
            return [frame]

    def look(self, change_id, text):
        """Have the store searched, once."""
        with self.lock:
            if self.told is None or len(self.waiting) >= WAITING_MOST:
                return False
            change = {'id': change_id, 'at': utc(self.now()), 'do': 'look', 'text': text}
            self.waiting.append(change)
            self.looked[change_id] = [text, self.monotonic()]
            return True

    # ---- what a tablet is shown ------------------------------------------------------------------------
    def shown(self):
        """The plan and the list with every change made, sent or not."""
        told = self.told
        plan = None if told['plan'] is None else {**told['plan'], 'items': [dict(i) for i in told['plan']['items']]}
        lines = [{**l, 'waiting': False} for l in told['list']]
        for c in self.settled + self.waiting:
            do = c['do']
            if do in ('set', 'swap') and plan is not None:
                for item in plan['items']:
                    if item['id'] != c['item']:
                        continue
                    if do == 'set':
                        item['in'], item['quantity'] = c['in'], c['quantity']
                    elif c['product'] in self.products:
                        item.update(product=c['product'], name=self.products[c['product']]['name'], swap=None, keepsDays=None, new=False)
            elif do == 'to_list' and plan is not None and plan['day'] == c['day']:
                plan['listed'] = True
                have = {l['product'] for l in lines if l['product']} | {' '.join(words(l['name'])) for l in lines}
                for item in plan['items']:
                    if item['in'] and item['product'] not in have and ' '.join(words(item['name'])) not in have:
                        lines.append(self.line(c, item['product'], item['name'], item['quantity'], item['unit'], item['id']))
            elif do == 'day' and plan is not None:
                if plan['day'] != c['day']:             # Rupert fits the plan to it; these are the last things he said
                    plan['day'], plan['state'] = c['day'], 'making'
                plan['suggest'] = None
            elif do == 'want':
                lines.append(self.line(c, c['product'], c['name'], c['quantity'], 'each', ''))
            elif do == 'line':
                lines = [l for l in lines if l['id'] != c['line'] or c['quantity'] > 0]
                for line in lines:
                    if line['id'] == c['line']:
                        line['quantity'] = c['quantity']
        return plan, lines[:house.LINES]

    @staticmethod
    def line(change, product, name, quantity, unit, more):
        key = hashlib.sha256((change['id'] + more).encode()).hexdigest()[:20]
        return {'id': 'w' + key, 'product': product, 'name': name, 'quantity': quantity, 'unit': unit, 'addedAt': change['at'], 'waiting': True}

    def facts(self, product):
        """The size, the price (today's, else the last one known: `dated`), its sale and the picture's handle of a product, or
        of a name only."""
        p = self.products.get(product)
        if p is None:
            return {'size': None, 'cents': None, 'regular': None, 'sale_ends': None, 'dated': False, 'picture': None}
        now = p['nowCents']
        return {'size': p['size'], 'cents': now if now is not None else p['usualCents'], 'regular': p['regularCents'], 'sale_ends': p['saleEnds'],
                'dated': p['dated'] or now is None and p['usualCents'] is not None,
                'picture': handle_of(p['picture']) if p['picture'] else None}

    def named(self, product):
        return {'product': product, 'name': self.products[product]['name']}

    def frames(self):
        """[groceries, groceries_list], or [] while nothing has ever been known."""
        with self.lock:
            if self.told is None:
                return []
            plan, lines = self.shown()
            rows = None
            if plan is not None:
                rows = []
                for i in plan['items']:
                    p = self.products.get(i['product'], {})
                    rows.append({'id': i['id'], 'product': i['product'], 'name': i['name'], **self.facts(i['product']), 'section': i['section'], 'in': i['in'],
                                 'quantity': i['quantity'], 'unit': i['unit'], 'usual': p.get('usualCents'), 'best': p.get('bestCents'), 'why': i['why'],
                                 'keeps_days': i['keepsDays'], 'swap': self.named(i['swap']) if i['swap'] else None, 'weeks': i['weeks'],
                                 'bought': p.get('weeksBought', 0), 'of': p.get('weeks', 0), 'kin': [self.named(k) for k in p.get('kin', []) if k != i['product']], 'new': i['new']})
            first = {'v': 1, 'type': 'groceries', 'state': 'live' if self.live else 'away', 'fetched_at': self.fetched, 'waiting': len(self.waiting),
                     'plan': None if plan is None else {'day': plan['day'], 'state': plan['state'], 'headline': plan['headline'], 'listed': plan['listed'], 'items': rows}}
            second = {'v': 1, 'type': 'groceries_list', 'lines': [{'id': l['id'], 'product': l['product'], 'name': l['name'], **self.facts(l['product']), 'quantity': l['quantity'],
                                                                  'unit': l['unit'], 'added_at': l['addedAt'], 'waiting': l['waiting']} for l in lines]}
            for frame, part in ((first, rows), (second, second['lines'])):
                cut = 0
                while part and size_of(frame) > FRAME_MOST:
                    part.pop()
                    cut += 1
                if cut:
                    print(json.dumps({'event': 'groceries_cut', 'rows': cut}), flush=True)
            return [first, second]

    def shops(self):
        """[groceries_shops], what goes with the plan for a tablet that takes it; or [] until RupertHome has sent it."""
        with self.lock:
            if self.told is None or 'later' not in self.told:
                return []
            plan, lines = self.shown()
            when = [{'id': r['id'], 'by': r['by'], 'wait': r['wait'], 'why': r['whenWhy']} for r in (plan['items'] if plan else []) + lines if r.get('by') or r.get('wait')]
            later = [{'day': s['day'], 'due': [self.named(p) for p in s['due']]} for s in self.told['later'] if plan is None or s['day'] > plan['day']]
            orders = []
            for o in self.past['orders'] if self.past else []:
                pictures = [p for p in (self.facts(i['product'])['picture'] for i in o['items']) if p]
                orders.append({'id': o['id'], 'day': o['day'], 'store': o['store'], 'count': len(o['items']), 'cents': sum(i['paidCents'] or 0 for i in o['items']), 'unpriced': sum(i['paidCents'] is None for i in o['items']),
                               'pictures': list(dict.fromkeys(pictures))[:C['groceries_order_pictures_most']]})
            return [{'v': 1, 'type': 'groceries_shops', 'suggest': plan['suggest'] if plan else None, 'later': later, 'when': when[:C['groceries_when_most']], 'orders': orders}]

    def order(self, ident):
        """groceries_order: what was bought in one past order; no items when it is not held."""
        with self.lock:
            held = next((o for o in self.past['orders'] if o['id'] == ident), None) if self.past else None
            rows = []
            for i in held['items'] if held else []:
                facts = self.facts(i['product'])
                rows.append({'product': i['product'] if i['product'] in self.products else None, 'name': i['name'], 'size': facts['size'],
                             'quantity': i['quantity'], 'unit': i['unit'], 'paid': i['paidCents'], 'picture': facts['picture']})
            frame = {'v': 1, 'type': 'groceries_order', 'id': ident, 'items': rows}
            while rows and size_of(frame) > FRAME_MOST:
                rows.pop()
            return frame

    def found(self, text, store=None):
        """groceries_found for what was typed. `store`: the id of its store search."""
        with self.lock:
            products, state = [], 'known'
            if self.told is not None:
                wanted = words(text)
                hits = [p for p in self.told['products'] if wanted and all(any(w.startswith(t) for w in words(p['name'])) for t in wanted)]
                products = [p['id'] for p in hits]
                if store is not None:
                    state = self.look_state(store)
                    look = next((l for l in self.told['looks'] if l['id'] == store), None)
                    if look is not None:
                        products += [p for p in look['products'] if p not in products]
            elif store is not None:
                state = 'failed'
            rows = [{'product': i, 'name': self.products[i]['name'], **self.facts(i)} for i in products[:C['groceries_found_most']]]
            return {'v': 1, 'type': 'groceries_found', 'text': text, 'state': state, 'products': rows}

    def look_state(self, change_id):
        look = next((l for l in self.told['looks'] if l['id'] == change_id), None) if self.told else None
        if look is not None:
            return look['state']
        asked = self.looked.get(change_id)
        return 'looking' if asked is not None and self.monotonic() - asked[1] < LOOK_MOST else 'failed'

    def finished(self):
        """Store searches that have just ended: [(id, text)], each once."""
        with self.lock:
            over = [(i, v[0]) for i, v in self.looked.items() if self.look_state(i) != 'looking']
            for i, _ in over:
                del self.looked[i]
            # One given up is not sent later, when nobody is looking for it any more.
            alive = set(self.looked)
            self.waiting = [c for c in self.waiting if c['do'] != 'look' or c['id'] in alive]
            return over

    # ---- photos ----------------------------------------------------------------------------------------
    def picture(self, handle):
        """A photo's bytes, or b'' when there is none. Held in memory, never on disk."""
        with self.lock:
            if handle in self.pictures:
                self.pictures.move_to_end(handle)
                return self.pictures[handle]
            address = self.addresses.get(handle)
        if address is None:
            return b''
        try:
            with self.opener.open(urllib.request.Request(address + self.store.small, headers={'Accept': 'image/*'}), timeout=TIMEOUT) as response:
                data = response.read(C['groceries_picture_bytes_most'] + 1)
            if len(data) > C['groceries_picture_bytes_most'] or not (data.startswith(b'\xff\xd8\xff') or data.startswith(b'\x89PNG\r\n\x1a\n')
                                                                    or data[:4] == b'RIFF' and data[8:12] == b'WEBP'):
                data = b''
        except (OSError, ValueError):
            return b''                                  # not remembered: the next ask may find it
        with self.lock:
            self.pictures[handle] = data
            while len(self.pictures) > PICTURES_HELD:
                self.pictures.popitem(last=False)
        return data
