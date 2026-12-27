"""The reviewed launch table: the only forms a helper on a TV may be asked to launch.

gateway/tv-titles/launch-table.json has one row per form that was proven on a TV with a person
watching (docs/tv-titles-proven.md): the service, the Tizen app the helper
launches, the operation, the data items with a slot for the title's id, the pattern that id must
fit, whether the app is stopped first and how, what the TV does next, the record of the attended
test, and the TV families the row is switched on for. The gateway (gateway/tv_titles.py) and the
helper (tv/helper/main.js, which carries the same rows) build a launch from a row and an id and
from nothing else: a tablet, a catalogue or a forged job cannot name an app id, an operation or
a string.

An id the app does not have, and a guessed form, each left the bedroom TV needing a power
restart on 2026-12-10. So: an id is used only when it fits its row's pattern entirely AND is
made only of the characters in SAFE (nothing that could end a JSON string or begin another
slot), and a row is used for a TV only when it is enabled for that TV's family.

Standard library and the generated validators only. Nothing here talks to a TV.
"""
import hashlib, json, re
from pathlib import Path
import protocol_validators as pv

TABLE = Path(__file__).resolve().parent / 'tv-titles' / 'launch-table.json'
# The characters any id may be made of, whatever its row's pattern allows: no quote, backslash,
# percent sign, space or control character, so an id can never close the string it is put into
# or look like a slot.
SAFE = re.compile(r'[A-Za-z0-9:/?&=._#,+~-]{1,%d}' % pv.CONSTANTS['tv_launch_id_most'])
SLOT = re.compile(r'%(ID|[1-9])%')


class Row:
    """One reviewed form."""

    def __init__(self, data):
        self.key = data['row']
        self.app = data['app']
        self.target = data['target']
        self.operation = data['operation']
        self.data = [(item['key'], item['value']) for item in data['data']]
        self.pattern = re.compile(data['id']['pattern'])
        self.stop_first = dict(data['stop_first']) if data['stop_first'] else None
        self.then = data['then']
        self.enabled_for = tuple(data['enabled_for'])

    def match(self, ident):
        """The pattern's match for an id this row may be sent with, or None."""
        if not isinstance(ident, str) or not SAFE.fullmatch(ident):
            return None
        return self.pattern.fullmatch(ident)

    def accepts(self, ident):
        return self.match(ident) is not None

    def fill(self, ident):
        """The data items of the launch, [(key, value)], with the id in its slots. ValueError for
        an id this row does not take: nothing is ever built from one."""
        found = self.match(ident)
        if found is None:
            raise ValueError('launch table: not an id of this row')

        def slot(m):
            return ident if m.group(1) == 'ID' else found.group(int(m.group(1)))
        return [(key, SLOT.sub(slot, value)) for key, value in self.data]


class Table:
    """The table, checked by the generated validators (tv-titles-v1 launch_table)."""

    def __init__(self, data):
        try:
            pv.check('tv-titles-v1', 'launch_table', data)
        except pv.Invalid as error:
            raise ValueError('launch table: ' + str(error)) from None
        self.helper = data['helper']
        self.families = tuple(data['families'])
        self.rows = {row['row']: Row(row) for row in data['rows']}
        self.data = data

    def part(self, family):
        """The table as a TV of this family sees it: its own line of `families` and only the rows
        enabled for it, each with `enabled_for` narrowed to it."""
        part = {k: v for k, v in self.data.items() if k not in ('families', 'rows')}
        part['families'] = {f: text for f, text in self.data['families'].items() if f == family}
        part['rows'] = [dict(row, enabled_for=[family]) for row in self.data['rows'] if family in row['enabled_for']]
        return part

    def tag_for(self, family):
        """Sixteen characters that name the rows a TV of this family is given: a job carries it,
        and a helper built from other rows refuses the job. Only the family's part of the table
        goes in, so a row tried or enabled for another family's TV leaves this tag, and the helper
        installed on this family's TV, as they were. For a table with one family it is the digest
        of the whole table, as it was before 2026-12-12."""
        return hashlib.sha256(canonical(self.part(family))).hexdigest()[:16]

    def row(self, key, family):
        """The row `key` if it is switched on for this TV family, else None."""
        row = self.rows.get(key)
        return row if row is not None and family in row.enabled_for else None

    def enabled(self, family):
        return [row for row in self.rows.values() if family in row.enabled_for]

    def for_helper(self, family):
        """What a helper built for a TV of this family carries: the rows enabled for it, with
        only what a launch needs, and the table's tag."""
        return {'tag': self.tag_for(family),
                'rows': {row.key: {'target': row.target, 'operation': row.operation,
                                   'data': [{'key': k, 'value': v} for k, v in row.data], 'pattern': row.pattern.pattern}
                         for row in self.enabled(family)}}


def canonical(data):
    """The table's bytes for its digest: the same whatever the file's spacing."""
    return json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()


def parse_table(data):
    return Table(data)


def load(path=TABLE):
    """The table file: a plain file of bounded size, JSON with no key twice."""
    path = Path(path)
    raw = path.read_bytes()
    if len(raw) > pv.CONSTANTS['tv_launch_table_bytes_most']:
        raise ValueError('launch table: too large')

    def pairs(items):
        keys = [k for k, _ in items]
        if len(set(keys)) != len(keys):
            raise ValueError('launch table: a key is given twice')
        return dict(items)
    try:
        data = json.loads(raw.decode('utf-8'), object_pairs_hook=pairs)
    except ValueError as error:
        if str(error).startswith('launch table: '):
            raise
        raise ValueError('launch table: not JSON') from None
    return Table(data)
