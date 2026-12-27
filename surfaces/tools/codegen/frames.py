"""Shared test frames: every valid example of a contract and deterministic variants of it.

Each variant changes one thing (drops a field, adds one, swaps a type, crosses a bound, breaks a
pattern), and its expected verdict is the schema's, in the example's context. The gateway's and
the runtime's own validators are then run over the same frames (tools/codegen/tests), so every
place where they and the schema differ shows up as a frame with a name.
"""
import copy, json

ASTRAL = '\U0001f4a1'          # a character outside the basic plane: one code point, two UTF-16 units


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True)


def path_name(path):
    return '/'.join(str(p) for p in path) or '.'


# ---- the schema in force at a path of a value -----------------------------------------------------

def nodes_at(validator, doc, schema, path, depth=0):
    """Every (document, schema) that applies to the value at `path`, following $ref, allOf,
    anyOf, oneOf, if/then/else, properties, additionalProperties and items."""
    if depth > 40 or not isinstance(schema, dict):
        return []
    found = []
    pending = [(doc, schema)]
    seen = set()
    while pending:
        d, s = pending.pop()
        if not isinstance(s, dict) or id(s) in seen:
            continue
        seen.add(id(s))
        found.append((d, s))
        if '$ref' in s:
            pending.append(validator.resolve(d, s['$ref']))
        for key in ('allOf', 'anyOf', 'oneOf'):
            pending.extend((d, part) for part in s.get(key, ()))
        for key in ('then', 'else'):
            if key in s:
                pending.append((d, s[key]))
    if not path:
        return found
    head, rest = path[0], path[1:]
    out = []
    for d, s in found:
        if isinstance(head, str):
            if head in s.get('properties', {}):
                out.extend(nodes_at(validator, d, s['properties'][head], rest, depth + 1))
            elif isinstance(s.get('additionalProperties'), dict):
                out.extend(nodes_at(validator, d, s['additionalProperties'], rest, depth + 1))
        elif isinstance(s.get('items'), dict):
            out.extend(nodes_at(validator, d, s['items'], rest, depth + 1))
    return out


