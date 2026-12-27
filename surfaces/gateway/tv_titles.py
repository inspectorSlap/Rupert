#!/usr/bin/env python3
"""TV titles: search a catalogue, open a title on the room's TV, remember what was opened
(tv-titles-v1; protocol/tv-titles-v1.md).

One Titles per room TV. A tablet's search goes to the catalogue (gateway/catalogue.py); what
comes back to the tablet carries refs, never ids. An open is one attempt through a lane of its
own, in this order, and stops at the first thing that is not as it should be:

  1. the ref is one this gateway holds (a result of the last six hours, or a recent);
  2. nothing else is out for this TV: no other open, no key in the TV's key lane;
  3. Home Assistant reports the TV on, read just before (as for an app key);
  4. the id is fresh: confirmed by the catalogue within seven days, else asked for again
     (gone: unsent; catalogue unreachable: unsent);
  5. the launch table (gateway/tv_launch.py) has the offer's row switched on for this TV's
     family and the id fits it; if the offer has no such row, only the app is opened;
  6. where the row says so, the app is stopped first (one DIAL request, 200 required) and the
     row's settle time passes;
  7. ONE signed job is put out for the helper app on the TV (Channel; the helper reaches it
     through gateway/tv_helper_endpoint.py) and the helper is opened by the TV's own app launch;
     the helper has ten seconds to collect the job, once;
  8. the result is the helper's signed report, waited for five more seconds.

The key lane (gateway/tv.py) is never used and never waited on: this lane only refuses while
that one has a key in it. The TV is never asked what is in front or playing: `opened` is the
helper's word that the app took the launch, or the TV's that it is on the screen. Nothing is ever
sent twice, and no outcome of one open holds back the next: where the title was not launched the
app is opened, and a tap after that is sent like the first.

Recents: titles opened from tablets, newest first, at most eight, a title once, at most four
kept; this TV's only, in an owner-only file beside the instance's state. "Opened from here" is
held in memory and dropped when the TV is reported off, when a tablet presses HOME, SOURCE, a
power key or an app key, when another title is opened, and four hours after it was opened.

Logs are content-free (trace): no search words, titles, refs or ids.

    python3 tv_titles.py status STATE_FILE         how many recents
    python3 tv_titles.py try --tv-config tv.json --titles tvtitles.json --state STATE_FILE \
            --bind-interface wlan0 --search WORDS [--pick N --service app_KEY [--send]]
        The attended test: one search and, with --pick and --service, one open through this same
        engine with the room's own private files, announced before it is sent. A dry run unless
        --send. It holds the helper's port while it runs, so it is run while the room's gateway
        does not have titles on (before the flag, or with it off). Titles are shown to the person
        at the terminal; nothing is logged but outcomes.
"""
import asyncio, base64, collections, concurrent.futures, datetime, hashlib, hmac, json, os, re, secrets, socket, stat, sys, time, urllib.error, urllib.parse, urllib.request
import protocol_validators as pv
import catalogue as catalogues
import tv_launch
from tv import APPS, LocalTv, NoRedirect, no_answer

C = pv.CONSTANTS
RECENT_MOST = C['tv_title_recent_most']
KEPT_MOST = C['tv_title_kept_most']
RESULTS_MOST = C['tv_title_results_most']
OFFERS_MOST = C['tv_title_offers_most']
RESULTS_SECONDS = C['tv_title_results_kept_seconds']
SEARCHES_MOST = C['tv_title_searches_most']
SEARCHES_WINDOW = C['tv_title_searches_window_seconds']
SEARCH_SECONDS = C['tv_title_search_answer_seconds']
JOB_SECONDS = C['tv_title_job_seconds']
REPORT_SECONDS = C['tv_title_report_seconds']
OPENED_SECONDS = C['tv_title_opened_hours'] * 3600
FRESH_SECONDS = C['tv_title_fresh_days'] * 24 * 3600
THUMB_BYTES = C['tv_title_thumb_bytes_most']
# When the helper does not report: the waits before each look at whether the opened app is on the
# screen. Two looks over 3 s were too few (a title opened and was called not confirmed). No more
# than this: another title tapped meanwhile is turned away as busy.
SHOWING_LOOKS = (0, 3, 4)
CLOSED_SETTLE_SECONDS = 3.0     # after an app open before a row proven from not running was closed (as the stop rows' 3000 ms)
HELPER_SETTLE_SECONDS = 1.0     # after a helper left from an earlier open was closed (Titles.close_helper)
LAUNCH_SECONDS = 8              # what the TV is allowed to answer an app launch in (tv.LocalTv.launch)
HELPER_PORTS = (9443, 9459)
# Keys that mean the person left what was opened on purpose (tv-keys-v1): no read is needed.
LEAVING = ('home', 'source', 'power_on', 'power_off', 'power_toggle') + tuple(APPS)
REF = re.compile('[A-Za-z0-9_-]{16,24}')
NONCE = re.compile('[0-9a-f]{16,64}')
JOB_ID = re.compile('[0-9a-f]{32}')
REPORTS = ('launched', 'refused', 'error')
DETAIL = re.compile('[a-z0-9-]{0,24}')


def new_token():
    """A ref: 16 characters, URL-safe, random. It names nothing."""
    return secrets.token_urlsafe(12)


def new_job_id():
    return secrets.token_hex(16)


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def age_seconds(stamp):
    """Seconds since a UTC stamp of ours; a stamp that is not one is very old."""
    try:
        then = datetime.datetime.strptime(stamp, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=datetime.timezone.utc)
    except (TypeError, ValueError):
        return float('inf')
    return (datetime.datetime.now(datetime.timezone.utc) - then).total_seconds()


