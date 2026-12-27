"""Reference validator and receiver model for home-data topics, version 1: weather and calendar.

This is the contract in executable form, for review alongside weather-calendar-v1.md. It is
standard-library Python with no I/O. It is a proposal: nothing here is wired into the gateway.

    validate(raw_bytes)                 -> envelope dict, or raises Invalid(code)
    validate_bundle(raw_bytes)          -> [(topic, envelope or None, code or None)], or raises Invalid
    check_clock(envelope, now, valid)   -> raises Invalid('invalid-time') for a future timestamp
    new_record()                        -> an empty per-topic receiver record
    apply(record, raw, now, valid, mono)-> (record, result): the receiver rule for one envelope
    freshness(record, now, valid, mono, same_boot) -> what a surface may claim about the topic

Every rejection is an Invalid with a short stable code. No other exception leaves validate().
"""
import json
import re
from datetime import datetime, timedelta, timezone

MAX_BYTES = 8192                 # one topic, UTF-8, envelope included
MAX_TOPICS = 8                   # per fetch
MAX_BUNDLE_BYTES = 72 * 1024     # one fetch: eight topics plus framing
MAX_SKEW_SECONDS = 120           # how far ahead of the receiver's clock fetchedAt may be
TOPICS = {'weather': 1, 'calendar': 1}
PUBLISHER = 'rupert-home'
CONDITIONS = ('clear', 'partly-cloudy', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'sleet',
              'thunderstorm', 'wind', 'unknown')
UNAVAILABLE_REASONS = ('source-unreachable', 'source-error', 'not-configured')

UTC = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$')
LOCAL = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$')
DATE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
EVENT_ID = re.compile(r'^[a-z0-9][a-z0-9_-]{0,31}$')


