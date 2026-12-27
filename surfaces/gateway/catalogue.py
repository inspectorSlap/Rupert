"""Catalogue clients for TV titles: which of the household's services has a title, and the id
that service's TV app takes.

One interface, Catalogue, and behind it:

  Sample        a few invented titles, to see the page work. Off until a titles file names it.
  PlexLibrary   the library servers the household's Plex account can reach (its own and those
                shared with it): plex.tv's resource list, then each server's own search, all
                at once and for a bounded time.
  Watchmode     a stub behind the same interface: a documented source that needs a key. It maps Watchmode's documented shapes; it asks nothing yet.
  catalogue_NAME.py   any other: a module beside this one whose `Source` is a Catalogue (source_named).
  Merged        several sources as one, asked at once: titles merge by title and year, offers
                add up; a source that has not answered in five seconds is left out.

What comes back is plain data (see `title` below). An offer carries the launch table's row and
the id **only** when the id came out of the catalogue's own data for this region by that
service's rule (EXTRACT) and fits the row's pattern (tv_launch.Row.accepts); otherwise the offer
has no id and can only open the app. Ids are never converted from another platform's, guessed
or completed: an id the app does not have has left a TV needing a power restart.

Bounds: every request has a timeout and a byte limit, follows no redirect and uses no proxy; one
request per search per source (per library server for Plex), none per keystroke: the caller
(gateway/tv_titles.py) searches only when a person taps FIND and limits how often. Posters are
fetched at the source's smallest size, taken only as a sound JPEG within byte and pixel bounds,
and rewritten without metadata (clean_jpeg). A bounded disk cache (DiskCache) keeps titles and
posters for seven days: an id older than that is asked for again before it is used. Search words
are never written to disk or logs. Standard library only.
"""
import concurrent.futures, hashlib, importlib, json, os, re, ssl, stat, struct, time, unicodedata, urllib.error, urllib.parse, urllib.request
from pathlib import Path

FRESH_SECONDS = 7 * 24 * 3600
THUMB_BYTES = 24576             # protocol/schemas/constants.json tv_title_thumb_bytes_most
THUMB_SIDE = 640                # the longest side, in pixels, of a poster taken as a thumbnail
DESCRIPTION_UNITS = 600         # protocol/schemas/constants.json tv_title_description_units_most
TITLE_UNITS = 80
LABEL_UNITS = 40
CLIENT = 'Mozilla/5.0 (compatible; catalogue-client)'      # generic: nothing that names the house
UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'


