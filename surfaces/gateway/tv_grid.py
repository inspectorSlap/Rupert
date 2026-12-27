"""Grid typing: spelling a line into a TV app's own on-screen letter grid (tv-grid-v1).

Netflix, Hulu, HBO Max, Plex, YouTube and others draw their own letter grid for search and
ignore text typed into the TV (tv-text-v1). Grid typing moves the app's own cursor with the TV's
arrow keys and presses Select on each letter, as a person does with the remote. Contract:
protocol/tv-grid-v1.md.

Designed and built 2026-12-10, NOT WIRED: nothing in server.py, the capability registry or the
tablet uses this module yet (the steps are in protocol/tv-grid-v1.md). Standard library only,
plus the generated protocol validators.

The map: one reviewed JSON file per app under gateway/tv-grids/ (schema `tv_grid_map` in
protocol/schemas/tv-grid-v1.json) and the model of the grid it describes: its keys as laid out
on the screen, where the cursor starts, what each arrow does from each key, and what Select
does on a key. A map is made with a person watching the TV, one key at a time
(docs/tv-grid-mapping.md); nothing here is guessed from an app's looks.

The model is deliberately cautious: where the layout alone does not say where an arrow lands (a
hole in the grid, a shorter row, an edge that leaves the grid for the results), the move is
"not known" and is never used. A map states such a move in `moves` once it has been watched.

Typing a line (the second half of this file): normalise() turns the line into what the grid can
type and names every character it cannot, before anything is sent; plan() finds the fewest keys;
Runner hands them to the TV's existing key lane (tv.Tv, through TvLane) one at a time, paced by
the map, cancellable, never retried and never replayed, and refuses the whole run when the lane
is busy, the TV is not on or the app is not the one on the screen.
"""
import argparse, asyncio, collections, heapq, json, sys, unicodedata
from pathlib import Path
import protocol_validators as pv

C = pv.CONSTANTS
ARROWS = ('up', 'down', 'left', 'right')
SELECT = 'ok'
STEP = {'up': (-1, 0), 'down': (1, 0), 'left': (0, -1), 'right': (0, 1)}
# What a cell of a layout may be: one character (Select types it), one of these words, a page
# switch "PAGE:<layout>", or null (no key there: the cursor cannot be on it).
#   SPACE   types a space            DELETE  removes the last character
#   CLEAR   empties the line         SEARCH  runs the search (pressed only when the map says `finish`)
#   OTHER   a key the engine never selects (a microphone, "hide keyboard"); the cursor may cross it
WORDS = ('SPACE', 'DELETE', 'CLEAR', 'SEARCH', 'OTHER')
STATUSES = ('draft', 'reviewed', 'synthetic')
MAPS = Path(__file__).resolve().parent / 'tv-grids'


class GridError(ValueError):
    """A grid map this gateway does not take. The message names cells and keys, never a text."""


def page_of(token):
    return token[5:] if isinstance(token, str) and token.startswith('PAGE:') else None