class Invalid(ValueError):
    """Rejected input. `code` is stable and safe to log; it never contains content."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


# ---- strict JSON -------------------------------------------------------------------------

def _pairs(pairs):
    """Reject a repeated key at any depth, so two parsers can never read two different values."""
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise Invalid('duplicate-key')
        obj[key] = value
    return obj


def _constant(_name):
    raise Invalid('non-finite-number')          # NaN, Infinity, -Infinity are not JSON


def _float(text):
    value = float(text)
    if value != value or value in (float('inf'), float('-inf')):
        raise Invalid('non-finite-number')      # for example 1e999
    return value


def _parse(raw, limit):
    _need(type(raw) is bytes and len(raw) <= limit, 'too-large')
    # Every rejection is raised outside the handler, so it never carries the original error:
    # a JSON or encoding error keeps a reference to the text it failed on.
    code = None
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=_pairs, parse_constant=_constant, parse_float=_float)
    except Invalid as problem:
        code = problem.code
    except (UnicodeDecodeError, ValueError, RecursionError):
        code = 'not-json'
    raise Invalid(code)


def _clean(text):
    """False for a string holding an unpaired surrogate, which JSON can escape but UTF-8 cannot carry."""
    try:
        text.encode('utf-8')
    except UnicodeEncodeError:
        return False
    return True


def _size(value):
    """Encoded size in bytes. An unpaired surrogate anywhere, key or value, is a rejection."""
    try:
        return len(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode('utf-8'))
    except UnicodeEncodeError:
        pass
    raise Invalid('invalid-unicode')


# ---- field checks ------------------------------------------------------------------------

def _need(condition, code):
    if not condition:
        raise Invalid(code)


def _keys(obj, required, optional=()):
    _need(type(obj) is dict, 'not-an-object')
    keys = set(obj)
    _need(set(required) <= keys, 'missing-field')
    _need(keys <= set(required) | set(optional), 'unknown-field')


def _int(value, low, high, code):
    _need(type(value) is int and low <= value <= high, code)   # bool is not int here
    return value


def _one_of(value, allowed, code):
    _need(type(value) is str and value in allowed, code)
    return value


def _text(value, low, high, code):
    """Plain text: a string of low..high code points, printable characters only."""
    _need(type(value) is str and low <= len(value) <= high, code)
    _need(all(ch.isprintable() for ch in value), code)
    return value


def _utc(value, code):
    _need(type(value) is str and UTC.match(value) is not None, code)
    try:
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except ValueError:
        raise Invalid(code)


def _local(value, code):
    """Home-local wall-clock time with its UTC offset. Returns an aware datetime."""
    _need(type(value) is str and LOCAL.match(value) is not None, code)
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        raise Invalid(code)
    _need(abs(moment.utcoffset()) <= timedelta(hours=14), code)
    return moment


def _date(value, code):
    _need(type(value) is str and DATE.match(value) is not None, code)
    try:
        return datetime.strptime(value, '%Y-%m-%d').date()
    except ValueError:
        raise Invalid(code)


def _weather(data):
    _keys(data, ('location', 'units', 'current', 'hourly', 'daily'))
    _text(data['location'], 1, 40, 'weather-location')
    _one_of(data['units'], ('F', 'C'), 'weather-units')
    current = data['current']
    _keys(current, ('temp', 'condition', 'high', 'low'))
    _int(current['temp'], -90, 140, 'weather-temp')
    _one_of(current['condition'], CONDITIONS, 'weather-condition')
    for bound in ('high', 'low'):
        if current[bound] is not None:
            _int(current[bound], -90, 140, 'weather-temp')
    if current['high'] is not None and current['low'] is not None:
        _need(current['low'] <= current['high'], 'weather-range')
    _need(type(data['hourly']) is list and len(data['hourly']) <= 12, 'weather-hourly')
    previous = None
    for row in data['hourly']:
        _keys(row, ('at', 'temp', 'condition'))
        at = _local(row['at'], 'weather-time')
        _need(at.minute == 0 and at.second == 0, 'weather-time')
        _int(row['temp'], -90, 140, 'weather-temp')
        _one_of(row['condition'], CONDITIONS, 'weather-condition')
        # Rows are one real hour apart. Comparing instants, not wall-clock hours, keeps the
        # repeated hour and the skipped hour of a daylight-saving change valid.
        _need(previous is None or at - previous == timedelta(hours=1), 'weather-hour-order')
        previous = at
    _need(type(data['daily']) is list and len(data['daily']) <= 5, 'weather-daily')
    last = None
    for row in data['daily']:
        _keys(row, ('date', 'high', 'low', 'condition'))
        day = _date(row['date'], 'weather-date')
        _int(row['high'], -90, 140, 'weather-temp')
        _int(row['low'], -90, 140, 'weather-temp')
        _need(row['low'] <= row['high'], 'weather-range')
        _one_of(row['condition'], CONDITIONS, 'weather-condition')
        _need(last is None or day > last, 'weather-date-order')
        last = day


def _calendar(data):
    _keys(data, ('day', 'events'))
    day = _date(data['day'], 'calendar-day')
    events = data['events']
    _need(type(events) is list and 1 <= len(events) <= 12, 'calendar-events')
    seen, order = set(), None
    for event in events:
        _keys(event, ('id', 'title', 'start', 'end', 'allDay', 'who'))
        _need(type(event['id']) is str and EVENT_ID.match(event['id']) is not None and event['id'] not in seen, 'calendar-id')
        seen.add(event['id'])
        _text(event['title'], 1, 80, 'calendar-title')
        _text(event['who'], 0, 24, 'calendar-who')
        _need(type(event['allDay']) is bool, 'calendar-all-day')
        start = _local(event['start'], 'calendar-time')
        end = None if event['end'] is None else _local(event['end'], 'calendar-time')
        _need(end is None or end >= start, 'calendar-time-order')
        if event['allDay']:
            _need(start.time().isoformat() == '00:00:00', 'calendar-all-day')
        # The agenda covers the day it names and the week after; nothing older, nothing far off.
        _need(day - timedelta(days=1) <= start.date() <= day + timedelta(days=7), 'calendar-window')
        key = (start, event['id'])          # aware datetimes order by instant
        _need(order is None or key > order, 'calendar-order')
        order = key


def _envelope(envelope):
    _need(type(envelope) is dict, 'not-an-object')
    topic = envelope.get('topic')
    _need(type(topic) is str and topic in TOPICS, 'unknown-topic')
    # Version is checked before the field set, so a newer shape reports as a version problem.
    _need(type(envelope.get('version')) is int and envelope['version'] == TOPICS[topic], 'unknown-version')
    _keys(envelope, ('topic', 'version', 'publisher', 'revision', 'fetchedAt', 'ttlSeconds', 'status', 'data'),
          optional=('reason',))
    # A consistency label only. Who the publisher really is comes from the authenticated fetch.
    _need(type(envelope['publisher']) is str and envelope['publisher'] == PUBLISHER, 'publisher')
    _int(envelope['revision'], 1, 2 ** 53 - 1, 'revision')
    _utc(envelope['fetchedAt'], 'invalid-time')
    _int(envelope['ttlSeconds'], 60, 86400, 'ttl')
    status = _one_of(envelope['status'], ('ok', 'empty', 'unavailable'), 'status')
    if status == 'unavailable':
        _one_of(envelope.get('reason'), UNAVAILABLE_REASONS, 'reason')
        _need(envelope['data'] is None, 'data-with-unavailable')
    else:
        _need('reason' not in envelope, 'reason')
        if status == 'empty':
            # "Nothing to show" is a real answer for a calendar. Weather always has a value.
            _need(topic == 'calendar', 'empty-not-allowed')
            _need(envelope['data'] is None, 'data-with-empty')
        elif topic == 'weather':
            _weather(envelope['data'])
        else:
            _calendar(envelope['data'])
    return envelope


def _guarded(check, value):
    """Last line of defence: a shape this code did not anticipate is still only a rejection."""
    code = None
    try:
        return check(value)
    except Invalid as problem:
        code = problem.code
    except (TypeError, KeyError, AttributeError, IndexError, OverflowError, ValueError, RecursionError):
        code = 'malformed'
    raise Invalid(code)


def _sized_envelope(value):
    _need(_size(value) <= MAX_BYTES, 'too-large')
    return _envelope(value)


def validate(raw):
    """Parse and check one topic envelope. Returns the envelope dict or raises Invalid."""
    return _guarded(_sized_envelope, _parse(raw, MAX_BYTES))


def validate_bundle(raw):
    """Check one fetch: {"version": 1, "topics": [envelope, ...]}.

    A bundle that is not strict JSON, is too large or has the wrong frame is rejected whole.
    Inside a good frame each topic stands alone: one bad topic does not block the others.
    Returns [(topic name or None, envelope or None, code or None)] in the order sent.
    """
    bundle = _parse(raw, MAX_BUNDLE_BYTES)
    _keys(bundle, ('version', 'topics'))
    _need(type(bundle['version']) is int and bundle['version'] == 1, 'unknown-version')
    topics = bundle['topics']
    _need(type(topics) is list and len(topics) <= MAX_TOPICS, 'too-many-topics')
    out, seen = [], set()
    for item in topics:
        name = item.get('topic') if type(item) is dict and type(item.get('topic')) is str else None
        if name is not None and not _clean(name):
            name = None          # never hand back a name that cannot be written down
        try:
            _need(name not in seen, 'duplicate-topic')
            out.append((name, _guarded(_sized_envelope, item), None))
        except Invalid as problem:
            out.append((name, None, problem.code))
        if name is not None:
            seen.add(name)
    return out


# ---- receiver model ----------------------------------------------------------------------

def check_clock(envelope, now, clock_valid=True):
    """Reject an envelope stamped in the receiver's future.

    A receiver whose own clock is not known to be right cannot judge this and accepts the
    envelope; freshness() then refuses to call anything fresh until an age can be established.
    """
    if not clock_valid:
        return
    fetched = _utc(envelope['fetchedAt'], 'invalid-time')
    _need((fetched - now).total_seconds() <= MAX_SKEW_SECONDS, 'invalid-time')


def new_record():
    """Per-topic receiver state. `revision` and `status` describe the newest envelope applied,
    whatever its status. `last_good` is the newest ok or empty content and keeps its own
    revision, so an `unavailable` notice moves the sequence on without touching the content."""
    return {'revision': 0, 'status': None, 'last_good': None}


def apply(record, raw, now, clock_valid, monotonic):
    """The receiver rule for one incoming envelope.

    Returns (record, result). When the envelope is not applied the SAME record object comes
    back, untouched, and result['code'] says why; a rejection can never damage what is stored.

    The sequence is one durable, forward-only revision per topic. There is no in-band way to
    start over: a lower or equal revision is ignored whatever else it says, which is what
    stops a late or replayed envelope from an earlier publisher instance.
    """
    try:
        envelope = validate(raw)
        check_clock(envelope, now, clock_valid)
    except Invalid as problem:
        return record, {'applied': False, 'code': problem.code}
    if envelope['revision'] <= record['revision']:
        return record, {'applied': False, 'code': 'stale-revision'}
    updated = {'revision': envelope['revision'], 'status': envelope['status'], 'last_good': record['last_good']}
    if envelope['status'] != 'unavailable':
        fetched = _utc(envelope['fetchedAt'], 'invalid-time')
        updated['last_good'] = {
            'envelope': envelope,
            'revision': envelope['revision'],
            # How old the content already was when it arrived, if the clock could be trusted.
            'source_age_at_receipt': (now - fetched).total_seconds() if clock_valid else None,
            'received_monotonic': monotonic,
        }
    return updated, {'applied': True, 'code': ''}


def freshness(record, now, clock_valid, monotonic, same_boot=True):
    """What a surface may claim about a topic.

    now, clock_valid   the receiver's wall clock and whether it is known to be right
    monotonic          the receiver's monotonic clock, in seconds
    same_boot          False after a restart, when stored monotonic readings mean nothing

    Returns {'state', 'reason', 'sourceAgeSeconds', 'receivedAgeSeconds'}.
      state    fresh | stale | missing
      sourceAgeSeconds     age of the content since the publisher fetched it, or None if that
                           cannot be established
      receivedAgeSeconds   time since this receiver took the content in, or None after a restart

    The source age is fixed once, with a trusted clock, and then only grows with monotonic
    time. A later wall-clock jump cannot make content younger, receiving the same content
    again does not restart anything, and when no age can be established the content is stale.
    """
    good = record['last_good']
    if good is None:
        reason = 'publisher-unavailable' if record['status'] == 'unavailable' else 'never-received'
        return {'state': 'missing', 'reason': reason, 'sourceAgeSeconds': None, 'receivedAgeSeconds': None}
    received = monotonic - good['received_monotonic'] if same_boot else None
    if same_boot and good['source_age_at_receipt'] is not None:
        source = good['source_age_at_receipt'] + received
    elif clock_valid:
        source = (now - _utc(good['envelope']['fetchedAt'], 'invalid-time')).total_seconds()
    else:
        source = None

    def result(state, reason):
        return {'state': state, 'reason': reason, 'sourceAgeSeconds': source, 'receivedAgeSeconds': received}

    if record['status'] == 'unavailable':
        return result('stale', 'publisher-unavailable')
    if source is None:
        return result('stale', 'clock-unset')
    if source < -MAX_SKEW_SECONDS:
        # The clock has gone back behind the content, or the content was taken in while the
        # clock was unknown and turns out to be stamped ahead of it. Its age cannot be trusted.
        return result('stale', 'invalid-time')
    if source > good['envelope']['ttlSeconds']:
        return result('stale', 'expired')
    return result('fresh', '')