class Unavailable(Exception):
    """The catalogue could not be asked, or answered something else. `reason` is one word for a
    content-free log: timeout, connection, http, shape, config."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def title(source, obj, name, year, kind, description, poster, offers):
    """A title as every source returns it. `poster` is an opaque key for that source's poster()
    or None; an offer is {'service': app key, 'row': launch table row or None, 'id': the id for
    that row or None, 'label': a library server's name or None, 'object': what lookup() takes}."""
    return series_rule({'source': source, 'object': obj, 'title': name, 'year': year, 'kind': kind,
                        'description': description, 'poster': poster, 'offers': offers})


def series_rule(item):
    """A series' offers of an episode row open the app only (EPISODE_ROWS). Applied to every
    title made and to every title read back from the cache, which may hold one from before."""
    if isinstance(item, dict) and item.get('kind') == 'series' and isinstance(item.get('offers'), list):
        item = dict(item, offers=[dict(offer, row=None, id=None) if isinstance(offer, dict) and offer.get('row') in EPISODE_ROWS
                                  else offer for offer in item['offers']])
    return item


# Rows whose id is one episode. For a series the catalogues give the first episode's: the app
# played it from the start, and the place the person was at in the series was lost (seen with
# HBO Max). A series offer of such a row opens the series' page where the catalogue
# gives it, else the app only, where its own Continue Watching is; a film
# keeps the row.
EPISODE_ROWS = ('hbo-video',)


class Catalogue:
    """The interface. Every call blocks (run it off the event loop) and may raise Unavailable."""
    name = None

    def search(self, text):
        """Titles matching the words, best first, at most a handful. One request."""
        raise NotImplementedError

    def lookup(self, obj):
        """One title again, by an offer's `object`: the title as the catalogue has it now, or
        None when it is gone. Served from the disk cache while that is fresh."""
        raise NotImplementedError

    def poster(self, key):
        """The poster as a small clean JPEG, or None."""
        raise NotImplementedError


# ---- text -----------------------------------------------------------------------------------------

def units(text):
    return len(text.encode('utf-16-le', 'surrogatepass')) // 2


def clip(text, most):
    """Text for a frame: no control characters, no lone surrogates, at most `most` UTF-16 units."""
    if not isinstance(text, str):
        return ''
    text = ''.join(' ' if (ord(ch) < 32 or ord(ch) == 127) else ch for ch in text)
    text = text.encode('utf-16-le', 'ignore').decode('utf-16-le', 'ignore')
    text = ' '.join(text.split())
    if units(text) <= most:
        return text
    out = ''
    for ch in text:
        if units(out + ch) > most - 1:
            break
        out += ch
    return out.rstrip() + '…'


def year_of(value):
    return value if type(value) is int and 1870 <= value <= 2100 else None


def merge_key(name, year):
    folded = unicodedata.normalize('NFKD', name).casefold()
    return (''.join(ch for ch in folded if ch.isalnum()), year)


# ---- ids, per service, from the catalogue's own data ---------------------------------------------------

def samsung_entry(text, target):
    """A catalogue's Samsung entry of an offer, {"id": Tizen app id, "action_data": string}: its
    action_data when it is an entry for exactly the app the row launches, else None."""
    if not isinstance(text, str) or len(text) > 2048:
        return None
    try:
        entry = json.loads(text)
    except ValueError:
        return None
    if not isinstance(entry, dict) or entry.get('id') != target or not isinstance(entry.get('action_data'), str):
        return None
    return entry['action_data']


def inner_json(text):
    try:
        value = json.loads(text) if text else None
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def web(url, pattern):
    """The groups of an https web address that matches `pattern` entirely (its query aside when
    the pattern does not speak of one), or None."""
    if not isinstance(url, str) or len(url) > 1024:
        return None
    return re.fullmatch(pattern, url)


def id_netflix(url, entry):
    found = web(url, r'https://www\.netflix\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:title|watch)/([0-9]{4,12})(?:\?[^#]*)?')
    return found.group(1) if found else None


def id_hulu(url, entry):
    # The catalogue's Samsung entry carries the uuid as contentId (a film) or showId (a series);
    # its web address is hulu.com/watch/<the same uuid>.
    inner = inner_json(entry)
    for field in ('contentId', 'showId'):
        if isinstance(inner.get(field), str) and re.fullmatch(UUID, inner[field]):
            return inner[field]
    found = web(url, r'https://www\.hulu\.com/watch/(%s)(?:\?[^#]*)?' % UUID)
    return found.group(1) if found else None


def id_hbo(url, entry):
    # The title-page uuid (type=show, proven 2026-12-10) is the hbo row's. /video/watch/<uuid>,
    # what the catalogue gives for most series (an episode), is the hbo-video row's (type=video,
    # on trial from 2026-12-12): ('hbo-video', uuid).
    found = web(url, r'https://play\.hbomax\.com/(?:show|movie)/(%s)(?:\?[^#]*)?' % UUID)
    if found:
        return found.group(1)
    # HBO Max's own US pages (no country in the address), as the list gives a few series' and films';
    # a page under a country is that country's id, never taken here.
    page = web(url, r'https://www\.hbomax\.com/(?:shows?|movies?)/(?:[a-z0-9-]{1,160}/)?(%s)(?:\?[^#]*)?' % UUID)
    if page:
        return page.group(1)
    found = web(url, r'https://play\.hbomax\.com/video/watch/(%s)(?:\?[^#]*)?' % UUID)
    return ('hbo-video', found.group(1)) if found else None


def id_disney(url, entry):
    found = web(url, r'https://www\.disneyplus\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?browse/(entity-%s)(?:\?[^#]*)?' % UUID)
    return found.group(1) if found else None


def id_prime(url, entry):
    if isinstance(entry, str) and re.fullmatch(r'amzn1\.dv\.gti\.' + UUID, entry):
        return entry
    found = web(url, r'https://(?:watch|www)\.amazon\.com/detail\?gti=(amzn1\.dv\.gti\.%s)(?:&[^#]*)?' % UUID)
    return found.group(1) if found else None


def id_youtube(url, entry):
    if isinstance(entry, str):
        found = re.fullmatch(r'#\??v=([A-Za-z0-9_-]{11})', entry)
        if found:
            return found.group(1)
    found = web(url, r'https://www\.youtube\.com/watch\?v=([A-Za-z0-9_-]{11})(?:&[^#]*)?')
    return found.group(1) if found else None


def id_plex(url, entry):
    # The whole watch.plex.tv address with autoplay=1, as the Samsung entry carries it; the web
    # address is the same string. The row's pattern decides whether it is one.
    inner = inner_json(entry)
    if isinstance(inner.get('assetId'), str):
        return inner['assetId']
    return url if isinstance(url, str) and url.startswith('https://watch.plex.tv/') else None


# app key -> (launch table row, the rule that finds that row's id in an offer's web address and
# Samsung entry). The row's own pattern is checked afterwards, always.
EXTRACT = {
    'app_netflix': ('netflix', id_netflix),
    'app_hulu': ('hulu', id_hulu),
    'app_hbo': ('hbo', id_hbo),
    'app_disney': ('disney', id_disney),
    'app_prime': ('prime', id_prime),
    'app_youtube': ('youtube', id_youtube),
    'app_plex': ('plex', id_plex),
}


def offer_id(table, service, url, entry_text):
    """(row key, id) for one offer of `service`, or (None, None): the id by the service's rule,
    kept only if the row takes it."""
    if service not in EXTRACT:
        return None, None
    key, rule = EXTRACT[service]
    row = table.rows.get(key)
    if row is None:
        return None, None
    ident = rule(url, samsung_entry(entry_text, row.target))
    if isinstance(ident, tuple):            # another row of the same app: (row key, id)
        key, ident = ident
        row = table.rows.get(key)
        if row is None or row.app != service:
            return None, None
    return (key, ident) if ident is not None and row.accepts(ident) else (None, None)


# ---- pictures --------------------------------------------------------------------------------------

def clean_jpeg(data, most=THUMB_BYTES, side=THUMB_SIDE):
    """A JPEG rewritten with only what draws it: its tables, frame and scans. Application and
    comment segments (Exif, ICC, thumbnails, text) are dropped, and anything after the end
    marker. None unless it is one baseline or progressive frame of 8-bit samples with one or
    three components, 16 to `side` pixels a side, and at most `most` bytes afterwards."""
    if not isinstance(data, (bytes, bytearray)) or len(data) > 4 * 1024 * 1024 or data[:2] != b'\xff\xd8':
        return None
    data = bytes(data)
    out = [b'\xff\xd8']
    i, frames, scans, n = 2, 0, 0, len(data)
    while True:
        if i + 2 > n or data[i] != 0xFF:
            return None
        while i < n and data[i] == 0xFF:        # fill bytes before a marker
            i += 1
        if i >= n:
            return None
        marker = data[i]
        i += 1
        if marker == 0xD9:                       # end of image
            break
        if marker in (0x00, 0x01) or 0xD0 <= marker <= 0xD8:
            return None
        if i + 2 > n:
            return None
        length = struct.unpack('>H', data[i:i + 2])[0]
        if length < 2 or i + length > n:
            return None
        segment = data[i:i + length]
        i += length
        if marker in (0xC0, 0xC1, 0xC2):
            if frames or length < 8:
                return None
            precision, height, width, components = segment[2], *struct.unpack('>HH', segment[3:7]), segment[7]
            if precision != 8 or components not in (1, 3) or not 16 <= width <= side or not 16 <= height <= side or length != 8 + 3 * components:
                return None
            frames += 1
        elif 0xC3 <= marker <= 0xCF and marker not in (0xC4, 0xC8):
            return None                          # lossless, hierarchical, arithmetic: not taken
        keep = marker in (0xC0, 0xC1, 0xC2, 0xC4, 0xDA, 0xDB, 0xDD)
        if not keep and not (0xE0 <= marker <= 0xEF or marker == 0xFE):
            return None
        if keep:
            out.append(b'\xff' + bytes([marker]) + segment)
        if marker == 0xDA:
            if not frames:
                return None
            scans += 1
            start = i
            while True:                          # the scan's data, up to the next real marker
                j = data.find(b'\xff', i)
                if j < 0 or j + 1 >= n:
                    return None
                follower = data[j + 1]
                if follower == 0x00 or 0xD0 <= follower <= 0xD7:
                    i = j + 2
                    continue
                if follower == 0xFF:
                    i = j + 1
                    continue
                i = j
                break
            out.append(data[start:i])
    if not frames or not scans:
        return None
    out.append(b'\xff\xd9')
    cleaned = b''.join(out)
    return cleaned if len(cleaned) <= most else None


# ---- the disk cache ----------------------------------------------------------------------------------

class DiskCache:
    """Titles and posters, in the instance's own state: a directory only its owner can enter,
    files only its owner can read, at most `files` of them and `total` bytes, nothing older than
    seven days. A stale or broken entry is as good as none. Keys are hashed into file names;
    search words are never a key."""

    def __init__(self, directory, files=256, total=4 * 1024 * 1024, fresh=FRESH_SECONDS, clock=time.time):
        self.directory = Path(directory)
        self.files, self.total, self.fresh, self.clock = files, total, fresh, clock
        self.directory.mkdir(mode=0o700, exist_ok=True)
        os.chmod(self.directory, 0o700)

    def path(self, kind, key):
        if not re.fullmatch('[a-z]{1,12}', kind):
            raise ValueError('cache kind')
        return self.directory / ('%s-%s' % (kind, hashlib.sha256(key.encode('utf-8')).hexdigest()[:32]))

    def get(self, kind, key):
        path = self.path(kind, key)
        try:
            info = os.lstat(path)
            if not stat.S_ISREG(info.st_mode) or info.st_size > self.total:
                return None
            if self.clock() - info.st_mtime > self.fresh:
                os.unlink(path)
                return None
            return path.read_bytes()
        except OSError:
            return None

    def put(self, kind, key, data):
        if len(data) > self.total // 4:
            return
        path = self.path(kind, key)
        tmp = path.with_name(path.name + '.tmp')
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_NOFOLLOW', 0), 0o600)
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
            now = self.clock()
            os.utime(tmp, (now, now))
            os.replace(tmp, path)
            self.prune()
        except OSError:
            pass                                    # a cache is a convenience: never an error

    def prune(self):
        entries = []
        for path in self.directory.iterdir():
            try:
                info = os.lstat(path)
            except OSError:
                continue
            if not stat.S_ISREG(info.st_mode) or path.name.endswith('.tmp'):
                continue
            entries.append((info.st_mtime, info.st_size, path))
        entries.sort(reverse=True)                  # newest first
        now, count, size = self.clock(), 0, 0
        for mtime, bytes_, path in entries:
            count += 1
            size += bytes_
            if count > self.files or size > self.total or now - mtime > self.fresh:
                try:
                    os.unlink(path)
                except OSError:
                    pass

    def get_json(self, kind, key):
        raw = self.get(kind, key)
        if raw is None:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return None

    def put_json(self, kind, key, value):
        self.put(kind, key, json.dumps(value, separators=(',', ':')).encode())


# ---- HTTP, bounded ------------------------------------------------------------------------------------

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def default_opener():
    return urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}),
                                       urllib.request.HTTPSHandler(context=ssl.create_default_context()))