class Grid:
    """One app's letter grid, from its map. A cursor position is (layout, row, column)."""

    def __init__(self, data):
        try:
            pv.check('tv-grid-v1', 'tv_grid_map', data)
        except pv.Invalid as problem:
            raise GridError('not a grid map: %s' % problem) from None
        self.app, self.status = data['app'], data['status']
        self.fold = data['fold_case']
        self.key_ms = data['key_ms']
        self.select_ms = data.get('select_ms', self.key_ms)
        self.edges = dict(data['edges'])
        # A key several cells wide (a space bar): moving up or down off it lands under the cell
        # the cursor came in by ("remember"), or always under its first cell ("first").
        self.remember = data.get('wide', 'remember') == 'remember'
        self.layouts = {name: [list(row) for row in rows] for name, rows in data['layouts'].items()}
        self.delete_on_empty = data.get('delete_on_empty', 'unknown')
        self.finish = data.get('finish')
        self.reviewed = data.get('reviewed')
        self.token, self.span, self.where = {}, {}, {}
        self._index()
        self.lands = {name: tuple(cell) for name, cell in data.get('switch_lands', {}).items()}
        self.stated = {}
        for move in data.get('moves', ()):
            self._state(move)
        start = data['start']
        self.start = self._cell(start['layout'], start['at'], 'start')
        self.start_keys = tuple(start['keys'])
        self.home = None
        if 'home' in data:
            self.home = (tuple(data['home']['keys']), self._cell(start['layout'], data['home']['at'], 'home'))
        self._reached = {}
        self._check()

    # ---- the layout ------------------------------------------------------------------------------
    def _index(self):
        for name, rows in self.layouts.items():
            for r, row in enumerate(rows):
                c = 0
                while c < len(row):
                    token = row[c]
                    end = c
                    if token is not None and len(token) > 1:          # a word may be several cells wide
                        while end + 1 < len(row) and row[end + 1] == token:
                            end += 1
                    for i in range(c, end + 1):
                        if token is not None:
                            self.token[(name, r, i)] = token
                            self.span[(name, r, i)] = (c, end)
                    if token is not None:
                        symbol = ' ' if token == 'SPACE' else token
                        if token != 'OTHER' and page_of(token) is None:
                            cells = range(c, end + 1) if self.remember else (c,)
                            self.where.setdefault(symbol, []).extend((name, r, i) for i in cells)
                    c = end + 1

    def _cell(self, layout, at, what):
        state = (layout, at[0], at[1])
        if state not in self.token:
            raise GridError('%s: no key at %s [%d, %d]' % (what, layout, at[0], at[1]))
        return self.settle(state)

    def _state(self, move):
        """A move that was watched on the TV and written in the map: it replaces the layout's own
        answer for that key and arrow. `to` is a cell, "stay" or "leave"."""
        source = self._cell(move['layout'], move['from'], 'moves')
        key = (source[0], source[1], self.span[source][0], move['key'])
        if key in self.stated:
            raise GridError('moves: %s [%d, %d] %s is stated twice' % (source[0], move['from'][0], move['from'][1], move['key']))
        to = move['to']
        self.stated[key] = to if isinstance(to, str) else self._cell(move['layout'], to, 'moves')

    def settle(self, state):
        """Where the cursor is once it is on this cell's key."""
        return state if self.remember else (state[0], state[1], self.span[state][0])

    def same_key(self, a, b):
        return a[:2] == b[:2] and self.span[a] == self.span[b]

    # ---- what a key does ---------------------------------------------------------------------------
    def move(self, state, key):
        """Where an arrow takes the cursor: a position, the same position (the key does nothing
        there), or None when the map does not say (never pressed there)."""
        layout, r, c = state
        stated = self.stated.get((layout, r, self.span[state][0], key))
        if stated is not None:
            return state if stated == 'stay' else None if stated == 'leave' else stated
        rows = self.layouts[layout]
        dr, dc = STEP[key]
        if dc:
            first, last = self.span[state]
            n = last + 1 if dc > 0 else first - 1
            if not 0 <= n < len(rows[r]):
                rule = self.edges[key]
                if rule != 'wrap':
                    return state if rule == 'stop' else None
                n = 0 if dc > 0 else len(rows[r]) - 1
            target = (layout, r, n)
        else:
            n = r + dr
            if not 0 <= n < len(rows):
                rule = self.edges[key]
                if rule != 'wrap':
                    return state if rule == 'stop' else None
                n = 0 if dr > 0 else len(rows) - 1
            target = (layout, n, c)
        if target not in self.token:
            return None                     # a hole, or a shorter row: where it lands was not watched
        if self.same_key(target, state):
            return state
        return self.settle(target)

    def select(self, state):
        """Where Select on a page switch puts the cursor (another layout); None on any other key."""
        page = page_of(self.token[state])
        if page is None:
            return None
        cell = self.lands.get(page, state[1:])
        target = (page, cell[0], cell[1])
        return self.settle(target) if target in self.token else None

    def neighbours(self, state):
        """(key, position after it) for every key press that moves the cursor from here."""
        out = []
        for key in ARROWS:
            target = self.move(state, key)
            if target is not None and target != state:
                out.append((key, target))
        target = self.select(state)
        if target is not None:
            out.append((SELECT, target))
        return out

    def reach(self, source):
        """Every position reachable from `source`: {position: (keys needed, previous position, key)}.
        The fewest keys; among equally short ways, the one that crosses the fewest wide keys
        (where a real grid is likeliest to differ from its map), then the first in key order."""
        found = self._reached.get(source)
        if found is None:
            found, cost = {source: (0, None, None)}, {source: (0, 0)}
            heap = [((0, 0), source)]
            while heap:
                spent, state = heapq.heappop(heap)
                if spent != cost[state]:
                    continue
                for key, target in self.neighbours(state):
                    wide = self.span[target][0] != self.span[target][1]
                    new = (spent[0] + 1, spent[1] + wide)
                    if target not in cost or new < cost[target]:
                        cost[target] = new
                        found[target] = (new[0], state, key)
                        heapq.heappush(heap, (new, target))
            self._reached[source] = found
        return found

    def path(self, source, target):
        """The fewest key presses from one position to another: [(key, position after it)]."""
        found = self.reach(source)
        out = []
        while target != source:
            _, before, key = found[target]
            out.append((key, target))
            target = before
        return out[::-1]

    # ---- what the map must hold together -------------------------------------------------------------
    def _check(self):
        for name, rows in self.layouts.items():
            seen = {}
            for (layout, r, c), token in self.token.items():
                if layout != name or token == 'OTHER' or self.span[(layout, r, c)][0] != c:
                    continue
                if token in seen:
                    raise GridError('%s: %s is on two keys, [%d, %d] and [%d, %d]' % ((name, token) + seen[token] + (r, c)))
                seen[token] = (r, c)
            for page in filter(None, (page_of(t) for t in seen)):
                if page not in self.layouts or page == name:
                    raise GridError('%s: PAGE:%s is not another layout of this map' % (name, page))
        for page, cell in self.lands.items():
            if page not in self.layouts or (page,) + cell not in self.token:
                raise GridError('switch_lands: no key at %s [%d, %d]' % ((page,) + cell))
        if self.finish and self.finish not in self.where:
            raise GridError('finish: the grid has no %s key' % self.finish)
        if self.delete_on_empty == 'nothing' and 'DELETE' not in self.where:
            raise GridError('delete_on_empty: the grid has no DELETE key')
        reached = self.reach(self.start)
        for state, token in self.token.items():
            if not any(other in reached for other in self.token if self.same_key(other, state)):
                raise GridError('%s [%d, %d] (%s): no way to this key from the start' % (state + (token,)))
        for state in reached:
            if state[0] != self.start[0] and not any(t[0] == self.start[0] for t in self.reach(state)):
                raise GridError('%s: no way back to %s from [%d, %d]' % (state[0], self.start[0], state[1], state[2]))
        if self.home is not None:
            keys, at = self.home
            if self.remember and self.span[at][0] != self.span[at][1]:
                # Which cell of a wide key the cursor came in by depends on where it started.
                raise GridError('home: ends on a wide key; end it on a one-cell key (or the map says wide: first)')
            for state in sorted(reached):
                if state[0] != self.start[0]:
                    continue
                end = state
                for key in keys:
                    end = self.move(end, key)
                    if end is None:
                        raise GridError('home: %s from [%d, %d] crosses a move the map does not state' % (key, state[1], state[2]))
                if not self.same_key(end, at):
                    raise GridError('home: from [%d, %d] the keys end at [%d, %d], not [%d, %d]' % (state[1:] + end[1:] + at[1:]))

    # ---- what the grid can type ------------------------------------------------------------------------
    def has(self, symbol):
        return symbol in self.where

    def chars(self):
        """The characters this grid types, in the order of its layouts (the start layout first)."""
        out = []
        for name in [self.start[0]] + [n for n in self.layouts if n != self.start[0]]:
            for row in self.layouts[name]:
                for token in row:
                    ch = ' ' if token == 'SPACE' else token
                    if ch is not None and len(ch) == 1 and ch not in out:
                        out.append(ch)
        return ''.join(out)


