"""Tells RupertHome, the household's own agent, which recipes are kept here, so Rupert can answer from them
(protocol/house-recipes-v1.md). Only with its private file, home.json: {"base_url", "token"}, RupertHome's "recipes"
credential (tools/ops/make-homedata.py --channel recipes). Without one nothing is sent.

It says something when it starts and when a recipe changes, and at no other time: only a letter that did not arrive is
tried again. The token goes to that one host and never into the log, which has fixed words only.
"""
import json, re, ssl, threading, urllib.error, urllib.request
from pathlib import Path
from urllib.parse import urlsplit

HOST = r'[a-z0-9-]{1,63}\.cloudfunctions\.net'         # as gateway/home_data.py
TOKEN = '[A-Za-z0-9_-]{43,128}'
TIMEOUT = 30
AGAIN, AGAIN_MOST = 60, 3600        # seconds to the next try, doubling
LETTER = 700_000                    # bytes of whole recipes in one letter
SENT = ('id', 'rev', 'name', 'serves', 'time', 'ingredients', 'steps', 'url', 'added')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_config(path):
    """(address, token), None when there is no file, or ValueError, which names neither's value."""
    try:
        config = json.loads(Path(path).read_text())
    except FileNotFoundError:
        return None
    if not isinstance(config, dict) or set(config) != {'base_url', 'token'} or not all(isinstance(v, str) for v in config.values()):
        raise ValueError('home.json: base_url and token')
    url = urlsplit(config['base_url'])
    if url.scheme != 'https' or not re.fullmatch(HOST, url.netloc) or not re.fullmatch('/[a-z]{1,32}', url.path) or url.query or url.fragment:
        raise ValueError("home.json: base_url is not RupertHome's house endpoint")
    if not re.fullmatch(TOKEN, config['token']):
        raise ValueError('home.json: token')
    return config['base_url'] + '/recipes', config['token']


def post(config, letter):
    address, token = config
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))
    request = urllib.request.Request(address, json.dumps(letter, ensure_ascii=False).encode(), {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}, method='POST')
    with opener.open(request, timeout=TIMEOUT) as answer:
        said = json.loads(answer.read(65536))
    if not isinstance(said, dict) or said.get('version') != 1 or not isinstance(said.get('want'), list):
        raise ValueError('answer')
    return said['want']


class Home:
    def __init__(self, store, config, log, post=post):
        self.store, self.config, self.log, self.post = store, config, log, post
        self.woken, self.told, self.said = threading.Event(), None, None

    def wake(self):
        """From any thread: something may have changed."""
        self.woken.set()

    def say(self, word):
        if word != self.said:
            self.said = word
            self.log({'event': 'recipes_home', 'state': word})

    def tell(self):
        """Says what is kept, and sends what RupertHome asks for, until it asks for nothing."""
        want = []
        while True:
            with self.store.lock:
                rows = {o['id']: o for o in self.store.rows()}
            kept = {i: o['rev'] for i, o in rows.items()}
            if not want and kept == self.told:
                return
            whole, size = [], 0
            for one in (rows[i] for i in want if i in rows):
                one = {k: one[k] for k in SENT}
                size += len(json.dumps(one, ensure_ascii=False).encode())
                if whole and size > LETTER:
                    break
                whole.append(one)
            asked, want = want, self.post(self.config, {'version': 1, 'kept': [{'id': i, 'rev': r} for i, r in kept.items()], 'recipes': whole})
            if not want:
                self.told = kept
                return
            if whole and want == asked:
                raise ValueError('asked for the same again')

    def run(self):
        wait = None
        self.wake()
        while True:
            self.woken.wait(wait)
            self.woken.clear()
            try:
                self.tell()
                wait = None
                self.say('live')
            except urllib.error.HTTPError as error:
                error.close()
                self.say('credential_refused' if error.code in (401, 403) else 'refused')
                wait = min(AGAIN_MOST, wait * 2 if wait else AGAIN)
            except (OSError, ValueError):
                self.say('unreachable')
                wait = min(AGAIN_MOST, wait * 2 if wait else AGAIN)
            except Exception:           # whatever else: the page and the kitchen go on
                self.say('error')
                wait = AGAIN_MOST

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()


def connect(store, path, log):
    """The one that tells RupertHome, or None where this house has none."""
    try:
        config = read_config(path) if path else None
    except (OSError, ValueError):
        log({'event': 'recipes_home', 'state': 'file_refused'})
        return None
    return Home(store, config, log) if config else None