def trace(stage, **fields):
    """Content-free diagnostics: an outcome, a reason, a duration. Never words, titles or ids."""
    record = {'event': 'tv_titles_trace', 'stage': stage}
    allowed = {'outcome', 'reason', 'ms', 'state', 'count', 'source'}
    record.update({k: v for k, v in fields.items() if k in allowed and (v is None or type(v) in (bool, int, float, str))})
    try:
        print(json.dumps(record, separators=(',', ':')), flush=True)
    except OSError:
        pass


def thumb_ref(poster):
    """The handle a tablet asks a picture by: a hash of the gateway's own poster key."""
    return base64.urlsafe_b64encode(hashlib.sha256(b'thumb:' + poster.encode('utf-8')).digest()[:12]).decode()


# ---- the private file ------------------------------------------------------------------------------

def parse_config(config):
    """The room's private titles file (tvtitles.json), checked. ValueError never names a value.

        {"host": the TV's IPv4, "family": the TV's family in the launch table,
         "helper": {"key": 64 hex characters (the key this TV's helper was built with), "port": 9443..9459},
         "services": [app keys, the household's order],
         "catalogue": {"source": a source's name, "country": "US"} and/or {"plex": an owner-only file} (catalogue.build)}"""
    if not isinstance(config, dict) or set(config) != {'host', 'family', 'helper', 'services', 'catalogue'}:
        raise ValueError('TV titles file: {"host", "family", "helper", "services", "catalogue"}')
    LocalTv(config['host'])
    if not isinstance(config['family'], str) or not re.fullmatch('[a-z][a-z0-9-]{0,39}', config['family']):
        raise ValueError('TV titles file: family')
    helper = config['helper']
    if not isinstance(helper, dict) or set(helper) != {'key', 'port'}:
        raise ValueError('TV titles file: helper is {"key", "port"}')
    if not isinstance(helper['key'], str) or not re.fullmatch('[0-9a-f]{64}', helper['key']):
        raise ValueError('TV titles file: helper key is 64 hex characters')
    if type(helper['port']) is not int or not HELPER_PORTS[0] <= helper['port'] <= HELPER_PORTS[1]:
        raise ValueError('TV titles file: helper port is %d to %d' % HELPER_PORTS)
    services = config['services']
    if not isinstance(services, list) or not 1 <= len(services) <= C['tv_title_services_most'] or len(set(map(str, services))) != len(services) \
            or any(not isinstance(s, str) or s not in APPS for s in services):
        raise ValueError('TV titles file: services are app keys, each once')
    if not isinstance(config['catalogue'], dict):
        raise ValueError('TV titles file: catalogue')
    return {'host': config['host'], 'family': config['family'], 'key': bytes.fromhex(helper['key']), 'port': helper['port'],
            'services': tuple(services), 'catalogue': dict(config['catalogue'])}


# ---- the one job, signed -----------------------------------------------------------------------------

def job_mac(key, job, row, ident, nonce, tag):
    text = '\n'.join(('rupert-tv-job-v1', job, row, ident, nonce, tag))
    return hmac.new(key, text.encode('utf-8'), hashlib.sha256).hexdigest()


def report_mac(key, job, outcome, detail):
    text = '\n'.join(('rupert-tv-report-v1', job, outcome, detail))
    return hmac.new(key, text.encode('utf-8'), hashlib.sha256).hexdigest()


class Channel:
    """What the helper on the TV may collect: at most one job, once, inside its window, signed
    with this TV's key; and the one signed report that may come back for it. Everything else is
    answered as if there were nothing (collect -> None, report -> False). The HTTP listener the
    TV reaches is a thin wrapper around collect() and report()."""

    def __init__(self, key, tag):
        self.key, self.tag = key, tag
        self.job = None

    def arm(self, row, ident, window=JOB_SECONDS):
        """Put one job out, to be collected within `window` seconds from now."""
        loop = asyncio.get_running_loop()
        self.job = {'job': new_job_id(), 'row': row, 'id': ident, 'until': loop.time() + window, 'served': False,
                    'collected': loop.create_future(), 'report': loop.create_future()}
        return self.job['job']

    def window(self, seconds):
        """The job's window now ends `seconds` from now (the TV has answered the helper's launch)."""
        if self.job is not None:
            self.job['until'] = asyncio.get_running_loop().time() + seconds

    def disarm(self):
        self.job = None

    def collect(self, nonce):
        """The signed job for the helper's nonce, or None: nothing armed, already served, the
        window over, or a nonce that is not one."""
        job = self.job
        if job is None or job['served'] or not isinstance(nonce, str) or not NONCE.fullmatch(nonce):
            return None
        if asyncio.get_running_loop().time() > job['until']:
            return None
        job['served'] = True
        if not job['collected'].done():
            job['collected'].set_result(True)
        return {'job': job['job'], 'row': job['row'], 'id': job['id'], 'n': nonce, 'tag': self.tag,
                'mac': job_mac(self.key, job['job'], job['row'], job['id'], nonce, self.tag)}

    def report(self, body):
        """Take the helper's report for the job it was served: the first one, signed. True if taken."""
        job = self.job
        if job is None or not job['served'] or job['report'].done() or not isinstance(body, dict) or set(body) != {'job', 'outcome', 'detail', 'mac'}:
            return False
        if any(not isinstance(body[k], str) for k in body) or body['outcome'] not in REPORTS or not DETAIL.fullmatch(body['detail']):
            return False
        if not hmac.compare_digest(body['job'], job['job']):
            return False
        if not hmac.compare_digest(body['mac'], report_mac(self.key, job['job'], body['outcome'], body['detail'])):
            return False
        job['report'].set_result(body['outcome'])
        return True

    async def collected(self):
        """True once the job is collected; False when its window ends first."""
        job = self.job
        try:
            return await asyncio.wait_for(asyncio.shield(job['collected']), max(0.0, job['until'] - asyncio.get_running_loop().time()))
        except asyncio.TimeoutError:
            return False

    async def reported(self, seconds):
        job = self.job
        try:
            return await asyncio.wait_for(asyncio.shield(job['report']), seconds)
        except asyncio.TimeoutError:
            return None