def parse_map(data):
    """A Grid from a map's JSON value; GridError says what is wrong."""
    return Grid(data)


def read_map(path):
    path = Path(path)
    if path.stat().st_size > C['tv_grid_map_bytes_most']:
        raise GridError('%s: a grid map is at most %d bytes' % (path.name, C['tv_grid_map_bytes_most']))
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except ValueError:
        raise GridError('%s: not JSON' % path.name) from None
    try:
        return Grid(data)
    except GridError as problem:
        raise GridError('%s: %s' % (path.name, problem)) from None


def load_maps(apps, directory=MAPS):
    """{app key: Grid} for the reviewed maps of these apps. A map is used only when its status is
    "reviewed" and its file is named for its app (app_netflix.json); a draft or the synthetic
    example is never loaded here. Every file in the directory must still be a valid map: a broken
    one stops the gateway at start, as any other file it reads does."""
    grids = {}
    for path in sorted(Path(directory).glob('*.json')):
        grid = read_map(path)
        if grid.status != 'reviewed':
            continue
        if path.name != grid.app + '.json':
            raise GridError('%s: a reviewed map is named for its app (%s.json)' % (path.name, grid.app))
        if grid.app in apps:
            grids[grid.app] = grid
    return grids


# ==== typing a line ==================================================================================
#
# From a map and a line: the line as the grid can type it (normalise), the fewest keys that type
# it (plan), and the run that hands those keys to the TV's key lane one at a time (Runner).

ORIGINS = tuple(C['tv_grid_origins'])
OUTCOMES = tuple(C['tv_grid_outcomes'])
REFUSALS = tuple(C['tv_grid_refusals'])
TEXT_MOST = C['tv_grid_text_units_most']
KEYS_MOST = C['tv_grid_keys_most']
WINDOW = C['tv_grid_window']
ANSWER_SECONDS = float(C['tv_grid_answer_seconds'])
RUN_SECONDS = float(C['tv_grid_run_seconds_most'])
PLACE_SECONDS = float(C['tv_grid_place_seconds'])
# Home Assistant answers a key about this long after the TV already has it (tv.py, measured).
HA_ANSWER_SECONDS = 1.02
# Keys from a remote that cannot move the grid's cursor or change its line.
NEUTRAL_KEYS = ('volume_up', 'volume_down', 'mute_on', 'mute_off', 'mute_toggle')

