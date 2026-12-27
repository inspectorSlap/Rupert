"""Display data from RupertHome, the household's agent in Google Cloud: the weather.

The house dials out and nothing dials in: about once a minute this asks RupertHome's house endpoint for every topic it publishes,
checks the answer with the contract's own validator (home_data_topics.py, a link to
protocol/home-data/validate.py), keeps the last good copy and says what a tablet may be shown
(protocol/home-data-v1.md). It is display only: nothing in an answer is ever acted on.

The private file, homedata.json, owner-only: {"base_url", "token"}. The token is RupertHome's
"home-data" credential for this house and is sent to that one host only, never logged. An
event in the log is a fixed word: never the answer, the address or the server's own error.
"""
import json, os, random, re, stat, tempfile, time, urllib.error, urllib.request, ssl
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
import home_data_topics as topics

# The topics a tablet can be sent today. The calendar is in the contract, and no surface shows it.
RELAYED = ('weather',)
# The house's own RupertHome: REGION-PROJECT.cloudfunctions.net, whatever its project is called.
HOST = r'[a-z0-9-]{1,63}\.cloudfunctions\.net'
TOKEN = '[A-Za-z0-9_-]{43,128}'
INTERVAL = 60                  # seconds between two fetches, give or take JITTER
JITTER = 10
TIMEOUT = 10
KEPT_BYTES = 4 * topics.MAX_BYTES
# systemd-timesyncd makes this file once the clock has been set from the network in this boot.
CLOCK_SET = '/run/systemd/timesync/synchronized'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """The credential goes to the one configured host: a redirect is a failed fetch."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def parse_config(config):
    """The private file's two fields, or ValueError (which names neither's value)."""
    if not isinstance(config, dict) or set(config) != {'base_url', 'token'} or not all(isinstance(v, str) for v in config.values()):
        raise ValueError('home data: base_url and token')
    url = urlsplit(config['base_url'])
    if url.scheme != 'https' or not re.fullmatch(HOST, url.netloc) or not re.fullmatch('/[a-z]{1,32}', url.path) or url.query or url.fragment:
        raise ValueError('home data: base_url is not RupertHome\'s house endpoint')
    if not re.fullmatch(TOKEN, config['token']):
        raise ValueError('home data: token')
    return config['base_url'], config['token']


class Store:
    """The newest record of each topic, kept across a restart (the contract's "Sequence": the
    highest revision applied must be durable). Owner-only, written whole or not at all."""
    def __init__(self, path):
        self.path = Path(path)

    def load(self):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return {}
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077 or info.st_size > KEPT_BYTES:
                raise ValueError('unsafe file')
            kept = json.loads(stream.read(KEPT_BYTES + 1))
        if not isinstance(kept, dict) or set(kept) != {'version', 'topics'} or kept['version'] != 1 or not isinstance(kept['topics'], dict):
            raise ValueError('schema')
        return {name: self.record(name, kept['topics'][name]) for name in RELAYED if name in kept['topics']}

    @staticmethod
    def record(name, kept):
        """One kept record as the receiver model has it. Monotonic readings are not kept: after a
        restart the age comes from the clock again, or the content is stale."""
        if not isinstance(kept, dict) or set(kept) != {'revision', 'status', 'good'} or kept['status'] not in ('ok', 'empty', 'unavailable'):
            raise ValueError('record')
        if type(kept['revision']) is not int or kept['revision'] < 1:
            raise ValueError('record')
        good = kept['good']
        if good is not None:
            good = topics.validate(encode(good))
            if good['topic'] != name or good['status'] == 'unavailable' or good['revision'] > kept['revision']:
                raise ValueError('record')
            good = {'envelope': good, 'revision': good['revision'], 'source_age_at_receipt': None, 'received_monotonic': 0.0}
        return {'revision': kept['revision'], 'status': kept['status'], 'last_good': good}

    def save(self, records):
        kept = {name: {'revision': r['revision'], 'status': r['status'], 'good': r['last_good']['envelope'] if r['last_good'] else None}
                for name, r in records.items() if r['revision'] > 0}
        fd, name = tempfile.mkstemp(prefix='.home-data-', suffix='.tmp', dir=self.path.parent)      # mode 600
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(encode({'version': 1, 'topics': kept}))
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
        except BaseException:
            os.unlink(name)
            raise


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def weather_row(data):
    """What a tablet draws, and no more: no text at all, the place included."""
    return {'units': data['units'], 'current': {k: data['current'][k] for k in ('temp', 'condition', 'high', 'low')},
            'daily': [{k: day[k] for k in ('date', 'high', 'low', 'condition')} for day in data['daily']]}


class HomeData:
    def __init__(self, config, state, clock_set=None, now=None, monotonic=time.monotonic):
        self.base, self.token = parse_config(config)
        self.store = Store(state)
        self.clock_set = clock_set or (lambda: os.path.exists(CLOCK_SET))
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.monotonic = monotonic
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.etag = None
        self.said = None
        try:
            self.records = self.store.load()
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            self.records = {}
            self.say('kept_copy_refused')
        self.restored = set(self.records)       # records whose age is not measured in this run

    def say(self, outcome):
        """One line when the outcome changes, not one a minute."""
        if outcome != self.said:
            self.said = outcome
            print(json.dumps({'event': 'home_data', 'state': outcome}), flush=True)

    def get(self):
        """The answer's bytes, or None when nothing is newer than the last one taken."""
        headers = {'Authorization': 'Bearer ' + self.token, 'Accept': 'application/json'}
        if self.etag:
            headers['If-None-Match'] = self.etag
        request = urllib.request.Request(self.base + '/home-data', headers=headers, method='GET')
        try:
            with self.opener.open(request, timeout=TIMEOUT) as response:
                if response.status != 200 or response.headers.get_content_type() != 'application/json':
                    raise ValueError('answer')
                raw = response.read(topics.MAX_BUNDLE_BYTES + 1)
                tag = response.headers.get('ETag')
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            if code == 304 and self.etag:
                return None
            raise Refused(code) from None
        self.etag = tag if isinstance(tag, str) and re.fullmatch('"[A-Za-z0-9_-]{1,128}"', tag) else None
        return raw

    def refresh(self):
        """One fetch, applied. Never raises: what went wrong is a word in the log, and what was
        last good stays what it was, ageing."""
        try:
            raw = self.get()
            if raw is not None:
                self.take(raw)
            self.say('live')
        except Refused as refused:
            self.etag = None
            self.say('credential_refused' if refused.code in (401, 403) else 'refused')
        except topics.Invalid as problem:
            self.etag = None
            self.say('answer_' + problem.code)
        except (OSError, ValueError):
            self.say('unreachable')
        except Exception:               # whatever else: the room's other capabilities go on
            self.say('error')

    def take(self, raw):
        applied = False
        for name, envelope, code in topics.validate_bundle(raw):
            if name not in RELAYED:
                continue
            if code is not None:
                raise topics.Invalid(code)
            record = self.records.get(name) or topics.new_record()
            record, result = topics.apply(record, encode(envelope), self.now(), self.clock_set(), self.monotonic())
            if result['applied']:
                self.records[name] = record
                # An "unavailable" keeps the content it had, whose age is still the restored one's.
                if envelope['status'] != 'unavailable':
                    self.restored.discard(name)
                applied = True
            elif result['code'] != 'stale-revision':
                raise topics.Invalid(result['code'])
        if applied:
            try:
                self.store.save(self.records)
            except OSError:
                print(json.dumps({'event': 'home_data_not_kept'}), flush=True)

    def frame(self, name='weather'):
        """The home_data frame a tablet is sent (protocol/home-data-v1.md), or None: nothing good
        has ever arrived, and nothing is then shown."""
        record = self.records.get(name)
        if record is None:
            return None
        fresh = topics.freshness(record, self.now(), self.clock_set(), self.monotonic(), same_boot=name not in self.restored)
        if fresh['state'] == 'missing':
            return None
        envelope = record['last_good']['envelope']
        return {'v': 1, 'type': 'home_data', 'topic': name, 'state': fresh['state'], 'fetched_at': envelope['fetchedAt'], 'data': weather_row(envelope['data'])}

    def pause(self):
        return INTERVAL + random.uniform(-JITTER, JITTER)


class Refused(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code