def fetch(opener, request, timeout, most):
    """One request's body, at most `most` bytes. Unavailable for anything else; an HTTP 404 is
    Unavailable('http') with .status 404 so a caller can tell gone from broken."""
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read(most + 1)
    except urllib.error.HTTPError as error:
        problem = Unavailable('http')
        problem.status = error.code
        raise problem from None
    except (TimeoutError, ssl.SSLError, urllib.error.URLError, OSError) as error:
        timed_out = isinstance(error, TimeoutError) or isinstance(getattr(error, 'reason', None), TimeoutError)
        raise Unavailable('timeout' if timed_out else 'connection') from None
    if len(raw) > most:
        raise Unavailable('shape')
    return raw


def private_file(path, most=4096):
    """A private JSON file: a plain file only its owner may read, small. Nothing of it is logged."""
    try:
        info = os.lstat(path)
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) & 0o077 or info.st_size > most:
            raise Unavailable('config')
        with open(path, 'rb') as f:
            value = json.loads(f.read(most + 1).decode('utf-8'))
    except (OSError, ValueError):
        raise Unavailable('config') from None
    if not isinstance(value, dict):
        raise Unavailable('config')
    return value


# ---- an invented source ------------------------------------------------------------------------------

class Sample(Catalogue):
    """Six invented titles, to see the search page work without asking anyone. Its offers have no
    id, so a tap opens the service's app and never a title."""
    name = 'sample'
    TITLES = (('t1', 'The Lantern Keeper', 2021, 'movie', 'A keeper of lanterns learns why the last one never goes out.'),
              ('t2', 'The Lantern Keeper\'s Daughter', 2024, 'series', 'Years later, someone lights them all again.'),
              ('t3', 'Harbor Nine', 2019, 'series', 'Nine boats, one harbor, and a tide that comes in twice.'),
              ('t4', 'A Map of Small Rooms', 2016, 'movie', 'An architect walks through every house she drew.'),
              ('t5', 'Paper Weather', 2023, 'series', 'Two forecasters fold tomorrow\'s storms.'),
              ('t6', 'The Ninth Orchard', 2008, 'movie', 'A family plants a tree for everyone who leaves.'))

    def __init__(self, table, services, country='US', cache=None, opener=None):
        if not isinstance(country, str) or not re.fullmatch('[A-Z]{2}', country):
            raise ValueError('catalogue: country')
        self.services = tuple(services)

    def made(self, n):
        ident, name, year, kind, words = self.TITLES[n]
        obj = 'sample:' + ident
        held = [s for i, s in enumerate(self.services) if (i + n) % 3 == 0]
        return title(self.name, obj, name, year, kind, words, None,
                     [{'service': s, 'row': None, 'id': None, 'label': None, 'object': obj} for s in held])

    def search(self, text):
        words = text.casefold().split()
        return [self.made(n) for n, item in enumerate(self.TITLES) if words and all(w in item[1].casefold() for w in words)]

    def lookup(self, obj):
        return next((self.made(n) for n, item in enumerate(self.TITLES) if obj == 'sample:' + item[0]), None)

    def poster(self, key):
        return None