# ---- the TV, as this lane reaches it -------------------------------------------------------------------

class Refused(Exception):
    """The TV answered, and the answer was no. Nothing happened. `why` says how, for the trace
    (an HTTP status), never anything the TV returned."""

    def __init__(self, why='refused'):
        super().__init__(why)
        self.why = why


class Uncertain(Exception):
    """The request may or may not have reached the TV. `why`: timeout, no-connection or error."""

    def __init__(self, why='error'):
        super().__init__(why)
        self.why = why


def failure_kind(exc):
    """How a request that raised failed, in a word for the trace: timeout, no-connection, error."""
    reason = getattr(exc, 'reason', exc)
    if isinstance(reason, (TimeoutError, socket.timeout)) or isinstance(exc, (TimeoutError, socket.timeout)):
        return 'timeout'
    if isinstance(reason, (ConnectionError, OSError)):
        return 'no-connection'
    return 'error'


class TvLink:
    """The three requests this lane makes of a TV, each once: stop one app (DIAL), open the
    helper, open an app (the TV's own app launch, as an app key does). Plain HTTP on the home
    network to the one address in the private file; no redirects, no proxy; nothing returned is
    logged. Nothing here reads what the TV shows."""

    def __init__(self, host, dial_port=8080):
        self.local = LocalTv(host)
        self.dial = 'http://%s:%d/ws/apps/' % (host, dial_port)
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))

    def stop(self, name, timeout=6):
        """DELETE :8080/ws/apps/<name>/run, the request used on 2026-12-10. 200: the app is stopped
        (also what the TV answered for an app that was already closed)."""
        request = urllib.request.Request(self.dial + urllib.parse.quote(name, safe='') + '/run', method='DELETE')
        try:
            with self.opener.open(request, timeout=timeout) as response:
                status = response.status
                response.read(257)
        except urllib.error.HTTPError as exc:
            raise Refused('http-%d' % exc.code) from None
        except Exception as exc:
            raise Uncertain(failure_kind(exc)) from None
        if status != 200:
            raise Refused('http-%d' % status)

    def close(self, app_id):
        """The TV's own close of one app: DELETE :8001/api/v2/applications/<id>, asked only when
        the DIAL stop failed (every DIAL stop can fail, seen within 0.2 s).
        Returning means the TV answered 200."""
        try:
            self.local.close(app_id)
        except urllib.error.HTTPError as exc:
            raise Refused('http-%d' % exc.code) from None
        except Exception as exc:
            raise Uncertain(failure_kind(exc)) from None

    def showing(self, app_id):
        """Is this app on the screen, in the TV's own words: one read of the app's own status
        (GET :8001/api/v2/applications/<id>, `visible`). True, False, or None when the TV did
        not say. Asked only for an open whose helper did not report (Titles.attempt)."""
        try:
            status = self.local.status(app_id)
        except Exception:
            return None
        return None if status is None else status[1]

    def open(self, app_id):
        """POST :8001/api/v2/applications/<id>; returning means the TV answered true."""
        try:
            self.local.launch(app_id)
        except (urllib.error.HTTPError, ValueError):
            raise Refused() from None
        except Exception:
            raise Uncertain() from None


# ---- the recents file -----------------------------------------------------------------------------------

ENTRY = {'ref', 'title', 'year', 'kind', 'service', 'label', 'row', 'id', 'object', 'poster', 'at', 'keep', 'confirmed'}


def valid_entry(entry, services):
    if not isinstance(entry, dict) or set(entry) != ENTRY:
        return False
    text = lambda v, most: isinstance(v, str) and 0 < len(v) <= most and v.isprintable()
    optional = lambda v, most: v is None or text(v, most)
    return bool(isinstance(entry['ref'], str) and REF.fullmatch(entry['ref'])
                and text(entry['title'], 160) and (entry['year'] is None or type(entry['year']) is int)
                and entry['kind'] in C['tv_title_kinds'] and entry['service'] in APPS
                and optional(entry['label'], 80) and optional(entry['row'], 24) and optional(entry['id'], C['tv_launch_id_most'])
                and text(entry['object'], 200) and optional(entry['poster'], 400)
                and text(entry['at'], 20) and age_seconds(entry['at']) != float('inf')
                and type(entry['keep']) is bool and text(entry['confirmed'], 20))


class Store:
    """This TV's recents, in an owner-only file beside the instance's state. A file that is not exactly ours is refused (the feature stays off): it is never repaired."""

    def __init__(self, path, tv_id):
        self.path, self.tv = path, tv_id
        self.recent = []
        try:
            info = os.lstat(path)
        except FileNotFoundError:
            return
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) & 0o077 or info.st_size > 65536:
            raise ValueError('TV titles state: not an owner-only file of ours')
        with open(path, 'rb') as f:
            data = json.loads(f.read(65537).decode('utf-8'))
        if not isinstance(data, dict) or set(data) != {'version', 'tv', 'recent'} or data['version'] != 1 or data['tv'] != tv_id \
                or not isinstance(data['recent'], list) or len(data['recent']) > RECENT_MOST \
                or not all(valid_entry(e, None) for e in data['recent']) or len({e['ref'] for e in data['recent']}) != len(data['recent']):
            raise ValueError('TV titles state: not this TV\'s recents')
        self.recent = [dict(e) for e in data['recent']]

    def save(self):
        tmp = self.path + '.tmp'
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w') as f:
                json.dump({'version': 1, 'tv': self.tv, 'recent': self.recent}, f)
            os.chmod(tmp, 0o600)
            os.replace(tmp, self.path)
        except OSError:
            trace('recents_save_error')         # history is a convenience: never stop the lane


def merge_key(entry):
    return catalogues.merge_key(entry['title'], entry['year'])


FRAME_BYTES = 56000             # a frame is one line of at most 65536 bytes (server.MAX_LINE); the rest is the envelope's


