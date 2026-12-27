#!/usr/bin/env python3
"""The checklist for mapping one app's on-screen letter grid, made from a draft map.

    tools/ops/tv-grid-session plan DRAFT.json              print the numbered checklist
    tools/ops/tv-grid-session run ROOM DRAFT.json          walk it; DRY RUN: keys are named, not sent
    tools/ops/tv-grid-session run ROOM DRAFT.json --send   walk it, sending each key through tv-grid-key
        --from N     begin at step N (after a stop: put the highlight where that step says first)
        --log FILE   the session record (default: DRAFT.session.json beside the draft)

The procedure is docs/tv-grid-mapping.md. A person is at the TV with the
app's search screen open and writes the draft from what they see (the rows of keys, where the
highlight starts). This tool turns the draft into the steps that check it: every row, every
edge, every wide key, every stated move, Select and the special keys, the home keys. Each step
is announced (which keys, what the draft expects), begins only when the operator presses Enter
(START), sends its keys one at a time, and then asks what the person saw.

It stops at the first surprise. A step whose result is not what the draft says, or a key that
was not confirmed sent, ends the session: nothing more is sent. The draft is corrected (a
`moves` entry, a row, an edge rule) and the session resumed with --from, once the person
says the TV is as the step expects. Keys go only through tools/ops/tv-grid-key (the gateway's own key
path, one key per request, never resent).
"""
import argparse
import datetime
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent.parent / 'gateway'))
import tv_grid  # noqa: E402
import tv_grid_key  # noqa: E402

OPPOSITE = {'up': 'down', 'down': 'up', 'left': 'right', 'right': 'left'}


def name(grid, state):
    token = grid.token[state]
    shown = token if len(token) > 1 else '"%s"' % token
    return '%s (%s row %d, column %d)' % (shown, state[0], state[1] + 1, state[2] + 1)


def on(grid, state):
    return 'the highlight is on %s' % name(grid, state)


def keys_of(grid, layout):
    """The first cell of every key of a layout, in reading order."""
    return sorted(s for s in grid.token if s[0] == layout and grid.span[s][0] == s[2])