# ---- Plex library servers --------------------------------------------------------------------------------

# What tells two copies of one title apart, when two servers have it. From the item's own Media as
# a server's search returns it (Plex's published shape): the best file's resolution, HDR and
# source as its file name says them, and its bit rate; a series: its seasons and episodes. Only
# words from the lists below ever leave: never a path or a file name.
RESOLUTIONS = {'4k': ('4K', 4), '2160': ('4K', 4), '1080': ('1080P', 3), '720': ('720P', 2)}
SOURCES = ((re.compile(r'(?i)(?:^|[ ._\[(-])remux(?:$|[ ._\])(-])'), 'REMUX'),
           (re.compile(r'(?i)(?:^|[ ._\[(-])(?:blu-?ray|bdrip|brrip|bdremux)(?:$|[ ._\])(-])'), 'BLU-RAY'),
           (re.compile(r'(?i)(?:^|[ ._\[(-])(?:web-?dl|webrip|web)(?:$|[ ._\])(-])'), 'WEB'),
           (re.compile(r'(?i)(?:^|[ ._\[(-])hdtv(?:$|[ ._\])(-])'), 'HDTV'),
           (re.compile(r'(?i)(?:^|[ ._\[(-])(?:dvd|dvdrip|dvd5|dvd9)(?:$|[ ._\])(-])'), 'DVD'))