# One key of a plan. pause: seconds before the next key may be handed over. at: the cursor once
# the TV has acted on it (None: not on a known key yet). line: the app's search line then (None:
# not known). symbol: what a Select types or does (a character, DELETE, CLEAR, SEARCH), else None.
Press = collections.namedtuple('Press', 'key pause at line symbol')
Place = collections.namedtuple('Place', 'owner app at line until')


class Refusal(Exception):
    """A run that cannot be planned from where it is asked to start."""
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def trace(stage, **fields):
    """Content-free diagnostics: never the line, a character or a count of what was typed."""
    record = {'event': 'tv_grid_trace', 'stage': stage}
    allowed = {'app', 'origin', 'outcome', 'reason', 'keys', 'of', 'elapsed_ms'}
    record.update({k: v for k, v in fields.items() if k in allowed and (v is None or type(v) in (bool, int, str))})
    try:
        print(json.dumps(record, separators=(',', ':')), flush=True)
    except OSError:
        pass


def common(a, b):
    """How many characters two lines share from their start."""
    n = 0
    while n < len(a) and n < len(b) and a[n] == b[n]:
        n += 1
    return n


def valid_text(text):
    """The bounds of tv_grid's `text`: 1 to 40 UTF-16 units, no control character."""
    if not isinstance(text, str) or not text or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        return False
    try:
        return len(text.encode('utf-16-le')) // 2 <= TEXT_MOST
    except UnicodeEncodeError:
        return False


def normalise(grid, text):
    """(line, unsupported). The line as this grid can type it: each character as it is if the
    grid has it; else its lower-case key on a grid with one case; else its letter without the
    accent (é types e). Any kind of space is a space, runs of spaces are one, and spaces at the
    ends go. `unsupported` is every character the grid has no key for, each once, in the order
    met: when it is not empty nothing may be sent."""
    out, missing = [], []
    for ch in unicodedata.normalize('NFC', text):
        if ch.isspace():
            ch = ' '
        bare = ''.join(c for c in unicodedata.normalize('NFKD', ch) if not unicodedata.combining(c))
        for form in (ch, ch.lower() if grid.fold else ch, bare, bare.lower() if grid.fold else bare):
            if form and all(grid.has(c) for c in form):
                out.extend(form)
                break
        else:
            if ch not in missing:
                missing.append(ch)
    return ' '.join(''.join(out).split()), ''.join(missing)


def route(grid, at, symbols):
    """The fewest keys that select each of `symbols` in turn, starting with the cursor at `at`,
    and leave the grid on its start layout: [(key, cursor after it, symbol selected or None)].
    Exact, not greedy: where a symbol has several cells (a wide key) or sits on several layouts,
    every choice is carried to the end and the shortest whole sequence wins."""
    rest = sorted(s for s in grid.reach(grid.start) if s[0] == grid.start[0])
    stages = [(grid.where[symbol], symbol) for symbol in symbols] + [(rest, None)]
    front, trail = {at: 0}, []
    for targets, symbol in stages:
        reached = {}
        for source in sorted(front):
            found = grid.reach(source)
            for target in targets:
                if target in found:
                    total = front[source] + found[target][0] + (symbol is not None)
                    if target not in reached or total < reached[target][0]:
                        reached[target] = (total, source)
        if not reached:
            raise GridError('no way to %s from the cursor' % ('the start layout' if symbol is None else 'a key the line needs'))
        trail.append(reached)
        front = {state: total for state, (total, _) in reached.items()}
    end = min(front, key=lambda state: (front[state], state))
    legs = []
    for (_, symbol), reached in zip(reversed(stages), reversed(trail)):
        source = reached[end][1]
        legs.append((source, end, symbol))
        end = source
    out = []
    for source, target, symbol in reversed(legs):
        out.extend((key, state, None) for key, state in grid.path(source, target))
        if symbol is not None:
            out.append((SELECT, target, symbol))
    return out


class Plan:
    """The keys of one run. at and line: the cursor and the app's line before the first key
    (None where not known); target: the line the run is to leave."""
    def __init__(self, presses, at, line, target):
        self.presses, self.at, self.line, self.target = tuple(presses), at, line, target

    def __len__(self):
        return len(self.presses)

    def keys(self):
        return [press.key for press in self.presses]

    def seconds(self, answer=HA_ANSWER_SECONDS, window=WINDOW):
        """About how long the run takes: each key after the one before it by that key's pause,
        and never more than `window` keys awaiting Home Assistant's answer."""
        begun = []
        for index in range(len(self.presses)):
            when = begun[-1] + self.presses[index - 1].pause if begun else 0.0
            if index >= window:
                when = max(when, begun[index - window] + answer)
            begun.append(when)
        return begun[-1] + answer if begun else 0.0