def hints(nodes):
    merged = {}
    for _, s in nodes:
        for key in ('minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'x-length-unit', 'x-text', 'enum', 'pattern', 'x-base64'):
            if key in s and key not in merged:
                merged[key] = s[key]
    return merged


# ---- the variants -----------------------------------------------------------------------------------

def get(value, path):
    for p in path:
        value = value[p]
    return value


def put(value, path, new):
    out = copy.deepcopy(value)
    if not path:
        return new
    node = out
    for p in path[:-1]:
        node = node[p]
    node[path[-1]] = new
    return out


def drop(value, path):
    out = copy.deepcopy(value)
    node = out
    for p in path[:-1]:
        node = node[p]
    del node[path[-1]]
    return out


def signature(item):
    if isinstance(item, dict):
        return tuple(sorted((k, type(v).__name__, bool(v) if isinstance(v, (list, bool)) else None) for k, v in item.items()))
    return type(item).__name__


def walk(value, path=()):
    """The paths worth varying: every field, and of a list the items whose shape is new."""
    yield path
    if isinstance(value, dict):
        for key in value:
            yield from walk(value[key], path + (key,))
    elif isinstance(value, list):
        shapes = set()
        for index, item in enumerate(value):
            shape = signature(item)
            if shape in shapes and index != len(value) - 1:
                continue
            shapes.add(shape)
            yield from walk(item, path + (index,))


def unique_copy(template, index):
    """A copy of a list item that differs from the others by its id, app or text."""
    item = copy.deepcopy(template)
    if isinstance(item, dict):
        if isinstance(item.get('id'), str):
            item['id'] = 'z%d' % index
        if isinstance(item.get('app'), str):
            item['app'] = 'app_z%d' % index
        return item
    if isinstance(item, str):
        return ('app_z%d' if item.startswith('app_') else 'z%d') % index
    return item


def type_swaps(x):
    if isinstance(x, bool):
        return [('as-integer', int(x)), ('as-string', 'true' if x else 'false'), ('as-null', None)]
    if isinstance(x, int):
        return [('as-string', str(x)), ('as-fraction', x + 0.5), ('as-float', float(x)), ('as-null', None), ('as-boolean', x == 1)]
    if isinstance(x, float):
        return [('as-string', repr(x)), ('as-null', None)]
    if isinstance(x, str):
        return [('as-integer', 7), ('as-null', None), ('as-list', [x])]
    if x is None:
        return [('as-false', False), ('as-zero', 0), ('as-empty-string', '')]
    if isinstance(x, list):
        return [('as-object', {}), ('as-null', None)]
    if isinstance(x, dict):
        return [('as-list', []), ('as-null', None)]
    return []


def string_variants(x, h):
    out = [('empty', '')]
    if x:
        out.append(('trailing-newline', x + '\n'))
        out.append(('control-char', x[:1] + '\x01' + x[1:]))
        if x.upper() != x:
            out.append(('upper-case', x.upper()))
    if 'enum' in h:
        out.append(('not-listed', 'not_listed'))
    most = h.get('maxLength')
    if most is not None and 'pattern' not in h:
        out.append(('longest', 'a' * most))
        out.append(('too-long', 'a' * (most + 1)))
        out.append(('astral-at-most-code-points', ASTRAL * most))
        if h.get('x-length-unit') == 'utf16':
            out.append(('astral-at-most-units', ASTRAL * (most // 2)))
        if x:
            out.append(('format-char', x + '​'))
            out.append(('no-break-space', x[:1] + ' ' + x[1:]))
            out.append(('line-separator', x[:1] + ' ' + x[1:]))
    return out


def number_variants(x, h):
    out = []
    if 'minimum' in h:
        out += [('least', h['minimum']), ('below-least', h['minimum'] - 1)]
    else:
        out.append(('negative', -1))
    if 'maximum' in h:
        out += [('most', h['maximum']), ('above-most', h['maximum'] + 1)]
    return out


def list_variants(x, h):
    out = [('empty', [])]
    if x:
        out.append(('first-twice', x + [copy.deepcopy(x[0])]))
        most = h.get('maxItems')
        if most is not None and most > len(x):
            grown = list(copy.deepcopy(x))
            while len(grown) < most + 1:
                grown.append(unique_copy(x[len(grown) % len(x)], len(grown)))
            out.append(('most-items', grown[:most]))
            out.append(('too-many-items', grown))
        elif most is not None:
            out.append(('too-many-items', x + [unique_copy(x[-1], len(x))]))
    return out


def variants(validator, contract, message, example):
    """(label, frame) for every variant of one example, in a fixed order."""
    doc = validator.docs[contract]
    root = doc['$defs'][message]
    out = []
    for path in walk(example):
        x = get(example, path)
        h = hints(nodes_at(validator, contract, root, path))
        where = path_name(path)
        if path and isinstance(path[-1], str):
            out.append(('drop@' + where, drop(example, path)))
        for label, new in type_swaps(x):
            out.append((label + '@' + where, put(example, path, new)))
        if isinstance(x, dict):
            extra = copy.deepcopy(x)
            extra['unexpected'] = 1
            out.append(('extra-field@' + where, put(example, path, extra)))
        elif isinstance(x, str):
            out += [(label + '@' + where, put(example, path, new)) for label, new in string_variants(x, h)]
        elif isinstance(x, int) and not isinstance(x, bool):
            out += [(label + '@' + where, put(example, path, new)) for label, new in number_variants(x, h)]
        elif isinstance(x, list):
            out += [(label + '@' + where, put(example, path, new)) for label, new in list_variants(x, h)]
    return out


# ---- a contract's frames ----------------------------------------------------------------------------

def frames(validator, contract, example_files):
    """All frames of one contract, in schema order. example_files(path) reads a repository file."""
    doc = validator.docs[contract]
    contexts = doc.get('x-contexts', {})
    out, seen = [], set()

    def add(name, message, definition, frame, why=None, raw=None):
        context_name = definition['x-context']
        context = contexts[context_name]['context']
        key = (message, context_name, raw if raw is not None else canonical(frame))
        if key in seen:
            return
        seen.add(key)
        if raw is not None:
            parsed = parse_wire(raw)
            valid = parsed is not None and validator.valid(contract, message, parsed, context)
        else:
            valid = validator.valid(contract, message, frame, context)
        entry = {'name': name, 'message': message, 'direction': definition['x-direction'],
                 'validated_by': definition['x-validated-by'], 'context': context_name, 'valid': valid}
        if why:
            entry['why'] = why
        if raw is not None:
            entry['raw'] = raw
        else:
            entry['frame'] = frame
        out.append(entry)

    for message, definition in doc['$defs'].items():
        if 'x-direction' not in definition:
            continue
        bases = [('example%d' % i, e) for i, e in enumerate(definition.get('examples', []))]
        bases += [('file:' + path.rsplit('/', 1)[-1], example_files(path)) for path in definition.get('x-example-files', [])]
        for label, example in bases:
            add('%s.%s' % (message, label), message, definition, example)
        for i, bad in enumerate(definition.get('x-invalid-examples', [])):
            add('%s.invalid%d' % (message, i), message, definition, bad['frame'], bad['why'])
        for i, raw in enumerate(definition.get('x-raw-examples', [])):
            add('%s.raw%d' % (message, i), message, definition, None, raw['why'], raw['raw'])
        # The gateway's own example files are checked whole; their variants would only repeat
        # those of the smaller inline examples.
        for label, example in bases:
            if label.startswith('file:'):
                continue
            for variant, frame in variants(validator, contract, message, example):
                add('%s.%s.%s' % (message, label, variant), message, definition, frame)
    return out


def parse_wire(text):
    """A line as the gateway reads it (server.Gateway.read): JSON with no NaN or Infinity, a
    repeated key's last value, an object. None when it is not one."""
    def constant(_):
        raise ValueError('not a number')
    try:
        value = json.loads(text, parse_constant=constant)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def dump(contract, contexts, entries):
    """The frames file: one frame a line, so a change to one frame is a one-line diff."""
    lines = ['{',
             ' "generated": "by tools/codegen/generate.py from protocol/schemas/%s.json; do not edit",' % contract,
             ' "contract": %s,' % json.dumps(contract),
             ' "contexts": %s,' % json.dumps({k: v['context'] for k, v in contexts.items()}, sort_keys=True, ensure_ascii=True),
             ' "frames": [']
    lines += ['  ' + json.dumps(e, ensure_ascii=True, separators=(', ', ': ')) + (',' if i < len(entries) - 1 else '') for i, e in enumerate(entries)]
    lines += [' ]', '}']
    return '\n'.join(lines) + '\n'