HDR = ((re.compile(r'(?i)(?:^|[ ._\[(-])(?:dv|dovi|dolby[ ._-]?vision)(?:$|[ ._\])(-])'), 'DV'),
       (re.compile(r'(?i)(?:^|[ ._\[(-])hdr(?:10\+?)?(?:$|[ ._\])(-])'), 'HDR'))


def plex_tags(item):
    """The tags of one search item, or None."""
    if item.get('type') == 'show':
        seasons, episodes = item.get('childCount'), item.get('leafCount')
        words = []
        if type(seasons) is int and seasons > 0:
            words.append('%d SEASON%s' % (seasons, '' if seasons == 1 else 'S'))
        if type(episodes) is int and episodes > 0:
            words.append('%d EPISODE%s' % (episodes, '' if episodes == 1 else 'S'))
        return ' · '.join(words) or None
    media = [m for m in item.get('Media') or () if isinstance(m, dict)] if isinstance(item.get('Media'), list) else []
    if not media:
        return None

    def rank(m):
        resolution = RESOLUTIONS.get(str(m.get('videoResolution', '')).lower(), ('SD', 1))[1]
        rate = m.get('bitrate') if type(m.get('bitrate')) is int else 0
        return (resolution, rate)
    best = max(media, key=rank)
    words = [RESOLUTIONS.get(str(best.get('videoResolution', '')).lower(), ('SD', 1))[0]] if best.get('videoResolution') else []
    names = ' '.join(str(p.get('file', '')).replace('\\', '/').rsplit('/', 1)[-1][:255]
                     for p in best.get('Part') or () if isinstance(p, dict))
    for pattern, word in HDR:
        if pattern.search(names):
            words.append(word)
            break
    for pattern, word in SOURCES:
        if pattern.search(names):
            words.append(word)
            break
    rate = best.get('bitrate')
    if type(rate) is int and rate >= 1000:
        words.append('%d MBPS' % round(rate / 1000))
    if len(media) > 1:
        words.append('%d VERSIONS' % len(media))
    while len(' · '.join(words)) > LABEL_UNITS:
        words.pop()                     # whole words only: the last ones go first
    return ' · '.join(words) or None


