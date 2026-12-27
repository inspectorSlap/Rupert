"""The disagreements between the schemas and today's code that are known and explained
(protocol/schemas/known-disagreements.json, written up in protocol/schemas/DISAGREEMENTS.md).

A test compares one side (the gateway's checks, the runtime's checks, or what the gateway sends)
with the schemas over the shared frames, then asks `unexplained` for what no entry covers and
`unused` for entries that no longer match anything, so the list can never go stale: fixing a
disagreement makes its entry fail until it is removed.
"""
import fnmatch, json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FILE = ROOT / 'protocol' / 'schemas' / 'known-disagreements.json'
sys.path.insert(0, str(ROOT / 'protocol' / 'schemas' / 'generated'))
sys.path.insert(0, str(ROOT / 'tools' / 'codegen'))
import generate  # noqa: E402
import protocol_validators  # noqa: E402

CONTRACTS = generate.CONTRACTS


def entries(side):
    return [e for e in json.loads(FILE.read_text(encoding='utf-8'))['disagreements'] if e['side'] == side]


def frames(contract):
    return json.loads((ROOT / 'protocol' / 'schemas' / 'frames' / (contract + '.json')).read_text(encoding='utf-8'))


def schema_contexts(contract):
    return generate.load()[contract + '.json'].get('x-contexts', {})


def compare(side, found):
    """found: {'contract:frame': (schema verdict, side's verdict)} where they differ.
    Returns (unexplained, unused): the differences no entry covers, and the entries that cover none."""
    known = entries(side)
    used = set()
    unexplained = []
    for name, (schema, theirs) in sorted(found.items()):
        hit = None
        for entry in known:
            if entry['schema'] == ('valid' if schema else 'invalid') and any(fnmatch.fnmatchcase(name, p) for p in entry['frames']):
                hit = entry['id']
                break
        if hit is None:
            unexplained.append('%s: schema %s, %s %s' % (name, 'valid' if schema else 'invalid', side, 'takes it' if theirs else 'refuses it'))
        else:
            used.add(hit)
    unused = [e['id'] for e in known if e['id'] not in used]
    return unexplained, unused