def plan(grid, line, origin='start', at=None, held=None, most=None):
    """The fewest keys that leave `line` in the app's search line.

    origin 'start': the app's search screen was just opened: the line is empty and, after the
        map's start keys, the cursor is on the map's start key.
    origin 'place': the cursor is at `at` and the line holds `held` (what the last run left):
        the grid's DELETE takes off what differs at the end, then the rest is typed; or CLEAR
        and the whole line, when that is fewer keys.
    origin 'home': the focus is somewhere on the grid's start layout and the line holds at most
        `most` characters (None: not known): the map's home keys, then the line is emptied (CLEAR,
        or DELETE `most` times on a grid where DELETE on an empty line does nothing), then typed.
    Raises Refusal('no-home') or Refusal('no-delete') where the map has no such way."""
    lead, blind = (), 0
    if origin == 'start':
        lead, at, known = grid.start_keys, grid.start, ''
        choices = [list(line)]
    elif origin == 'home':
        if grid.home is None:
            raise Refusal('no-home')
        lead, at, known = grid.home[0], grid.home[1], None
        if grid.has('CLEAR'):
            choices = [['CLEAR'] + list(line)]
        elif grid.has('DELETE') and grid.delete_on_empty == 'nothing' and most is not None:
            blind, choices = most, [['DELETE'] * most + list(line)]
            known = None if most else ''
        else:
            raise Refusal('no-home')
    elif origin == 'place':
        known = held
        keep = common(held, line)
        choices = []
        if keep == len(held) or grid.has('DELETE'):
            choices.append(['DELETE'] * (len(held) - keep) + list(line[keep:]))
        if grid.has('CLEAR'):
            choices.append(['CLEAR'] + list(line))
        if not choices:
            raise Refusal('no-delete')
    else:
        raise ValueError('origin')
    routes = []
    for symbols in choices:
        if symbols and grid.finish:
            symbols = symbols + [grid.finish]
        routes.append(route(grid, at, symbols) if symbols else [])
    steps = min(routes, key=len)
    before, first_line = (at if not lead else None), known
    presses = []
    for index, key in enumerate(lead):
        presses.append(Press(key, (grid.select_ms if key == SELECT else grid.key_ms) / 1000, at if index == len(lead) - 1 else None, known, None))
    for key, state, symbol in steps:
        if symbol == 'CLEAR':
            known = ''
        elif symbol == 'DELETE':
            if known is None:
                blind -= 1
                known = '' if blind == 0 else None
            else:
                known = known[:-1]
        elif symbol is not None and len(symbol) == 1 and known is not None:
            known += symbol
        presses.append(Press(key, (grid.select_ms if key == SELECT else grid.key_ms) / 1000, state, known, symbol))
    return Plan(presses, before, first_line, line)


def refused(reason, **more):
    return dict({'outcome': 'refused', 'typed': 0, 'reason': reason}, **more)


class Run:
    def __init__(self, owner, app):
        self.owner, self.app, self.stop = owner, app, None