def fit(titles):
    """The titles of one tv_title_results under the line's size. Thirty titles with full
    descriptions fit with room to spare in plain English; in a script of three bytes a unit they
    would not, so the descriptions are then cut shorter, all alike, until the frame fits."""
    for most in (None, 300, 160, 60, 0):
        if most is not None:
            titles = [dict(t, description=catalogues.clip(t['description'], most) if most else '') for t in titles]
        if len(json.dumps(titles, separators=(',', ':'), ensure_ascii=False).encode('utf-8')) <= FRAME_BYTES:
            break
    return titles


# ---- one TV's titles ---------------------------------------------------------------------------------------

class Titles:
    """One TV's searches, opens, recents and what was opened from here. `tv` is the TV's key
    lane object (gateway/tv.py): read for its state, its tablets and whether it is busy; asked
    for a Home Assistant read; told when an app was opened. Its queue is never touched."""

    def __init__(self, tv, config, table, catalogue, store, link=None):
        self.tv, self.table, self.catalogue, self.store = tv, table, catalogue, store
        self.family, self.services = config['family'], tuple(config['services'])
        self.port, self.host = config['port'], config['host']
        self.link = link or TvLink(config['host'])
        self.channel = Channel(config['key'], table.tag_for(self.family))
        self.changed = None                         # (): the tv_titles frame changed (set by the capability; it starts the broadcast)
        self.held = collections.OrderedDict()       # ref -> {'title', 'offer', 'expires'}: offers of the last six hours
        self.searches = collections.OrderedDict()   # folded words -> {'expires', 'titles'}: an answer kept six hours
        self.posters = {}                           # thumb handle -> poster key
        self.asked = collections.deque()            # when the catalogue was asked, for the rate
        self.searching, self.waiting = False, None
        self.flight = None
        self.listening = True                       # False once the helper's listener could not be bound: nothing can collect a job
        self.opened = None                          # {'ref','title','service','label','at','device'}
        self.expiry = None
        self.tv_requests = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='tv-titles')
        self.lookups = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix='tv-catalogue')
        for entry in self.store.recent:
            if entry['poster']:
                self.posters[thumb_ref(entry['poster'])] = entry['poster']

    @property
    def devices(self):
        return self.tv.devices

    # ---- what a tablet is shown ----------------------------------------------------------------------
    def frame(self, ident):
        opened = None
        if self.opened is not None:
            o = self.opened
            opened = {'ref': o['ref'], 'title': o['title'], 'service': o['service'], 'at': o['at'], 'by': 'here' if o['device'] == ident else 'other'}
            if o['label']:
                opened['label'] = o['label']
        recent = []
        for e in self.store.recent:
            row = {'ref': e['ref'], 'title': e['title'], 'year': e['year'], 'kind': e['kind'], 'service': e['service'], 'at': e['at'],
                   'keep': e['keep'], 'thumb': thumb_ref(e['poster']) if e['poster'] else None}
            if e['label']:
                row['label'] = e['label']
            recent.append(row)
        frame = {'v': 1, 'type': 'tv_titles', 'tv': self.tv.id, 'services': list(self.services), 'opened': opened, 'recent': recent}
        return frame

    def notify(self):
        if self.changed is not None:
            self.changed()

    # ---- searching -------------------------------------------------------------------------------------
    def prune(self):
        now = asyncio.get_running_loop().time()
        for ref in [r for r, held in self.held.items() if held['expires'] <= now]:
            del self.held[ref]
        for words in [w for w, kept in self.searches.items() if kept['expires'] <= now]:
            del self.searches[words]
        live = {thumb_ref(e['poster']) for e in self.store.recent if e['poster']}
        live |= {thumb_ref(h['title']['poster']) for h in self.held.values() if h['title']['poster']}
        live |= {t['thumb'] for kept in self.searches.values() for t in kept['titles'] if t['thumb']}
        for thumb in [t for t in self.posters if t not in live]:
            del self.posters[thumb]

    async def search(self, text):
        """(state, titles) for tv_title_results. One search of the catalogue at a time; one more
        may wait, and a newer one replaces it (the replaced one is refused)."""
        loop = asyncio.get_running_loop()
        self.prune()
        words = ' '.join(text.casefold().split())
        kept = self.searches.get(words)
        if kept is not None:
            return ('found' if kept['titles'] else 'none'), kept['titles']
        if self.searching:
            if self.waiting is not None and not self.waiting.done():
                self.waiting.set_result(False)
            mine = self.waiting = loop.create_future()
            if not await mine:
                trace('search', outcome='refused', reason='replaced')
                return 'refused', []
            # The search that was running handed its turn to this one (searching stays True).
            kept = self.searches.get(words)
            if kept is not None:
                self.hand_over()
                return ('found' if kept['titles'] else 'none'), kept['titles']
        self.searching = True
        try:
            now = loop.time()
            while self.asked and now - self.asked[0] > SEARCHES_WINDOW:
                self.asked.popleft()
            if len(self.asked) >= SEARCHES_MOST:
                trace('search', outcome='refused', reason='rate')
                return 'refused', []
            self.asked.append(now)
            started = time.monotonic()
            try:
                found = await asyncio.wait_for(loop.run_in_executor(self.lookups, self.catalogue.search, text), SEARCH_SECONDS)
            except asyncio.TimeoutError:
                trace('search', outcome='unavailable', reason='timeout')
                return 'unavailable', []
            except catalogues.Unavailable as error:
                trace('search', outcome='unavailable', reason=error.reason)
                return 'unavailable', []
            except Exception:
                trace('search', outcome='unavailable', reason='error')
                return 'unavailable', []
            titles = self.offer(found)
            tagged = sum(1 for t in titles for o in t['offers'] if 'tags' in o)
            if tagged:
                trace('tags', count=tagged)
            self.searches[words] = {'expires': loop.time() + RESULTS_SECONDS, 'titles': titles}
            while len(self.searches) > 16:
                self.searches.popitem(last=False)
            trace('search', outcome='found' if titles else 'none', count=len(titles), ms=round((time.monotonic() - started) * 1000))
            return ('found' if titles else 'none'), titles
        finally:
            self.hand_over()

    def hand_over(self):
        """The running search is done: the one waiting, if any, takes its turn."""
        if self.waiting is not None and not self.waiting.done():
            waiting, self.waiting = self.waiting, None
            waiting.set_result(True)            # searching stays True for it
        else:
            self.waiting = None
            self.searching = False

    def linked(self, offer):
        """Can this offer be opened at its title on this TV?"""
        if offer['row'] is None or offer['id'] is None:
            return False
        row = self.table.row(offer['row'], self.family)
        return row is not None and row.app == offer['service'] and row.accepts(offer['id'])

    def offer(self, found):
        """The catalogue's titles as tv_title_results shows them: a ref per offer, a handle per
        poster, at most thirty titles and four offers each. What each ref stands for is kept here."""
        expires = asyncio.get_running_loop().time() + RESULTS_SECONDS
        stamp = utc_now()
        titles = []
        # Titles one of the household's services has come first, each group in the catalogue's
        # own order.
        ours = lambda item: any(o['service'] in self.services and (self.linked(o) or o['service'] in self.tv.app_keys) for o in item['offers'])
        for item in sorted(found, key=lambda item: not ours(item))[:RESULTS_MOST]:
            offers = []
            ordered = sorted(item['offers'], key=lambda o: self.services.index(o['service']) if o['service'] in self.services else len(self.services))
            for offer in ordered:
                if offer['service'] not in self.services or len(offers) >= OFFERS_MOST:
                    continue
                link = self.linked(offer)
                if not link and offer['service'] not in self.tv.app_keys:
                    continue                    # neither the title nor the app could be opened
                ref = new_token()
                self.held[ref] = {'title': item, 'offer': dict(offer, confirmed=stamp), 'expires': expires}
                shown = {'ref': ref, 'service': offer['service'], 'link': link}
                if offer['label']:
                    shown['label'] = offer['label']
                if offer.get('tags'):
                    shown['tags'] = offer['tags']
                offers.append(shown)
            thumb = None
            if item['poster']:
                thumb = thumb_ref(item['poster'])
                self.posters[thumb] = item['poster']
            titles.append({'title': item['title'], 'year': item['year'], 'kind': item['kind'], 'description': item['description'],
                           'thumb': thumb, 'offers': offers})
        while len(self.held) > 16 * RESULTS_MOST * OFFERS_MOST:
            self.held.popitem(last=False)
        return fit(titles)

    # ---- pictures -----------------------------------------------------------------------------------------
    async def thumb(self, thumb):
        """The JPEG for a handle this gateway issued, or b'' (unknown, none, too large, not now)."""
        poster = self.posters.get(thumb)
        if poster is None:
            return b''
        try:
            picture = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(self.lookups, self.catalogue.poster, poster), SEARCH_SECONDS)
        except (asyncio.TimeoutError, catalogues.Unavailable):
            return b''
        except Exception:
            trace('thumb', outcome='error')
            return b''
        if not isinstance(picture, bytes) or not 4 <= len(picture) <= THUMB_BYTES or not picture.startswith(b'\xff\xd8\xff'):
            return b''
        return picture

    # ---- recents --------------------------------------------------------------------------------------------
    def remove(self, ref):
        kept = [e for e in self.store.recent if e['ref'] != ref]
        if len(kept) == len(self.store.recent):
            return False
        self.store.recent = kept
        self.store.save()
        if self.opened is not None and self.opened['ref'] == ref:
            self.clear_opened()
        trace('recent_removed')
        return True

    def keep(self, ref, keep):
        for entry in self.store.recent:
            if entry['ref'] == ref:
                if entry['keep'] == keep or (keep and sum(1 for e in self.store.recent if e['keep']) >= KEPT_MOST):
                    return False
                entry['keep'] = keep
                self.store.save()
                return True
        return False

    def remember(self, item, offer):
        """A title the app took the launch of: the newest recent, once. Returns its entry."""
        stamp = utc_now()
        entry = {'ref': new_token(), 'title': item['title'], 'year': item['year'], 'kind': item['kind'], 'service': offer['service'],
                 'label': offer['label'], 'row': offer['row'], 'id': offer['id'], 'object': offer['object'], 'poster': item['poster'],
                 'at': stamp, 'keep': False, 'confirmed': offer['confirmed']}
        key = merge_key(entry)
        for old in self.store.recent:
            if merge_key(old) == key:
                entry['keep'], entry['ref'] = old['keep'], old['ref']      # the same tile, moved to the front
        recent = [entry] + [e for e in self.store.recent if merge_key(e) != key]
        while len(recent) > RECENT_MOST:
            droppable = [e for e in recent[1:] if not e['keep']]
            recent.remove(droppable[-1] if droppable else recent[-1])
        self.store.recent = recent
        self.store.save()
        if entry['poster']:
            self.posters[thumb_ref(entry['poster'])] = entry['poster']
        return entry

    # ---- what was opened from here -----------------------------------------------------------------------------
    def clear_opened(self):
        if self.expiry is not None:
            self.expiry.cancel()
            self.expiry = None
        if self.opened is None:
            return False
        self.opened = None
        return True

    def key_seen(self, key, outcome):
        """A key of the TV's key lane got its result (tv.Tv calls this). HOME, SOURCE, power or an
        app, sent or possibly sent: the person left what was opened."""
        if key in LEAVING and outcome in ('sent', 'unknown') and self.clear_opened():
            trace('opened_cleared', reason='key')
            self.notify()

    def state_seen(self, state):
        """Home Assistant's report of the TV changed (tv.Tv calls this). Off: nothing is opened."""
        if state.get('available') and state.get('power') is False and self.clear_opened():
            trace('opened_cleared', reason='tv-off')
            self.notify()

    def expired(self):
        self.expiry = None
        if self.clear_opened():
            trace('opened_cleared', reason='time')
            self.notify()

    # ---- opening ---------------------------------------------------------------------------------------------------
    def resolve(self, ref):
        """(title, offer, the recent it is or None) for a ref this gateway holds now, else None."""
        self.prune()
        held = self.held.get(ref)
        if held is not None:
            return held['title'], held['offer'], None
        for entry in self.store.recent:
            if entry['ref'] == ref:
                item = {'title': entry['title'], 'year': entry['year'], 'kind': entry['kind'], 'poster': entry['poster']}
                offer = {k: entry[k] for k in ('service', 'row', 'id', 'label', 'object', 'confirmed')}
                return item, offer, entry
        return None

    async def open(self, ident, ref):
        """(outcome, reason or None) for one tv_title_open: its one result."""
        started = time.monotonic()
        found = self.resolve(ref)
        if found is None:
            outcome = ('refused', 'ref')
        elif self.flight is not None or self.tv.queue or self.tv.flights:
            outcome = ('refused', 'busy')
        else:
            self.flight = ref
            try:
                outcome = await self.attempt(ident, *found)
            except Exception:
                # A fault of ours part-way: what reached the TV is not known.
                outcome = ('unknown', 'timeout')
            finally:
                self.channel.disarm()
                self.flight = None
        trace('open', outcome=outcome[0], reason=outcome[1], ms=round((time.monotonic() - started) * 1000))
        return outcome

    async def tv_request(self, call, *args):
        return await asyncio.get_running_loop().run_in_executor(self.tv_requests, call, *args)

    async def stop_app(self, row):
        """Stop the row's app before its open: DIAL, then the TV's own close. True if one of them
        answered yes. Each failure is traced in a word (an HTTP status, timeout, no-connection)."""
        try:
            await self.tv_request(self.link.stop, row.stop_first['name'])
            return True
        except (Refused, Uncertain) as exc:
            trace('stop_failed', reason='dial:' + exc.why)
        close = getattr(self.link, 'close', None)
        if close is None:
            return False
        try:
            await self.tv_request(close, APPS[row.app][1])
            trace('stopped', reason='local')
            return True
        except (Refused, Uncertain) as exc:
            trace('stop_failed', reason='local:' + exc.why)
            return False

    async def close_running(self, row):
        """A row proven from an app that was not running: the app is closed first if it is open,
        by the TV's own close, under the id its launch uses. (A title
        sent to an app already open can land on its home screen, seen with Disney+.) True if the
        TV closed it; an app that is not running (the TV says no) or a TV that does not answer
        changes nothing."""
        close = getattr(self.link, 'close', None)
        if close is None:
            return False
        try:
            await self.tv_request(close, APPS[row.app][1])
        except Refused:
            return False
        except Uncertain as exc:
            trace('close_failed', reason=exc.why)
            return False
        trace('closed_first')
        return True

    async def attempt(self, ident, item, offer, recent):
        tv = self.tv
        # The TV must be on now. As before an app key (tv.Tv.on_now): the TV itself is asked once
        # where its local API is configured, because Home Assistant takes 10 to 20 s to notice a
        # TV that was just switched on; otherwise one Home Assistant read.
        ask = getattr(getattr(tv, 'adapter', None), 'power', None)
        own = None
        silent = False
        if ask is not None:
            try:
                own = await self.tv_request(ask)
            except Exception as exc:
                own, silent = None, no_answer(exc)
        # A TV that says standby, or does not answer while the row does not say on, is turned on
        # first (tv.Tv.rouse), and then this title is opened.
        rouse = getattr(tv, 'rouse', None)
        # A TV that answers with neither word: Home Assistant's off, read now, stands for standby
        # (tv.Tv.off_by_report).
        wordless = False
        if rouse is not None and ask is not None and own is None and not silent:
            if await tv.refresh():
                await tv.announce()
            if tv.off_by_report():
                trace('off_by_home_assistant')
                own, wordless = False, True
        if rouse is not None and (own is False or (silent and tv.state['power'] is not True)):
            if own is False and tv.saw(False):
                await tv.announce()
            on = await rouse(own, silent)
            trace('turned_on', outcome='on' if on is True else 'no-answer' if on is None else 'off')
            if on is True:
                own, silent = True, False
                await asyncio.sleep(tv.ready_settle)
            elif wordless or on is None:
                own = None                      # its own word never came: Home Assistant's, read again below
        if type(own) is bool:
            if hasattr(tv, 'saw') and tv.saw(own):
                await tv.announce()
            if own is not True:
                return 'refused', 'tv-off'
        elif silent:
            # The TV did not answer at all. Only the TV saying standby holds a title back: one that is
            # on and silent is sent the open. The row shows it unknown meanwhile.
            trace('open_unanswered')
            if hasattr(tv, 'unanswered') and tv.unanswered():
                await tv.announce()
        else:
            if await tv.refresh():
                await tv.announce()
            if not tv.state['available']:
                return 'refused', 'tv-off'
            if tv.state['power'] is not True:
                # Our own power-on key went out and the TV has not said standby since: Home Assistant is
                # late. The title is opened, and no second key is sent (tv.Tv.key_stands).
                if not (hasattr(tv, 'just_turned_on') and tv.just_turned_on()):
                    return 'refused', 'tv-off'
                trace('open_after_power_key')
        # A series kept with one episode's id, from before the series' page was known: the
        # catalogue is asked for the page. None: the app only (below).
        if item.get('kind') == 'series' and offer['row'] in catalogues.EPISODE_ROWS:
            try:
                fresh = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(self.lookups, self.catalogue.lookup, offer['object']), SEARCH_SECONDS)
            except (asyncio.TimeoutError, catalogues.Unavailable):
                fresh = None
            for candidate in (fresh or {}).get('offers', ()):
                if candidate['service'] == offer['service'] and candidate['label'] == offer['label'] and candidate['id'] is not None:
                    offer = dict(offer, row=candidate['row'], id=candidate['id'], confirmed=utc_now())
                    break
        # The id rule: an id older than seven days is asked for again before it is used.
        if offer['row'] is not None and age_seconds(offer['confirmed']) > FRESH_SECONDS:
            try:
                fresh = await asyncio.wait_for(asyncio.get_running_loop().run_in_executor(self.lookups, self.catalogue.lookup, offer['object']), SEARCH_SECONDS)
            except (asyncio.TimeoutError, catalogues.Unavailable):
                return 'not-sent', 'catalogue'
            match = None
            for candidate in (fresh or {}).get('offers', ()):
                if candidate['service'] == offer['service'] and candidate['row'] == offer['row'] and candidate['label'] == offer['label']:
                    match = candidate
            if match is None or match['id'] is None:
                return 'not-sent', 'gone'
            # The id as the catalogue has it now. `confirmed` stays: the catalogue's own cache is
            # what is at most seven days old, so an old recent is asked about at every open.
            offer = dict(offer, id=match['id'], object=match['object'])
            if recent is not None and (recent['id'], recent['object']) != (offer['id'], offer['object']):
                recent.update(id=offer['id'], object=offer['object'])
                self.store.save()
        row = self.table.row(offer['row'], self.family) if offer['row'] is not None else None
        if row is not None and item.get('kind') == 'series' and row.key in catalogues.EPISODE_ROWS:
            row = None                          # a recent kept from before the rule (catalogue.EPISODE_ROWS)
        if row is None or row.app != offer['service']:
            return await self.app_only(offer)
        if offer['id'] is None or not row.accepts(offer['id']):
            return 'not-sent', 'id'
        # From here a helper that cannot be reached, will not open, never collects its job or
        # refuses it (not installed yet, or built from other rows) opens the app instead: the
        # title's own app is what the person tapped for (else a TV without its helper would have
        # its app stopped and nothing opened).
        if not self.listening:
            return await self.helper_fallback(offer, 'no-listener')
        # Stopped first, where the form was proven from a stopped app: by DIAL, else by the TV's
        # own close. Neither answering does not end the open (a DIAL stop can fail every time):
        # the title is opened from wherever the app is, which is what the person tapped for.
        if row.stop_first is not None:
            if await self.stop_app(row):
                await asyncio.sleep(row.stop_first['settle_ms'] / 1000)
        elif await self.close_running(row):
            await asyncio.sleep(CLOSED_SETTLE_SECONDS)
        await self.close_helper()
        # One job, then the helper is opened. The job is out while the TV answers the launch (the
        # helper may start before the answer) and for ten seconds after it; it is served once.
        self.channel.arm(row.key, offer['id'], JOB_SECONDS + LAUNCH_SECONDS)
        uncertain = False
        try:
            await self.tv_request(self.link.open, self.table.helper)
        except Refused:
            return await self.helper_fallback(offer, 'not-opened')
        except Uncertain:
            uncertain = True                    # it may still have opened: the window decides
        if not self.channel.job['served']:
            self.channel.window(JOB_SECONDS)
        if not await self.channel.collected():
            return await self.helper_fallback(offer, 'no-answer' if uncertain else 'not-collected')
        report = await self.channel.reported(REPORT_SECONDS)
        if report is None:
            # The helper took the job and its report did not come: the app the helper opens takes
            # the screen and the helper's report is cut off, so a first open, which had worked,
            # was not seen to. The TV's own word settles it: the app the job opens is asked for,
            # now and a few times over the seconds it takes to load (SHOWING_LOOKS), and on the
            # screen means opened. At most three reads for one tap, never a timer.
            showing = getattr(self.link, 'showing', None)
            seen = None
            for wait in SHOWING_LOOKS:
                if showing is None:
                    break
                await asyncio.sleep(wait)
                try:
                    seen = await self.tv_request(showing, APPS[row.app][1])
                except Exception:
                    seen = None
                trace('open_look', state='shown' if seen is True else 'not-shown' if seen is False else 'no-answer')
                if seen is True:
                    break
            if seen is not True:
                # Nobody said so, and nothing more is sent: the title may well be loading. The
                # job was taken, so it joins the recents like any title opened from here.
                self.remember(item, offer)
                self.notify()
                return 'unknown', 'no-report'
            trace('open_seen')
            report = 'launched'
        if report != 'launched':                # refused, or the TV would not launch the title
            return await self.helper_fallback(offer, report)
        # The app took the launch: the newest recent, and what was opened from here.
        entry = self.remember(item, offer)
        self.clear_opened()
        self.opened = {'ref': entry['ref'], 'title': entry['title'], 'service': entry['service'], 'label': entry['label'], 'at': entry['at'], 'device': ident}
        self.expiry = asyncio.get_running_loop().call_later(OPENED_SECONDS, self.expired)
        self.notify()
        # On TV is the app this title opened in (else it still says the last app tile).
        if hasattr(self.tv, 'opened'):
            await self.tv.opened(row.app)
        return 'opened', None

    async def close_helper(self):
        """Close a helper still on the TV from an earlier open, so this launch starts it afresh.
        Without this the open right after one that worked can find the helper still there: it took
        no job and every such tap opened the app only; the next tap worked. One request; a TV that
        says no (the helper is not running) or does not answer changes nothing.
        HELPER_SETTLE_SECONDS after a close, for the TV to finish it."""
        close = getattr(self.link, 'close', None)
        if close is None:
            return
        try:
            await self.tv_request(close, self.table.helper)
        except (Refused, Uncertain):
            return
        trace('helper_closed')
        await asyncio.sleep(HELPER_SETTLE_SECONDS)

    async def helper_fallback(self, offer, why):
        """The helper could not launch the title and nothing was launched: the app's own launch."""
        trace('helper_fallback', reason=why)
        return await self.app_only(offer)

    async def app_only(self, offer):
        """No title form for this offer on this TV: the app's own launch, once, as its key does."""
        service = offer['service']
        if service not in self.tv.app_keys:
            return 'refused', 'ref'
        try:
            await self.tv_request(self.link.open, APPS[service][1])
        except Refused:
            return 'not-sent', 'app'
        except Uncertain:
            return 'unknown', 'timeout'
        if self.clear_opened():
            self.notify()
        await self.tv.opened(service)
        return 'opened-app-only', None

    def close(self):
        if self.expiry is not None:
            self.expiry.cancel()
        self.tv_requests.shutdown(wait=False)
        self.lookups.shutdown(wait=False)


