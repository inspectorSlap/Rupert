"""rupert-recipes: a page on the home network where a person sends a recipe to the kitchen and keeps the ones they have.

    python3 -m recipes.service --state /var/lib/rupert-recipes --socket /run/rupert-recipes/recipes.sock --port 9459

Two doors. The page (HTTP, the home network only: the Pi's firewall) sends, changes, removes and puts back. The Unix
socket is for the rooms' gateways (gateway/comms_client.py); who may open it is its directory. On that wire, a JSON line each:

    asks      {"n", "do": "hello", "client"} {"n", "do": "get", "id"} {"n", "do": "remove", "id"}
    answers   {"n", "ok": true, "recipe"?}, or {"n", "ok": false}
    tells     {"told": "recipes", "sent", "recipes"}

Anyone at home may use the page, as they may use the tablets. Another web page may not: a change needs the key that
is in this page and in the button it gives out, in a header no other site can send, and only the Pi's own names are answered.
"""
import argparse, asyncio, hmac, ipaddress, json, os, re, signal, socket, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import fetch, home
from .extract import Unreadable, from_page, from_schema, from_text, plain
from .store import ID, Full, Store

BODY_MOST = 1_000_000
LINE_MOST = 65536
ROWS_MOST = 200             # the newest, on a tablet
AT_ONCE = 16                # connections to the page
HERE = Path(__file__).resolve().parent


def own_names(more=(), name=None):
    """What this machine is asked by: its own name, plain and as the home network says it, and any others given."""
    own = (name or socket.gethostname()).lower().split('.')[0]
    return {'localhost', own, own + '.local', *(m.lower().rstrip('.') for m in more)}


NAMES = own_names()


def log(event):
    print(json.dumps(event), flush=True)


def row(one):
    return {'id': one['id'], 'rev': one['rev'], 'name': one['name'], 'serves': one['serves'], 'time': one['time'],
            'ingredients': len(one['ingredients']), 'steps': len(one['steps']), 'shown': one['shown']}


def told(store):
    """What a gateway is told: the newest recipes that fit one line."""
    with store.lock:
        rows, sent = [row(o) for o in store.rows(ROWS_MOST)], store.sent
    if sent is not None and sent['id'] not in store.kept:
        sent = None
    while len(json.dumps(rows, ensure_ascii=False).encode()) > 60000:
        rows = rows[:-10]
    return {'told': 'recipes', 'sent': sent, 'recipes': rows}


# ---- what the page asks -------------------------------------------------------------------------------------
def take(store, asked, page=fetch.page):
    """One thing that was sent: the button's reading of a page, a link, or text. (recipe, how), or Unreadable."""
    url = asked.get('url') if isinstance(asked.get('url'), str) else ''
    title = plain(asked.get('title'), 200)
    text = asked.get('text') if isinstance(asked.get('text'), str) else ''
    if isinstance(asked.get('recipe'), dict):
        return store.send(from_schema({'@type': 'Recipe', **asked['recipe']}), url)
    links = re.findall(r'https?://\S+', text)
    if len(links) == 1 and len(text) - len(links[0]) <= 300 and len(text.strip().splitlines()) <= 3:       # a link, or a title and its link as a phone shares it
        url, found = page(links[0])
        return store.send(from_page(found), url)
    return store.send(from_text(text, title), url)


def act(store, what, asked):
    if what == 'send':
        one, how = take(store, asked)
        log({'event': 'recipe_sent', 'how': how})
        return {'recipe': one, 'how': how}
    if what == 'write':
        one = store.add(asked.get('recipe'), edited=True)
        return {'recipe': store.show(one['id']) if asked.get('show') is True else one}
    ident = asked.get('id')
    if not isinstance(ident, str) or not re.fullmatch(ID, ident):
        raise KeyError
    if what == 'save':
        return {'recipe': store.save(ident, asked.get('recipe'), asked.get('rev'))}
    return {'recipe': {'show': store.show, 'remove': store.remove, 'restore': store.restore}[what](ident)}