class Runner:
    """Grid typing for one TV: one run at a time, through that TV's key lane.

    `lane` is the TV's key lane as this module needs it (TvLane below, over tv.Tv):
        keys()            the keys the TV offers now (none while it is not available)
        busy()            a key is waiting or awaiting its answer
        await ready()     one fresh Home Assistant read: the TV reports on
        await in_front(a) ONE read of the TV's own per-app status: True, False, or None (no answer)
        press(device, k)  hand one key to the lane: a handle with `done` (a future: the lane's
                          first outcome for it) and begun() (it has left the lane's queue)

    A run is refused, with nothing sent, unless every check passes; the read of the TV comes
    last, just before the first key. Keys are then handed to the lane one at a time: the next
    one only after the map's pause since the one before, only once the one before has left the
    lane's queue, and never with more than `window` of the run's keys awaiting their answers.
    A key the lane did not send, an uncertain answer, a cancel or the time limit stops the run:
    nothing more is handed over, keys already with the lane are waited for, and nothing is ever
    sent again. The gateway keeps the session's place (cursor and line) only after a run that
    ended cleanly, for PLACE_SECONDS, and drops it when any other key goes through the lane."""

    def __init__(self, lane, grids, notify=None, window=WINDOW, tick=0.02, answer_seconds=ANSWER_SECONDS,
                 run_seconds=RUN_SECONDS, place_seconds=PLACE_SECONDS, keys_most=KEYS_MOST):
        if type(window) is not int or not 1 <= window <= WINDOW:
            raise ValueError('window')
        self.lane, self.grids = lane, dict(grids)
        self.notify = notify                # (): what state() says may have changed
        self.window, self.tick = window, tick
        self.answer_seconds, self.run_seconds, self.place_seconds, self.keys_most = answer_seconds, run_seconds, place_seconds, keys_most
        self.current = None                 # the Run in progress
        self.place = None                   # Place: where the last clean run left the cursor and the line
        self.bound = None                   # (app, n): the app's line holds at most n characters; None: not known

    # ---- what a tablet is told ---------------------------------------------------------------------
    def held(self, owner, app=None):
        """This session's place, while it lasts."""
        place = self.place
        if place is not None and asyncio.get_running_loop().time() >= place.until:
            self.place = place = None
        if place is None or place.owner != owner or (app is not None and place.app != app):
            return None
        return place

    def can_home(self, app):
        grid = self.grids[app]
        if grid.home is None:
            return False
        if grid.has('CLEAR'):
            return True
        return grid.has('DELETE') and grid.delete_on_empty == 'nothing' and self.bound is not None and self.bound[0] == app

    def state(self, owner):
        """What tv_grid_state carries for this session (without v, type and tv)."""
        place = self.held(owner)
        return {'apps': [{'app': app, 'chars': grid.chars(), 'home': self.can_home(app)} for app, grid in self.grids.items()],
                'place': None if place is None else {'app': place.app, 'typed': len(place.line)}}

    def changed(self):
        if self.notify is not None:
            self.notify()

    # ---- what else happens to the TV ---------------------------------------------------------------
    def cancel(self, owner=None, reason='tablet'):
        """Stop the run in progress (this session's, or any): no further key is handed over."""
        run = self.current
        if run is None or run.stop is not None or (owner is not None and run.owner != owner):
            return False
        run.stop = reason
        return True

    def noticed(self, key):
        """Another key went to this TV through the lane (a remote, any tablet). An arrow, Select
        or anything that may leave the search screen ends the run and the place; volume and mute
        change nothing."""
        if key in NEUTRAL_KEYS:
            return
        self.cancel(reason='key')
        self.place = None
        if key == SELECT and self.bound is not None:
            self.bound = (self.bound[0], self.bound[1] + 1)     # it may have typed one more character
        elif key not in ARROWS and key != SELECT:
            self.bound = None                                    # the search screen may be gone
        self.changed()

    def tv_off(self):
        """The TV stopped reporting on: nothing is known about any grid."""
        self.cancel(reason='key')
        self.place = self.bound = None
        self.changed()

    def session_ended(self, owner):
        self.cancel(owner, 'session')
        if self.place is not None and self.place.owner == owner:
            self.place = None

    # ---- one run -------------------------------------------------------------------------------------
    async def run(self, owner, app, text, origin, report=None):
        """One tv_grid request, start to finish: its one result, {'outcome', 'typed'} with
        'reason' (and 'unsupported') where the contract has them. `owner` is (device, session);
        `report` is an async (keys, of, typed) for the progress frames."""
        if origin not in ORIGINS or not valid_text(text):
            raise ValueError('grid request')
        if self.current is not None:
            return refused('busy')
        grid = self.grids.get(app)
        if grid is None:
            return refused('no-map')
        line, missing = normalise(grid, text)
        if missing:
            return refused('unsupported', unsupported=missing)
        if not line:
            return refused('empty')
        place = self.held(owner, app)
        try:
            if origin == 'place':
                if place is None:
                    return refused('no-place')
                todo = plan(grid, line, 'place', at=place.at, held=place.line)
            elif origin == 'home':
                todo = plan(grid, line, 'home', most=self.bound[1] if self.bound is not None and self.bound[0] == app else None)
            else:
                todo = plan(grid, line, 'start')
        except Refusal as refusal:
            return refused(refusal.reason)
        if len(todo) > self.keys_most:
            return refused('too-long')
        if not len(todo):                           # only from a place: the line is already there
            self.place = place._replace(until=asyncio.get_running_loop().time() + self.place_seconds)
            return {'outcome': 'sent', 'typed': len(line)}
        self.current = run = Run(owner, app)
        began = asyncio.get_running_loop().time()
        try:
            if self.lane.busy():
                return refused('busy')
            if not await self.lane.ready():
                return refused('tv-off')
            if not set(todo.keys()) <= set(self.lane.keys()):
                return refused('keys')
            # The one read of the TV: is this app the one on the screen? Once, for this app
            # only, after every other refusal and just before the first key. Never repeated.
            front = await self.lane.in_front(app)
            if front is not True:
                return refused('no-answer' if front is None else 'not-in-front')
            if self.lane.busy():
                return refused('busy')              # a remote key arrived while the TV was asked
            if run.stop is not None:
                return {'outcome': 'cancelled', 'typed': 0, 'reason': run.stop}
            if origin == 'start':
                self.bound = (app, 0)
            elif origin == 'place':
                self.bound = (app, len(place.line))
            elif self.bound is not None and self.bound[0] != app:
                self.bound = None
            self.place = None                       # while keys are going, no place is held
            self.changed()
            trace('begun', app=app, origin=origin, of=len(todo))
            accepted, at, held, fault, late = await self._walk(run, todo, report)
            typed = common(held or '', line)
            if fault == 'unknown':
                result = {'outcome': 'unknown', 'typed': typed}
            elif fault is not None:
                result = {'outcome': 'not-sent', 'typed': typed, 'reason': 'lane' if fault == 'refused' else fault}
            elif late:
                result = {'outcome': 'not-sent', 'typed': typed, 'reason': 'time'}
            elif accepted < len(todo):
                result = {'outcome': 'cancelled', 'typed': typed, 'reason': run.stop}
            else:
                result = {'outcome': 'sent', 'typed': typed}
            if fault is None and at is not None and held is not None and (result['outcome'] == 'sent' or run.stop == 'tablet'):
                # Every key handed over was accepted: the cursor and the line are where the map says.
                self.place = Place(owner, app, at, held, asyncio.get_running_loop().time() + self.place_seconds)
                self.bound = (app, len(held))
            trace('ended', app=app, origin=origin, outcome=result['outcome'], reason=result.get('reason'), keys=accepted, of=len(todo),
                  elapsed_ms=round((asyncio.get_running_loop().time() - began) * 1000))
            return result
        finally:
            self.current = None
            self.changed()

    async def _walk(self, run, todo, report):
        """Hand the plan's keys to the lane. Returns (keys accepted, cursor, line, fault, late):
        the cursor and line after the accepted keys, the first outcome that was not `sent`
        (None: every key handed over was accepted) and whether the time limit stopped it."""
        loop = asyncio.get_running_loop()
        began = due = loop.time()
        waiting = collections.deque(todo.presses)
        out = collections.deque()               # (press, handle, when handed over), oldest first
        at, held, accepted, fault, late = todo.at, todo.line, 0, None, False
        device = run.owner[0]

        async def tell():
            if report is not None:
                await report(accepted, len(todo), common(held or '', todo.target))

        await tell()
        while True:
            # Answers, in the order the keys were handed over: the model moves only along keys
            # that were accepted with every key before them.
            while out and fault is None and out[0][1].done.done():
                press, handle, _ = out.popleft()
                if handle.done.result() == 'sent':
                    accepted, at, held = accepted + 1, press.at, press.line
                    if press.key == SELECT:
                        await tell()
                else:
                    fault = handle.done.result()
            if fault is not None or run.stop is not None or (not waiting and not out):
                break
            now = loop.time()
            if now - began > self.run_seconds:
                late = True
                break
            if out and now - out[0][2] > self.answer_seconds:
                fault = 'unknown'                   # the lane never answered: not known, never resent
                out.popleft()
                break
            if waiting and now >= due and len(out) < self.window and (not out or out[-1][1].begun()):
                press = waiting.popleft()
                if press.symbol is not None and len(press.symbol) == 1 and self.bound is not None:
                    self.bound = (self.bound[0], self.bound[1] + 1)
                out.append((press, self.lane.press(device, press.key), now))
                due = now + press.pause
                continue
            await asyncio.sleep(min(self.tick, due - now) if waiting and due > now else self.tick)
        # Nothing more is handed over. Keys already with the lane cannot be recalled: wait for them.
        while out:
            press, handle, when = out.popleft()
            try:
                outcome = await asyncio.wait_for(asyncio.shield(handle.done), max(0.0, when + self.answer_seconds - loop.time()))
            except asyncio.TimeoutError:
                outcome = 'unknown'
            if fault is None and outcome == 'sent':
                accepted, at, held = accepted + 1, press.at, press.line
            elif fault is None:
                fault = outcome
        return accepted, at, held, fault, late


