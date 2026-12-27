"""Offline reader for the content-free Cync session trace (see cync_session_trace.py).

Reads captured Home Assistant log text, keeps only the trace records, and says for each
lamp command what came back and what the session looked like when it was written. No
network, no Home Assistant, no lamp command. It reports what was recorded; it does not
decide the cause. If Home Assistant started more than once in the capture, only the last
run is reported.

    python3 cync_trace_report.py CAPTURED_LOG [CAPTURED_LOG ...]
"""
import json
import sys

START = '{"cync_trace":1,'
ACK_MS = 5000       # an acknowledgement or reply later than this is not counted as one
PUSH_MS = 12000     # the gateway's existing confirmation window; not a new timeout
CONTEXT_MS = 300000
PIPED = (7, 8)
PUSH = (4, 8)      # frames a device sends unasked; 8 also carries replies
PING = 13


def load(lines):
    """Trace records in the order they were written; anything else in the log is ignored."""
    records = []
    for line in lines:
        start = line.find(START)
        if start < 0:
            continue
        end = line.find('}', start)
        if end < 0:
            continue
        try:
            record = json.loads(line[start:end + 1])
        except ValueError:
            continue
        if isinstance(record, dict) and isinstance(record.get('ms'), int) \
                and isinstance(record.get('n'), int) and isinstance(record.get('ev'), str):
            records.append(record)
    return records


def runs(records):
    """Split at each Home Assistant start: the record number begins again at 1."""
    out = []
    for record in records:
        if not out or record['n'] <= out[-1][-1]['n']:
            out.append([])
        out[-1].append(record)
    return out


def _first(records, start, limit_ms, test):
    origin = records[start]['ms']
    for record in records[start + 1:]:
        if record['ms'] - origin > limit_ms:
            return None
        if test(record):
            return record
    return None


def _request(records, index):
    """What followed one written request (a lamp command or a status poll)."""
    sent = records[index]
    conn, peer = sent.get('c'), sent.get('peer')
    ack = _first(records, index, ACK_MS, lambda r: r['ev'] == 'rx' and r.get('c') == conn
                 and r.get('type') == 7 and r.get('resp') == 1 and 'ctr' in sent
                 and r.get('ctr') == sent['ctr'])
    reply = _first(records, index, ACK_MS, lambda r: r['ev'] == 'rx' and r.get('c') == conn
                   and r.get('type') in PIPED and 'iseq' in sent
                   and r.get('iseq') == sent['iseq'])
    framed = _first(records, index, ACK_MS, lambda r: r['ev'] == 'rx' and r.get('c') == conn
                    and r.get('type') in PIPED and 'iseq' in r and r.get('peer') == peer)
    out = {'n': sent['n'], 'utc': sent.get('utc'), 'm': sent.get('m'), 'c': conn, 'peer': peer,
           'ctr': sent.get('ctr'), 'iseq': sent.get('iseq'), 'icmd': sent.get('icmd')}
    for key in ('wait_ms', 'closing', 'lost', 'wbuf', 'wbuf_tcp', 'outq_before', 'outq',
                'rx_age_ms', 'pong_age_ms'):
        if key in sent:
            out[key] = sent[key]
    out['ack_ms'] = None if ack is None else ack['ms'] - sent['ms']
    out['ack_st'] = None if ack is None else ack.get('st')
    out['reply_ms'] = None if reply is None else reply['ms'] - sent['ms']
    out['peer_frame_ms'] = None if framed is None else framed['ms'] - sent['ms']
    return out


def _command(records, index, polls):
    out = _request(records, index)
    sent = records[index]
    push = _first(records, index, PUSH_MS, lambda r: r['ev'] == 'rx' and r.get('type') in PUSH
                  and ('iseq' not in sent or r.get('iseq') != sent['iseq']))
    out['push_ms'] = None if push is None else push['ms'] - sent['ms']
    out['push_same_peer'] = None if push is None else push.get('peer') == sent.get('peer')
    out['push_same_connection'] = None if push is None else push.get('c') == sent.get('c')

    before = [r for r in records[:index] if sent['ms'] - r['ms'] <= CONTEXT_MS]
    logins = [r for r in records[:index] if r['ev'] == 'login_ack']
    out['since_login_ms'] = sent['ms'] - logins[-1]['ms'] if logins else None
    out['closes_300s'] = sum(1 for r in before if r['ev'] in ('connection_lost', 'disconnect_frame'))
    out['connects_300s'] = sum(1 for r in before if r['ev'] == 'connection_made')
    out['managers_writing_300s'] = len({r.get('m') for r in before + [sent]
                                        if r['ev'] == 'tx' and r.get('m') is not None})
    earlier = [p for p in polls if p['n'] < sent['n']]
    if earlier:
        poll = earlier[-1]
        out['last_poll'] = {'age_ms': sent['ms'] - records[poll['_index']]['ms'],
                            'same_peer': poll['peer'] == sent.get('peer'),
                            'ack_ms': poll['ack_ms'], 'reply_ms': poll['reply_ms'],
                            'peer_frame_ms': poll['peer_frame_ms']}
    else:
        out['last_poll'] = None

    answered = out['ack_ms'] is not None or out['reply_ms'] is not None
    if sent.get('lost') or sent.get('closing'):
        out['seen'] = 'written-to-a-closed-connection'
    elif answered and push is not None:
        out['seen'] = 'answered-and-state-push'
    elif answered:
        out['seen'] = 'answered-no-state-push'
    elif push is not None:
        out['seen'] = 'state-push-without-answer'
    else:
        out['seen'] = 'no-answer-no-state-push'
    return out