def handler(store):
    html = (HERE / 'page.html').read_text(encoding='utf-8')

    class Page(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 20
        server_version, sys_version = 'Rupert', ''

        def log_message(self, *_):
            pass

        def answer(self, code, body, kind='application/json', more=()):
            data = body.encode() if isinstance(body, str) else json.dumps(body, ensure_ascii=False).encode()
            self.send_response(code)
            for k, v in (('Content-Type', kind + '; charset=utf-8'), ('Content-Length', str(len(data))), ('Cache-Control', 'no-store'),
                         ('X-Content-Type-Options', 'nosniff'), ('X-Frame-Options', 'DENY'), ('Referrer-Policy', 'no-referrer'),
                         ('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),
                         ('Connection', 'close')) + tuple(more):
                self.send_header(k, v)
            self.end_headers()
            self.close_connection = True
            if self.command != 'HEAD':
                self.wfile.write(data)

        def ours(self):
            """Asked by one of the Pi's own names or its address, so a foreign name pointed at it gets nothing."""
            host = (self.headers.get('Host') or '').rsplit(':', 1)[0].lower().rstrip('.')
            try:
                ok = host in NAMES or bool(ipaddress.ip_address(host.strip('[]')))
            except ValueError:
                ok = False
            if not ok:
                self.answer(421, {'error': 'Not here.'})
            return ok

        def do_GET(self):
            if not self.ours():
                return
            path = self.path.split('?')[0]
            if path == '/':
                host = self.headers['Host']
                if not re.fullmatch(r'[A-Za-z0-9.:\[\]-]{1,80}', host):
                    return self.answer(400, {'error': 'Not here.'})
                self.answer(200, html.replace('__KEY__', store.key).replace('__HOME__', 'http://' + host), 'text/html')
            elif path == '/api/recipes':
                with store.lock:
                    removed = sorted(store.removed.values(), key=lambda o: o['shown'], reverse=True)[:100]
                self.answer(200, {'recipes': store.rows(), 'removed': [{'id': o['id'], 'name': o['name']} for o in removed], 'sent': store.sent})
            elif path == '/recipes.json':
                self.answer(200, json.dumps(store.rows(), ensure_ascii=False, indent=1), more=(('Content-Disposition', 'attachment; filename="recipes.json"'),))
            else:
                self.answer(404, {'error': 'Not here.'})

        do_HEAD = do_GET

        def do_POST(self):
            if not self.ours():
                return
            key = self.headers.get('X-Rupert-Key') or ''
            size = self.headers.get('Content-Length') or ''
            what = re.fullmatch(r'/api/(send|write|save|show|remove|restore)', self.path)
            if not re.fullmatch(r'\d{1,9}', size) or int(size) > BODY_MOST:
                return self.answer(413, {'error': 'That is too long for one recipe.'})
            body = self.rfile.read(int(size))
            if not what:
                return self.answer(404, {'error': 'Not here.'})
            if not hmac.compare_digest(key.encode(), store.key.encode()):
                return self.answer(403, {'error': 'That button is an old one. Drag the one on this page to your bookmarks bar again.'})
            try:
                asked = json.loads(body)
                if not isinstance(asked, dict):
                    raise ValueError
                self.answer(200, act(store, what[1], asked))
            except (Unreadable, Full) as error:
                self.answer(422, {'error': str(error)})
            except KeyError:
                self.answer(404, {'error': 'That recipe is not here any more.'})
            except (ValueError, TypeError, RecursionError):
                self.answer(400, {'error': 'That could not be read.'})
            except OSError:
                log({'event': 'recipe_not_kept'})
                self.answer(500, {'error': 'The Pi could not keep it. Try again.'})

    return Page


class Web(ThreadingHTTPServer):
    address_family, daemon_threads, request_queue_size = socket.AF_INET6, True, 16

    def __init__(self, *args):
        self.free = threading.BoundedSemaphore(AT_ONCE)
        super().__init__(*args)

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)      # IPv4 too
        super().server_bind()

    def process_request(self, request, address):
        if not self.free.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, address)
        except BaseException:
            self.free.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.free.release()

    def handle_error(self, request, address):
        pass                    # a browser that went away


# ---- the gateways' socket ------------------------------------------------------------------------------------
class Door:
    def __init__(self, store):
        self.store, self.open, self.loop = store, set(), None

    def changed(self):
        """From any thread."""
        if self.loop is not None:
            self.loop.call_soon_threadsafe(self.tell)

    def tell(self):
        frame = told(self.store)
        for writer in list(self.open):
            self.put(writer, frame)

    def put(self, writer, frame):
        if writer.transport.get_write_buffer_size() > 1_000_000:
            writer.close()
        elif not writer.is_closing():
            writer.write(json.dumps(frame, ensure_ascii=False, separators=(',', ':')).encode() + b'\n')

    async def client(self, reader, writer):
        try:
            while True:
                line = await reader.readline()
                if not line.endswith(b'\n'):
                    return
                ask = json.loads(line)
                do, ident = ask.get('do'), ask.get('id')
                answer = {'n': ask['n'], 'ok': False}
                if do == 'hello':
                    answer['ok'] = True
                    self.open.add(writer)
                elif isinstance(ident, str) and ident in self.store.kept:
                    if do == 'get':
                        one = self.store.kept[ident]
                        answer.update(ok=True, recipe={k: one[k] for k in ('id', 'rev', 'name', 'serves', 'time', 'ingredients', 'steps')})
                    elif do == 'remove':
                        await asyncio.to_thread(self.store.remove, ident)
                        answer['ok'] = True
                self.put(writer, answer)
                if do == 'hello':
                    self.put(writer, told(self.store))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        finally:
            self.open.discard(writer)
            writer.close()


async def main(args):
    os.umask(0o077)
    store = Store(args.state, log=log)
    door = Door(store)
    door.loop = asyncio.get_running_loop()
    agent = home.connect(store, args.home, log)
    store.changed = (lambda: (door.changed(), agent.wake())) if agent else door.changed
    path = Path(args.socket)
    path.unlink(missing_ok=True)
    server = await asyncio.start_unix_server(door.client, path, limit=LINE_MOST)
    os.chmod(path, 0o660)
    web = Web((args.bind, args.port), handler(store))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    if agent:
        agent.start()
    log({'event': 'recipes_listening', 'recipes': len(store.kept)})
    stop = asyncio.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        door.loop.add_signal_handler(name, stop.set)
    await stop.wait()
    server.close()      # not `async with`: that waits for the gateways to hang up, and they never do
    web.shutdown()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--state', required=True)
    p.add_argument('--socket', required=True)
    p.add_argument('--port', type=int, default=9459)
    p.add_argument('--bind', default='::')
    p.add_argument('--name', action='append', default=[], help='another name this machine is opened by (default: its own hostname, with and without .local)')
    p.add_argument('--home', help='the private file for RupertHome (home.py); with none, or no such file, nothing is told')
    a = p.parse_args()
    NAMES.update(own_names(a.name))
    asyncio.run(main(a))
