"""The recipes themselves: one JSON file each, kept until a person removes it, whatever becomes of the page it came
from. Nothing is ever only overwritten: what a change replaces goes to versions/, what is removed to removed/ (and can
be put back). Files are written whole or not at all."""
import json, os, re, secrets, tempfile, threading, time
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from .extract import clean

ID = r'r[0-9a-f]{16}'
MOST = 2000                 # recipes kept
VERSIONS = 20               # of one recipe
FIELDS = {'id', 'rev', 'name', 'serves', 'time', 'ingredients', 'steps', 'url', 'added', 'shown', 'edited'}


class Full(ValueError):
    pass


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def address(url):
    """Where it came from, without what only tracks the reader; '' for none."""
    if not isinstance(url, str) or not re.fullmatch(r'https?://[!-~]{1,2000}', url):
        return ''
    p = urlsplit(url)
    query = [(k, v) for k, v in parse_qsl(p.query) if not re.match(r'(?i)utm_|fbclid|gclid|gad_|srsltid|mc_', k)]
    return urlunsplit((p.scheme, p.netloc.rsplit('@', 1)[-1], p.path, urlencode(query), ''))


def write(path, value):
    fd, name = tempfile.mkstemp(prefix='.new-', dir=path.parent)        # mode 600
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(value, f, ensure_ascii=False, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, path)
    except BaseException:
        os.unlink(name)
        raise
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Store:
    def __init__(self, directory, changed=lambda: None, log=lambda event: None):
        self.home, self.changed, self.lock = Path(directory), changed, threading.RLock()
        for part in ('recipes', 'removed', 'versions'):
            (self.home / part).mkdir(mode=0o700, exist_ok=True)
        self.kept, self.removed = self.load('recipes', log), self.load('removed', log)
        # What was last sent to the kitchen: `n` goes up with each, so a tablet knows a new one from one it has seen.
        try:
            sent = json.loads((self.home / 'sent.json').read_text())
            self.sent = sent if set(sent) == {'id', 'n', 'at'} and type(sent['n']) is int else None
        except (OSError, ValueError, TypeError):
            self.sent = None
        self.key = self.make_key()

    def load(self, part, log):
        out = {}
        for path in sorted((self.home / part).glob('*.json')):
            try:
                one = json.loads(path.read_text(encoding='utf-8'))
                if set(one) != FIELDS or not re.fullmatch(ID, one['id']) or path.stem != one['id']:
                    raise ValueError
                one.update(clean(one))
                out[one['id']] = one
            except (OSError, ValueError, TypeError):
                log({'event': 'recipe_unreadable', 'file': path.name})          # left where it is
        return out

    def make_key(self):
        """What the Send to kitchen button carries: another page in the browser does not know it."""
        path = self.home / 'key'
        try:
            key = json.loads(path.read_text())
            if re.fullmatch(r'[A-Za-z0-9_-]{32}', key):
                return key
        except (OSError, ValueError, TypeError):
            pass
        key = secrets.token_urlsafe(24)
        write(path, key)
        return key

    def file(self, part, ident):
        return self.home / part / (ident + '.json')

    def aside(self, one):
        """Keep what is about to be replaced."""
        write(self.home / 'versions' / ('%s-%06d.json' % (one['id'], one['rev'])), one)
        for old in sorted((self.home / 'versions').glob(one['id'] + '-*.json'))[:-VERSIONS]:
            old.unlink()

    def show(self, ident):
        with self.lock:
            one = self.kept[ident]
            one = {**one, 'shown': now()}
            write(self.file('recipes', ident), one)
            self.kept[ident] = one
            sent = {'id': ident, 'n': (self.sent or {'n': 0})['n'] + 1, 'at': one['shown']}
            write(self.home / 'sent.json', sent)
            self.sent = sent
        self.changed()
        return one

    def send(self, recipe, url=''):
        """A recipe that was sent: (it, 'new' | 'same' | 'updated' | 'yours'). The same page again is the same recipe;
        one a person has changed here stays as they made it ('yours')."""
        recipe, url = clean(recipe), address(url)
        same = lambda one: all(one[k] == recipe[k] for k in recipe)
        with self.lock:
            there = next((o for o in self.kept.values() if (url and o['url'] == url) or (not url and same(o))), None)
            if there is None:
                how = 'new'
                ident = self.add(recipe, url)['id']
            else:
                ident = there['id']
                how = 'same' if same(there) else 'yours' if there['edited'] else 'updated'
                if how == 'updated':
                    self.replace(there, recipe, edited=False)
            return self.show(ident), how

    def add(self, recipe, url='', edited=False):
        recipe = clean(recipe)
        with self.lock:
            if len(self.kept) >= MOST:
                raise Full('The kitchen has %d recipes, which is all it can keep. Remove one first.' % MOST)
            at = now()
            one = {'id': 'r' + secrets.token_hex(8), 'rev': 1, **recipe, 'url': address(url), 'added': at, 'shown': at, 'edited': edited}
            write(self.file('recipes', one['id']), one)
            self.kept[one['id']] = one
        self.changed()
        return one

    def replace(self, there, recipe, edited):
        self.aside(there)
        one = {**there, **recipe, 'rev': there['rev'] + 1, 'edited': edited}
        write(self.file('recipes', one['id']), one)
        self.kept[one['id']] = one
        return one

    def save(self, ident, recipe, rev=None):
        """A person's own change. `rev`: the one they had open; another change since then is not lost under theirs."""
        recipe = clean(recipe)
        with self.lock:
            there = self.kept[ident]
            if rev is not None and rev != there['rev']:
                raise Full('It was changed somewhere else since you opened it. Open it again to change it.')
            if all(there[k] == recipe[k] for k in recipe):
                return there
            one = self.replace(there, recipe, edited=True)
        self.changed()
        return one

    def move(self, ident, source, target, a, b):
        with self.lock:
            one = source[ident]
            os.replace(self.file(a, ident), self.file(b, ident))
            del source[ident]
            target[ident] = one
        self.changed()
        return one

    def remove(self, ident):
        return self.move(ident, self.kept, self.removed, 'recipes', 'removed')

    def restore(self, ident):
        return self.move(ident, self.removed, self.kept, 'removed', 'recipes')

    def rows(self, most=None):
        """The newest first, by when each was last sent to the kitchen."""
        with self.lock:
            return sorted(self.kept.values(), key=lambda o: (o['shown'], o['added'], o['id']), reverse=True)[:most]