def _by_type(records):
    """Counts per direction, frame type and response bit, e.g. 'rx 7 response'."""
    counts = {}
    for record in records:
        if record['ev'] in ('tx', 'rx') and 'type' in record:
            key = '%s %d %s' % (record['ev'], record['type'],
                                'response' if record.get('resp') else 'request')
            counts[key] = counts.get(key, 0) + 1
    return counts


def report(records):
    polls, commands, connections = [], [], {}
    for index, record in enumerate(records):
        conn = record.get('c')
        if conn is not None:
            entry = connections.setdefault(conn, {'c': conn, 'm': None, 'made_ms': None,
                                                  'login_ack_ms': None, 'ended_ms': None,
                                                  'end': None})
            if record.get('m') is not None:
                entry['m'] = record['m']
            if record['ev'] == 'connection_made':
                entry['made_ms'] = record['ms']
            elif record['ev'] == 'login_ack' and entry['login_ack_ms'] is None:
                entry['login_ack_ms'] = record['ms']
            elif record['ev'] == 'disconnect_frame' and entry['end'] is None:
                entry.update(ended_ms=record['ms'], end='disconnect_frame', code=record.get('code'))
            elif record['ev'] == 'connection_lost' and entry['end'] is None:
                entry.update(ended_ms=record['ms'], end='connection_lost',
                             clean=record.get('clean'), cls=record.get('cls'))
        if record['ev'] == 'tx' and record.get('type') == 7 and not record.get('resp') \
                and 'iseq' in record:
            if record.get('ctl'):
                commands.append(_command(records, index, polls))
            else:
                poll = _request(records, index)
                poll['_index'] = index
                polls.append(poll)

    pings = [r for r in records if r['ev'] == 'tx' and r.get('type') == PING]
    pongs = [r for r in records if r['ev'] == 'rx' and r.get('type') == PING]
    pong_times = [r['pong_ms'] for r in pongs if 'pong_ms' in r]
    stops = [r for r in records if r['ev'] == 'trace_stopped']
    errors = {}
    for record in records:
        if record['ev'] == 'parse_error':
            name = record.get('cls', 'unknown')
            errors[name] = errors.get(name, 0) + 1
    return {
        'records': len(records),
        'span_ms': records[-1]['ms'] - records[0]['ms'] if records else 0,
        'stopped': stops[0].get('why') if stops else None,
        'managers': max([r['m'] for r in records if r.get('m') is not None], default=0),
        'managers_alive_max': max([r['alive'] for r in records if 'alive' in r], default=0),
        'connections': [connections[key] for key in sorted(connections)],
        'pings': {'sent': len(pings), 'answered': len(pongs),
                  'slowest_ms': max(pong_times, default=None)},
        'polls': {'sent': len(polls),
                  'acked': sum(1 for p in polls if p['ack_ms'] is not None),
                  'replied': sum(1 for p in polls if p['reply_ms'] is not None),
                  'peer_framed': sum(1 for p in polls if p['peer_frame_ms'] is not None),
                  'peers': sorted({p['peer'] for p in polls if p['peer'] is not None})},
        'state_pushes': sum(1 for r in records if r['ev'] == 'rx' and r.get('type') in PUSH),
        'frames_by_type': _by_type(records),
        'writes_to_closed': sum(1 for r in records if r['ev'] == 'tx'
                                and (r.get('lost') or r.get('closing'))),
        'frames_after_close': sum(1 for r in records if r['ev'] == 'rx' and r.get('lost')),
        'parse_errors': errors,
        'slow_callbacks': sum(1 for r in records if r['ev'] == 'callback_slow'),
        'commands': commands,
    }


def main(argv):
    if len(argv) < 2:
        print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
        return 2
    records = []
    for path in argv[1:]:
        with open(path, encoding='utf-8', errors='replace') as handle:
            records.extend(load(handle))
    split = runs(records)
    result = report(split[-1] if split else [])
    result['home_assistant_starts_in_capture'] = len(split)
    json.dump(result, sys.stdout, indent=1, sort_keys=True)
    sys.stdout.write('\n')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