class PlexLibrary(Catalogue):
    """The library servers the household's Plex account can reach: its own and those shared with
    it. plex.tv lists them (once a day at most, kept in memory only, never on disk: the list
    carries each server's access token); each search is then one request to each server's own
    search, all servers at once (at most `servers` of them), and whatever has not answered when
    the source's few seconds are over is left out.

    The private file (owner-only, never in Git, never logged), as tools/ops/plex-link.py writes
    it from plex.tv's device-link PIN flow:
        {"version": 1, "token": the account's X-Plex-Token, "client_id": this gateway's
         identifier, "product": the name the account's device list shows}
    client_id and product go on every Plex request (X-Plex-Client-Identifier, X-Plex-Product);
    plex.tv is asked with the account's token and each server with its own access token from
    the resource list. Tokens travel only in request headers, never in an address.

    An offer is the launch table's `plex-library` row with the id <machineIdentifier>/<ratingKey>,
    labelled with the server's name. What a search tells a shared server: its owner's server
    sees the words (as it would from any Plex app signed in to this account).

    Built from Plex's published API shapes; the tests run on invented fixtures in those shapes
    (gateway/test-fixtures/catalogue/plex-*.json). Not yet run against plex.tv or a server."""
    name = 'plex'
    RESOURCES = 'https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1'
    KINDS = {'movie': 'movie', 'show': 'series'}
    MACHINE = re.compile('[0-9a-f]{40}')
    KEY = re.compile('[0-9]{1,12}')
    HOST = re.compile(r'https://[a-z0-9-]{1,80}\.[a-f0-9]{32}\.plex\.direct(?::[0-9]{1,5})?')
    THUMB = re.compile(r'/library/metadata/[0-9]{1,12}/thumb/[0-9]{1,12}')
    TOKEN = re.compile(r'[A-Za-z0-9._~+/=-]{16,1024}')       # nothing that could end a header
    LIST_SECONDS = 24 * 3600
    ADDRESSES = 4                    # addresses kept per server

    def __init__(self, table, config_path, cache=None, opener=None, timeout=3, most=12, servers=4, deadline=4.5, clock=time.monotonic):
        self.table, self.config_path = table, config_path
        self.cache, self.opener = cache, opener or default_opener()
        self.timeout, self.most, self.limit, self.deadline, self.clock = timeout, most, servers, deadline, clock
        self.listed, self.listed_at = None, None
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=servers, thread_name_prefix='plex-library')

    # -- the account and its servers --
    def account(self):
        """(token, client id, product) from the private file. Unavailable('config') for anything
        but that file's shape; nothing of it is ever in the error."""
        config = private_file(self.config_path)
        token, client, product = config.get('token'), config.get('client_id'), config.get('product')
        if set(config) != {'version', 'token', 'client_id', 'product'} or config['version'] != 1 or type(config['version']) is not int \
                or not isinstance(token, str) or not self.TOKEN.fullmatch(token) \
                or not isinstance(client, str) or not re.fullmatch('[A-Za-z0-9-]{8,64}', client) \
                or not isinstance(product, str) or not re.fullmatch('[ -~]{1,64}', product):
            raise Unavailable('config')
        return token, client, product

    def headers(self, token, client, product):
        return {'Accept': 'application/json', 'X-Plex-Token': token, 'X-Plex-Client-Identifier': client,
                'X-Plex-Product': product, 'User-Agent': CLIENT}

    def servers(self):
        """[{'machine', 'name', 'token', 'uris'}]: the servers of the account, their connections
        best first (the home network, then direct, then Plex's relay)."""
        now = self.clock()
        if self.listed is not None and now - self.listed_at < self.LIST_SECONDS:
            return self.listed
        token, client, product = self.account()
        raw = fetch(self.opener, urllib.request.Request(self.RESOURCES, headers=self.headers(token, client, product)), self.timeout, 512 * 1024)
        try:
            devices = json.loads(raw)
        except ValueError:
            raise Unavailable('shape') from None
        if not isinstance(devices, list):
            raise Unavailable('shape')
        found = []
        for device in devices:
            if not isinstance(device, dict) or 'server' not in str(device.get('provides', '')).split(','):
                continue
            machine, access = device.get('clientIdentifier'), device.get('accessToken')
            if not isinstance(machine, str) or not self.MACHINE.fullmatch(machine) or not isinstance(access, str) or not self.TOKEN.fullmatch(access):
                continue
            connections = [c for c in device.get('connections') or () if isinstance(c, dict) and isinstance(c.get('uri'), str) and self.HOST.fullmatch(c['uri'])]
            # Best first. A server on this home network (Plex says the public addresses match):
            # its local addresses, then direct, then Plex's relay. A server elsewhere (a shared
            # one): direct first, since its local addresses cannot be reached from here, then
            # those, then the relay. Seen 2026-12-11: with local first and two kept, the one
            # address that answered was dropped, and two servers answer only through the relay.
            here = device.get('publicAddressMatches') is True
            connections.sort(key=lambda c: (c.get('relay') is True, (c.get('local') is True) != here))
            if connections:
                found.append({'machine': machine, 'name': clip(device.get('name'), LABEL_UNITS) or 'Plex', 'token': access,
                              'client': client, 'product': product, 'uris': [c['uri'] for c in connections][:self.ADDRESSES]})
        self.listed, self.listed_at = found[:self.limit], now
        return self.listed

    def get(self, server, path, most, accept='application/json'):
        """One request to a server, by its first connection that answers. A connection that
        answered is tried first from then on."""
        problem = Unavailable('connection')
        for uri in list(server['uris']):
            headers = self.headers(server['token'], server['client'], server['product'])
            headers['Accept'] = accept
            try:
                raw = fetch(self.opener, urllib.request.Request(uri + path, headers=headers), self.timeout, most)
            except Unavailable as error:
                problem = error
                if error.reason == 'http':
                    break                       # the server answered: another address says the same
                # An address that did not answer goes to the back, so the next search starts
                # with the others and does not wait on it again first.
                server['uris'].remove(uri)
                server['uris'].append(uri)
                continue
            server['uris'].remove(uri)
            server['uris'].insert(0, uri)
            return raw
        raise problem

    # -- search --
    def search(self, text):
        """Every server asked at once; the titles of those that answered in time, in the
        servers' order. Unavailable only when there are servers and none answered."""
        servers = self.servers()
        if not servers:
            return []
        asked = [self.pool.submit(self.search_one, server, text) for server in servers]
        concurrent.futures.wait(asked, timeout=self.deadline)
        found, answered = [], 0
        for future in asked:
            if not future.done():
                future.cancel()                 # not begun: never sent; begun: its answer is not waited for
                continue
            titles = future.result()
            if titles is not None:
                answered += 1
                found += titles
        if not answered:
            raise Unavailable('connection')
        return found

    def search_one(self, server, text):
        """One server's titles for the words, or None when it could not be asked."""
        try:
            raw = self.get(server, '/hubs/search?' + urllib.parse.urlencode({'query': text, 'limit': self.most}), 512 * 1024)
            hubs = json.loads(raw)['MediaContainer'].get('Hub') or []
        except (Unavailable, ValueError, KeyError, TypeError, AttributeError):
            return None
        found = []
        for hub in hubs if isinstance(hubs, list) else ():
            if not isinstance(hub, dict) or hub.get('type') not in self.KINDS:
                continue
            for item in hub.get('Metadata') or ():
                parsed = self.parse(server, item)
                if parsed is not None:
                    found.append(parsed)
        return found[:self.most]

    def parse(self, server, item):
        if not isinstance(item, dict):
            return None
        kind, key, name = self.KINDS.get(item.get('type')), item.get('ratingKey'), clip(item.get('title'), TITLE_UNITS)
        if kind is None or not isinstance(key, str) or not self.KEY.fullmatch(key) or not name:
            return None
        ident = '%s/%s' % (server['machine'], key)
        row = self.table.rows.get('plex-library')
        linked = row is not None and row.accepts(ident)
        obj = '%s:%s' % (self.name, ident)
        thumb = item.get('thumb')
        poster = '%s:%s%s' % (self.name, server['machine'], thumb) if isinstance(thumb, str) and self.THUMB.fullmatch(thumb) else None
        return title(self.name, obj, name, year_of(item.get('year')), kind, clip(item.get('summary'), DESCRIPTION_UNITS), poster,
                     [{'service': 'app_plex', 'row': 'plex-library' if linked else None, 'id': ident if linked else None,
                       'label': server['name'], 'object': obj, 'tags': plex_tags(item)}])

    def server(self, machine):
        for server in self.servers():
            if server['machine'] == machine:
                return server
        return None

    def lookup(self, obj):
        name, _, ident = obj.partition(':')
        found = re.fullmatch('([0-9a-f]{40})/([0-9]{1,12})', ident)
        if name != self.name or not found:
            return None
        server = self.server(found.group(1))
        if server is None:
            return None                         # the server is no longer one of the account's
        try:
            raw = self.get(server, '/library/metadata/' + found.group(2), 512 * 1024)
        except Unavailable as error:
            if getattr(error, 'status', None) == 404:
                return None
            raise
        try:
            items = json.loads(raw)['MediaContainer'].get('Metadata') or []
        except (ValueError, KeyError, TypeError, AttributeError):
            raise Unavailable('shape') from None
        return self.parse(server, items[0]) if items else None

    def poster(self, key):
        name, _, rest = key.partition(':')
        found = re.fullmatch('([0-9a-f]{40})(/library/metadata/[0-9]{1,12}/thumb/[0-9]{1,12})', rest)
        if name != self.name or not found:
            return None
        if self.cache is not None:
            cached = self.cache.get('poster', key)
            if cached is not None:
                return cached
        server = self.server(found.group(1))
        if server is None:
            return None
        # The server's own transcoder shrinks the poster; the path it is given is the item's own.
        query = urllib.parse.urlencode({'width': 166, 'height': 250, 'minSize': 1, 'upscale': 0, 'format': 'jpeg', 'url': found.group(2)})
        picture = clean_jpeg(self.get(server, '/photo/:/transcode?' + query, 96 * 1024, accept='image/jpeg'))
        if picture is not None and self.cache is not None:
            self.cache.put('poster', key, picture)
        return picture