def steps(grid):
    """The checklist: [{n, section, before, keys, expect}]. `before` is where the highlight must
    be when the step starts; the cursor is followed through the draft from step to step."""
    out = []
    at = [grid.start]

    def add(section, keys, expect, before=None):
        out.append({'n': len(out) + 1, 'section': section, 'before': before, 'keys': list(keys), 'expect': expect})

    def go(target):
        keys = [key for key, _ in grid.path(at[0], target)]
        at[0] = target
        return keys

    def walk(direction, most=32):
        """Keys along a row until the arrow no longer moves onto a new key: (keys, passed)."""
        keys, passed, seen = [], [], {at[0]}
        while len(keys) < most:
            target = grid.move(at[0], direction)
            if target is None or target in seen:
                break
            keys.append(direction)
            passed.append(target)
            seen.add(target)
            at[0] = target
        return keys, passed

    def rows(layout, section):
        """Every row once, from whichever end is nearer (so the rows are walked back and forth)."""
        for r, _ in enumerate(grid.layouts[layout]):
            row = [s for s in keys_of(grid, layout) if s[1] == r and s in grid.reach(at[0])]
            if not row:
                continue
            ends = [(row[0], 'right'), (grid.settle((layout, r, grid.span[row[-1]][1])), 'left')]
            first, direction = min(ends, key=lambda end: grid.reach(at[0])[end[0]][0])
            before = on(grid, at[0])
            keys = go(first)
            more, passed = walk(direction)
            add(section, keys + more, 'row %d: the highlight goes to %s%s' % (
                r + 1, name(grid, first),
                ', then passes %s and ends on %s' % (', '.join(grid.token[s] for s in passed[:-1]) or 'nothing', name(grid, passed[-1])) if passed else ' and has nowhere to go'), before)

    start_layout = grid.start[0]
    add('start', grid.start_keys, 'the search line is empty and the highlight is on %s' % name(grid, grid.start),
        "the app's search screen has just been opened with the remote; nothing else was pressed")
    rows(start_layout, 'rows')

    for direction in tv_grid.ARROWS:
        rule = grid.edges[direction]
        edge = [s for s in keys_of(grid, start_layout) if s in grid.reach(at[0]) and (
            (direction == 'up' and s[1] == 0) or (direction == 'down' and s[1] == len(grid.layouts[start_layout]) - 1) or
            (direction == 'left' and s[2] == 0) or (direction == 'right' and grid.span[s][1] == len(grid.layouts[start_layout][s[1]]) - 1))]
        edge = [s for s in edge if (start_layout, s[1], s[2], direction) not in grid.stated]
        if not edge:
            continue
        key = edge[len(edge) // 2]
        before = on(grid, at[0])
        keys = go(key) + [direction]
        if rule == 'stop':
            add('edges', keys, '%s at the edge: nothing moves, the highlight stays on %s' % (direction.upper(), name(grid, key)), before)
        elif rule == 'wrap':
            target = grid.move(key, direction)
            add('edges', keys, '%s at the edge: the highlight jumps to %s' % (direction.upper(), 'a key the draft does not name' if target is None else name(grid, target)), before)
            if target is not None:
                at[0] = target
        else:
            add('edges', keys, '%s at the edge: the highlight LEAVES the grid (say where it went)' % direction.upper(), before)
            add('edges', [OPPOSITE[direction]], 'the highlight comes back onto %s' % name(grid, key), 'the highlight is off the grid, where the last step left it')

    for key in keys_of(grid, start_layout):
        first, last = grid.span[key]
        if first == last or key not in grid.reach(at[0]):
            continue
        for direction in ('up', 'down'):
            below = (key[0], key[1] + (1 if direction == 'up' else -1), last)
            if below in grid.token and grid.move(below, direction) is not None and grid.same_key(grid.move(below, direction), key):
                before = on(grid, at[0])
                keys = go(below) + [direction, OPPOSITE[direction]]
                back = grid.move(grid.move(below, direction), OPPOSITE[direction])
                add('wide keys', keys, '%s onto %s, then %s: the highlight ends on %s' % (
                    direction.upper(), grid.token[key], OPPOSITE[direction].upper(), 'a key the draft does not name' if back is None else name(grid, back)), before)
                if back is not None:
                    at[0] = back
                break

    for (layout, r, c, direction), to in sorted(grid.stated.items()):
        source = grid.settle((layout, r, c))
        if layout != start_layout or source not in grid.reach(at[0]):
            continue
        before = on(grid, at[0])
        keys = go(source) + [direction]
        if to == 'leave':
            add('stated moves', keys, '%s from %s: the highlight LEAVES the grid (say where it went)' % (direction.upper(), name(grid, source)), before)
            add('stated moves', [OPPOSITE[direction]], 'the highlight comes back onto %s' % name(grid, source), 'the highlight is off the grid, where the last step left it')
        elif to == 'stay':
            add('stated moves', keys, '%s from %s: nothing moves' % (direction.upper(), name(grid, source)), before)
        else:
            add('stated moves', keys, '%s from %s: the highlight lands on %s' % (direction.upper(), name(grid, source), name(grid, to)), before)
            at[0] = to

    letters = [s for s in keys_of(grid, start_layout) if len(grid.token[s]) == 1]
    if letters:
        before = on(grid, at[0])
        add('select', go(letters[0]) + ['ok'], 'OK on %s: that character appears in the search line and the highlight stays on it' % name(grid, letters[0]), before)
        typed = 1
        if grid.has(' '):
            space = [s for s in grid.where[' '] if s[0] == start_layout]
            if space:
                before = on(grid, at[0])
                add('select', go(space[0]) + ['ok'], 'OK on SPACE: a space is added to the line', before)
                typed += 1
        if len(letters) > 1:
            before = on(grid, at[0])
            add('select', go(letters[-1]) + ['ok'], 'OK on %s: the line now ends with that character' % name(grid, letters[-1]), before)
            typed += 1
        delete = [s for s in grid.where.get('DELETE', []) if s[0] == start_layout]
        if delete:
            before = on(grid, at[0])
            add('select', go(delete[0]) + ['ok'], 'OK on DELETE: the last character is removed, nothing else changes', before)
            typed -= 1
            if grid.delete_on_empty == 'nothing':
                add('select', ['ok'] * (typed + 1), 'OK on DELETE %d more times: the line empties, and the last press does nothing at all' % (typed + 1), on(grid, at[0]))
                typed = 0
        clear = [s for s in grid.where.get('CLEAR', []) if s[0] == start_layout]
        if clear:
            before = on(grid, at[0])
            add('select', go(clear[0]) + ['ok'], 'OK on CLEAR: the search line is empty', before)

    for key in keys_of(grid, start_layout):
        page = tv_grid.page_of(grid.token[key])
        if page is None or key not in grid.reach(at[0]):
            continue
        before = on(grid, at[0])
        keys = go(key) + ['ok']
        at[0] = grid.select(key)
        add('pages', keys, 'OK on %s: the grid shows the %s keys and the highlight is on %s' % (grid.token[key], page, name(grid, at[0])), before)
        rows(page, 'pages')
        back = min((s for s in grid.reach(at[0]) if s[0] == start_layout), key=lambda s: (grid.reach(at[0])[s][0], s), default=None)
        if back is not None:
            before = on(grid, at[0])
            add('pages', go(back), 'back to the %s keys: the highlight is on %s' % (start_layout, name(grid, back)), before)

    if grid.home is not None:
        far = max((s for s in grid.reach(at[0]) if s[0] == start_layout), key=lambda s: (grid.reach(grid.home[1]).get(s, (0,))[0], s))
        before = on(grid, at[0])
        keys = go(far) + list(grid.home[0])
        at[0] = grid.home[1]
        add('home', keys, 'from the far corner, the home keys end with the highlight on %s' % name(grid, grid.home[1]), before)

    add('reopen', [], 'leave the search screen and open it again with the remote: the line is empty and the highlight is on %s' % name(grid, grid.start),
        'the highlight is anywhere on the grid')
    return out


def show(step, total):
    print('STEP %d of %d  [%s]' % (step['n'], total, step['section']))
    print('  before: %s' % step['before'])
    print('  keys:   %s' % (' '.join(k.upper() for k in step['keys']) if step['keys'] else '(none: the person looks, or uses the remote)'))
    print('  expect: %s' % step['expect'])


def run(room, grid, sender, ask=input, begin=1, pause=1.0, sleep=time.sleep, log=None, sending=False):
    """Walk the checklist. Returns 0 when every step was as expected, 1 when it stopped."""
    todo = steps(grid)
    record = {'app': grid.app, 'room': room, 'sent': sending, 'began': datetime.datetime.now().isoformat(timespec='seconds'), 'steps': []}

    def save(status):
        record['ended'] = status
        if log is not None:
            Path(log).write_text(json.dumps(record, indent=1) + '\n', encoding='utf-8')
        return 0 if status == 'complete' else 1

    for step in todo[begin - 1:]:
        show(step, len(todo))
        answer = ask('  Enter = START, s = skip this step, q = stop > ').strip().lower()
        if answer == 'q':
            return save('stopped by the operator at step %d' % step['n'])
        if answer == 's':
            record['steps'].append({'n': step['n'], 'saw': 'skipped'})
            continue
        for index, key in enumerate(step['keys']):
            if index:
                sleep(pause)
            if sender(room, key) != 0:
                print('  STOPPED: %s was not confirmed sent. Nothing more is sent until the person at the TV says it is as expected.' % key.upper())
                record['steps'].append({'n': step['n'], 'keys': step['keys'][:index + 1], 'saw': 'key not confirmed'})
                return save('a key was not confirmed at step %d' % step['n'])
        saw = ask('  END. What did the person see? Enter = as expected, or write what happened > ').strip()
        record['steps'].append({'n': step['n'], 'keys': step['keys'], 'expect': step['expect'], 'saw': saw or 'as expected'})
        if saw:
            print('  STOPPED at step %d: the draft and the TV differ. Correct the draft, then resume with --from %d' % (step['n'], step['n']))
            print('  once the highlight is where that step starts.')
            return save('the TV differed from the draft at step %d' % step['n'])
    print('Every step was as the draft says. Next: the typing test, then review (GRID-MAPPING.md).')
    return save('complete')


def main(argv=None, ask=input, sender=None):
    ap = argparse.ArgumentParser(prog='tv-grid-session', description=__doc__.splitlines()[0])
    commands = ap.add_subparsers(dest='command', required=True)
    plan = commands.add_parser('plan', help='print the checklist for a draft map')
    plan.add_argument('draft')
    walk = commands.add_parser('run', help='walk the checklist with a person at the TV')
    walk.add_argument('room')
    walk.add_argument('draft')
    walk.add_argument('--send', action='store_true', help='really send the keys (default: name them only)')
    walk.add_argument('--from', dest='begin', type=int, default=1)
    walk.add_argument('--log')
    walk.add_argument('--fleet', help='fleet file for tv-grid-key')
    args = ap.parse_args(argv)
    try:
        grid = tv_grid.read_map(args.draft)
    except (tv_grid.GridError, OSError) as problem:
        print('tv-grid-session: %s' % problem, file=sys.stderr)
        return 2
    todo = steps(grid)
    if args.command == 'plan':
        print('%s, %s: %d steps, %d keys' % (grid.app, grid.status, len(todo), sum(len(s['keys']) for s in todo)))
        for step in todo:
            show(step, len(todo))
        return 0
    try:
        tv_grid_key.check_args(args.room, 'ok')
    except ValueError as error:
        ap.error(str(error))
    if not 1 <= args.begin <= len(todo):
        ap.error('--from: 1 to %d' % len(todo))
    if sender is None:
        if args.send:
            def sender(room, key):
                return tv_grid_key.send(room, key, args.fleet)
        else:
            def sender(room, key):
                print('    (dry run) %s' % key.upper())
                return 0
    if not args.send:
        print('DRY RUN: no key is sent. Add --send with a person at the TV.')
    log = args.log or str(Path(args.draft).with_suffix('.session.json'))
    return run(args.room, grid, sender, ask, args.begin, pause=1.0 if args.send else 0.0, log=log, sending=args.send)


if __name__ == '__main__':
    sys.exit(main())