async def try_once(engine, words, pick=None, service=None, send=False, say=print):
    """The attended test's one attempt: search, show what was found, and for --pick/--service say
    exactly what would be asked of the TV; send it only with `send`. Returns an exit status."""
    state, titles = await engine.search(words)
    say('search: %s' % state)
    for index, found in enumerate(titles):
        marks = ', '.join('%s%s%s' % (o['service'], ' [%s]' % o['label'] if 'label' in o else '', '' if o['link'] else ' (app only)')
                          for o in found['offers']) or 'not on these services'
        say('  %d. %s (%s, %s): %s' % (index + 1, found['title'], found['year'] or '?', found['kind'], marks))
    if pick is None:
        return 0
    if not 1 <= pick <= len(titles):
        say('no title %d in these results' % pick)
        return 2
    offers = [o for o in titles[pick - 1]['offers'] if o['service'] == service]
    if not offers:
        say('that title has no offer on %s' % service)
        return 2
    ref = offers[0]['ref']
    offer = engine.held[ref]['offer']
    row = engine.table.row(offer['row'], engine.family) if offer['row'] is not None else None
    if row is None:
        say('would open: the app only (%s): this offer has no title form the launch table allows on this TV' % service)
    else:
        stop = 'the app is stopped first (%s, then %.1f s)' % (row.stop_first['how'], row.stop_first['settle_ms'] / 1000) if row.stop_first else 'the app is not stopped first'
        say('would open: row %s -> %s; %s; then the TV: %s' % (row.key, row.target, stop, row.then))
    if not send:
        say('dry run: nothing was sent. Add --send with someone watching the TV.')
        return 0
    outcome, reason = await engine.open('operator', ref)
    say('result: %s%s' % (outcome, ' (%s)' % reason if reason else ''))
    return 0 if outcome in ('opened', 'opened-app-only') else 1