# ---- Watchmode (a stub) -------------------------------------------------------------------------------------

class Watchmode(Catalogue):
    """The documented, keyed alternative (api.watchmode.com), not built: it asks nothing.

    What is here is the mapping from Watchmode's documented shapes to this interface, so the
    rest is transport: `titles` reads an autocomplete-search answer, `offers` a title's sources
    (subscription and free only, region US), each id cut from the source's web address by the
    same per-service rules (EXTRACT) and checked against the launch table. Watchmode has no
    Samsung entries, so YouTube and Plex ids depend on its web addresses carrying them.

    To build: an API key in a private file (an account of the household's), `search` as one
    autocomplete-search request, and the sources of each title shown (one request per title:
    more than one request per search, so the result set must be small or the sources asked for
    only when a title is tapped). The free plan's request limit is to be checked first."""
    name = 'watchmode'
    SOURCES = {'netflix': 'app_netflix', 'hulu': 'app_hulu', 'max': 'app_hbo', 'hbo max': 'app_hbo', 'disney+': 'app_disney',
               'prime video': 'app_prime', 'amazon prime': 'app_prime', 'amazon prime video': 'app_prime',
               'plex': 'app_plex', 'youtube': 'app_youtube'}
    KINDS = {'movie': 'movie', 'tv_movie': 'movie', 'tv_series': 'series', 'tv_miniseries': 'series'}

    def __init__(self, table, services, region='US'):
        self.table, self.services, self.region = table, tuple(services), region

    def search(self, text):
        raise Unavailable('config')

    def lookup(self, obj):
        raise Unavailable('config')

    def poster(self, key):
        return None

    def titles(self, answer):
        """An autocomplete-search answer as titles without offers."""
        found = []
        for item in answer.get('results') or () if isinstance(answer, dict) else ():
            if not isinstance(item, dict) or item.get('result_type') != 'title' or type(item.get('id')) is not int:
                continue
            kind, name = self.KINDS.get(item.get('type')), clip(item.get('name'), TITLE_UNITS)
            if kind and name:
                found.append(title(self.name, '%s:%d' % (self.name, item['id']), name, year_of(item.get('year')), kind, '', None, []))
        return found

    def offers(self, sources, obj):
        """A title's sources as offers, one per household service, in the household's order."""
        best = {}
        for source in sources if isinstance(sources, list) else ():
            if not isinstance(source, dict) or source.get('type') not in ('sub', 'free') or source.get('region') != self.region:
                continue
            service = self.SOURCES.get(str(source.get('name', '')).casefold())
            if service is None or service not in self.services or best.get(service, (None, None))[0] is not None:
                continue
            best[service] = offer_id(self.table, service, source.get('web_url'), None)
        return [{'service': service, 'row': best[service][0], 'id': best[service][1], 'label': None, 'object': obj}
                for service in self.services if service in best]