# ==== the TV's key lane ================================================================================

class LanePress:
    """One key of a run in tv.Tv's lane. It stands where a tablet's connection stands in the
    lane's queue, so the lane's outcome for the key comes here and is never written to a tablet."""
    def __init__(self, tv):
        self.tv = tv
        self.done = asyncio.get_running_loop().create_future()

    def begun(self):
        return self.done.done() or not any(item.writer is self for item in self.tv.queue)


class TvLane:
    """tv.Tv as Runner's lane. Every key of a run goes through Tv.submit like a tablet's: the
    same allowlist, the same order, the same interval, the same one request per key, never sent
    twice. attach() puts deliver() in front of the TV's own result callback."""
    def __init__(self, tv):
        self.tv = tv
        self.forward = None
        self.count = 0

    def attach(self):
        self.forward, self.tv.deliver = self.tv.deliver, self.deliver

    def detach(self):
        self.tv.deliver = self.forward

    async def deliver(self, device, writer, action, outcome):
        if isinstance(writer, LanePress):
            if not writer.done.done():
                writer.done.set_result(outcome)
            return
        if self.forward is not None:
            await self.forward(device, writer, action, outcome)

    def keys(self):
        return self.tv.row()['keys']

    def busy(self):
        return bool(self.tv.queue or self.tv.flights)

    async def ready(self):
        if await self.tv.refresh():
            await self.tv.announce()
        return self.tv.state['available'] and self.tv.state['power'] is True

    async def in_front(self, app):
        """One GET of the TV's own status for this one app (`visible`). None: no answer."""
        from tv import APPS, failure, trace as tv_trace
        local = getattr(self.tv.adapter, 'local', None)
        if local is None or app not in APPS:
            return None
        try:
            status = await asyncio.get_running_loop().run_in_executor(self.tv.reads, local.status, APPS[app][1])
        except Exception as exc:
            tv_trace('front_error', **failure(exc))
            return None
        return False if status is None else status[1]

    def press(self, device, key):
        handle = LanePress(self.tv)
        self.count += 1
        if not self.tv.submit(device, handle, 'grid-%d' % self.count, key):
            handle.done.set_result('refused')
        return handle