async def run_try(args, say=print):
    """`try` with the room's own files: the TV's lane object for its reported state, the engine
    as the gateway builds it, and the helper's listener for as long as this runs."""
    import tv_helper_endpoint
    from capabilities import private_json, tv_titles as capability
    from tv import EXTRA_KEYS, Tv
    config = private_json(args.tv_config)
    tv = Tv(config, extra=tuple(k for k in config['tv']['keys'] if k in EXTRA_KEYS), follow_front=False)
    engine = None
    listening = None
    try:
        await tv.refresh()
        engine = capability.make({'config': args.titles, 'state': os.path.abspath(args.state)}, tv)
        bind = args.bind
        if args.bind_interface:
            from network import interface_ipv4
            bind = interface_ipv4(args.bind_interface)
        listening = asyncio.ensure_future(tv_helper_endpoint.Endpoint(engine.channel, engine.host, engine.port, bind).serve())
        await asyncio.sleep(0.3)
        if listening.done():
            listening.result()
        return await try_once(engine, args.search, args.pick, args.service, args.send, say)
    except OSError:
        say('refused: the helper\'s port could not be bound (is the room\'s gateway running with titles on? run this with them off)')
        return 2
    except (ValueError, TypeError, KeyError):
        say('refused: the titles file, the TV file, the launch table or the state file is not one the gateway takes')
        return 2
    finally:
        if listening is not None:
            listening.cancel()
            await asyncio.gather(listening, return_exceptions=True)
        if engine is not None:
            engine.close()
        tv.close()


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(description='A room TV\'s titles: its recents (status) and the attended test (try).')
    actions = p.add_subparsers(dest='action', required=True)
    one = actions.add_parser('status')
    one.add_argument('state', help='the instance\'s titles state file (tv-titles.json in its state directory)')
    attempt = actions.add_parser('try', help='one attended attempt through the engine; a dry run unless --send')
    attempt.add_argument('--tv-config', required=True, help='the room\'s private tv.json')
    attempt.add_argument('--titles', required=True, help='the room\'s private tvtitles.json')
    attempt.add_argument('--state', required=True, help='the instance\'s titles state file')
    attempt.add_argument('--bind', default='127.0.0.1')
    attempt.add_argument('--bind-interface', help='listen for the helper on this interface\'s IPv4, as the gateway does')
    attempt.add_argument('--search', required=True, help='the words to search the catalogue for')
    attempt.add_argument('--pick', type=int, help='the number of the title to open, as listed')
    attempt.add_argument('--service', help='the service to open it on (an app key, as listed)')
    attempt.add_argument('--send', action='store_true', help='send it: only with someone watching the TV')
    args = p.parse_args(argv)
    if args.action == 'try':
        if (args.pick is None) != (args.service is None):
            p.error('--pick and --service go together')
        if args.send and args.pick is None:
            p.error('--send needs --pick and --service')
        return asyncio.run(run_try(args))
    recents = 0
    try:
        with open(args.state) as f:
            recents = len(json.load(f).get('recent', []))
    except (OSError, ValueError, AttributeError):
        pass
    print('%d recents' % recents)
    return 0


if __name__ == '__main__':
    sys.exit(main())