# ---- several sources as one ------------------------------------------------------------------------------------

class Merged(Catalogue):
    """Sources as one catalogue, asked at once. Titles from different sources merge when their
    title and year agree (letters and digits only, case folded); the first source's words and
    poster are kept and the offers add up, each still knowing its own source. A source that
    cannot be asked, or has not answered when `deadline` seconds are over, is left out; only
    when none answers is the search Unavailable."""
    name = 'merged'

    def __init__(self, sources, deadline=5.0):
        self.sources = list(sources)
        self.deadline = deadline
        self.failed = []                # the sources left out of the last search, by name
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(self.sources)), thread_name_prefix='catalogue')

    def search(self, text):
        merged, order, answered, problem = {}, [], 0, Unavailable('timeout')
        self.failed = []
        asked = [self.pool.submit(source.search, text) for source in self.sources]
        concurrent.futures.wait(asked, timeout=self.deadline)
        for source, future in zip(self.sources, asked):
            if not future.done():
                future.cancel()
                self.failed.append(source.name)
                continue
            try:
                found = future.result()
            except Unavailable as error:
                problem = error
                self.failed.append(source.name)
                continue
            except Exception:
                self.failed.append(source.name)
                continue
            answered += 1
            for item in found:
                key = merge_key(item['title'], item['year'])
                if key not in merged:
                    merged[key] = dict(item, offers=list(item['offers']))
                    order.append(key)
                else:
                    kept = merged[key]
                    kept['offers'] += item['offers']
                    kept['poster'] = kept['poster'] or item['poster']
                    kept['description'] = kept['description'] or item['description']
        if not answered:
            raise problem
        return [merged[key] for key in order]

    def source(self, value):
        name = value.partition(':')[0] if isinstance(value, str) else None
        for source in self.sources:
            if source.name == name:
                return source
        return None

    def lookup(self, obj):
        source = self.source(obj)
        return source.lookup(obj) if source is not None else None

    def poster(self, key):
        source = self.source(key)
        return source.poster(key) if source is not None else None


# The sources a titles file may name. None is on until a file names it.
BUILT_IN = {'sample': Sample}


def source_named(name):
    """A source by its name in the titles file: a built-in one, or `Source` of a module catalogue_NAME.py beside this
    file. Either is a Catalogue made with (table, services, country, cache=, opener=)."""
    if not isinstance(name, str) or not re.fullmatch('[a-z][a-z0-9_]{0,31}', name):
        raise ValueError('catalogue: source is a name in small letters')
    if name in BUILT_IN:
        return BUILT_IN[name]
    try:
        made = importlib.import_module('catalogue_' + name).Source
    except (ImportError, AttributeError):
        raise ValueError('catalogue: there is no source of that name') from None
    if not (isinstance(made, type) and issubclass(made, Catalogue)):
        raise ValueError('catalogue: that source is not a Catalogue')
    return made


def build(config, table, services, state, opener=None):
    """The catalogue a room's private titles file asks for, one or both of:
        {"source": NAME, "country": "US"}   a source of titles (source_named)
        {"plex": "/path"}                   an owner-only file with the household's Plex account token
    `state` is the cache's directory."""
    keys = set(config) if isinstance(config, dict) else set()
    if keys not in ({'source', 'country'}, {'source', 'country', 'plex'}, {'plex'}):
        raise ValueError('catalogue: {"source", "country"}, {"plex"} or both')
    cache = DiskCache(state)
    sources = [source_named(config['source'])(table, services, config['country'], cache=cache, opener=opener)] if 'source' in config else []
    if 'plex' in config:
        path = config['plex']
        if not isinstance(path, str) or not path.startswith('/') or len(path) > 255 or '\x00' in path:
            raise ValueError('catalogue: plex is an absolute path')
        if 'app_plex' in services:
            sources.append(PlexLibrary(table, path, cache=cache, opener=opener))
    if not sources:
        raise ValueError('catalogue: plex is not one of the services')
    return Merged(sources) if len(sources) > 1 else sources[0]