# ==== the tool ===========================================================================================

def type_on_tv(grid, config_path, text, origin, make_tv=None):
    """Type one line on a room's TV with the engine itself, outside the gateway: for the last
    test of a mapping session, with a person at the TV. It builds the same lane the gateway runs
    (tv.Tv, from the room's private file) for this one run. Prints the result, never the line."""
    import tv
    from capabilities import private_json
    config = private_json(config_path)
    extra = [key for key in config['tv']['keys'] if key in tv.EXTRA_KEYS]
    room_tv = (make_tv or tv.Tv)(config, extra=extra)

    async def go():
        lane = TvLane(room_tv)
        lane.attach()
        await room_tv.refresh()
        running = asyncio.ensure_future(room_tv.run())
        try:
            return await Runner(lane, {grid.app: grid}).run((sorted(room_tv.devices)[0], 'mapping'), grid.app, text, origin)
        finally:
            running.cancel()
            await asyncio.gather(running, *list(room_tv.flights), return_exceptions=True)
    try:
        result = asyncio.run(go())
    finally:
        room_tv.close()
    print('result: %s' % json.dumps(result, ensure_ascii=True))
    return 0 if result['outcome'] == 'sent' else 1


def main(argv=None, make_tv=None):
    """Check grid maps, show the keys that type a line, or (type --send) type it on a room's TV."""
    parser = argparse.ArgumentParser(prog='tv_grid.py', description=main.__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    check = commands.add_parser('check', help='read grid maps and say what each holds')
    check.add_argument('files', nargs='*', help='map files (default: every map in gateway/tv-grids)')
    show = commands.add_parser('plan', help='the keys that type a line on one map; contacts nothing')
    typer = commands.add_parser('type', help='type a line on a room TV with the engine (a mapping session\'s typing test); a dry run unless --send')
    for command in (show, typer):
        command.add_argument('file')
        command.add_argument('text')
        command.add_argument('--from', dest='origin', choices=('start', 'home'), default='start')
    typer.add_argument('--tv-config', required=True, help='the room\'s private tv.json (owner-only), on the gateway host')
    typer.add_argument('--send', action='store_true', help='really send the keys')
    args = parser.parse_args(argv)
    try:
        if args.command == 'check':
            for path in args.files or sorted(str(p) for p in MAPS.glob('*.json')):
                grid = read_map(path)
                keys = len({(s[0], s[1], grid.span[s][0]) for s in grid.token})
                print('%s: %s, %s, %d keys on %d layout%s, types "%s"%s' % (
                    Path(path).name, grid.app, grid.status, keys, len(grid.layouts), '' if len(grid.layouts) == 1 else 's',
                    grid.chars(), '' if grid.home else ', no home keys'))
            return 0
        grid = read_map(args.file)
        if not valid_text(args.text):
            print('tv_grid: a line is 1 to %d characters, with no control character' % TEXT_MOST, file=sys.stderr)
            return 2
        line, missing = normalise(grid, args.text)
        if missing:
            print('not on this grid: %s' % ' '.join(repr(ch) for ch in missing))
            return 1
        todo = plan(grid, line, args.origin)
        print('line: "%s"' % line)
        print('%d keys, about %.0f s: %s' % (len(todo), todo.seconds(), ' '.join(todo.keys())))
        if args.command == 'plan':
            return 0
        if not args.send:
            print('DRY RUN: nothing contacted. With --send, on the gateway host and with a person at the TV: one Home Assistant read,')
            print('one read of the TV (is %s in front?), then these keys through the TV lane, once each.' % grid.app)
            return 0
        return type_on_tv(grid, args.tv_config, args.text, args.origin, make_tv)
    except (GridError, Refusal, OSError, ValueError) as problem:
        print('tv_grid: %s' % (problem if isinstance(problem, (GridError, OSError)) else 'cannot do that from there (%s)' % problem), file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
