"""Validator for the protocol schemas (protocol/schemas/*.json): a JSON Schema subset plus the
x- keywords and named rules described in protocol/schemas/README.md. Standard library only.

This file is the source of the generated Python validators: tools/codegen/generate.py copies it,
whole, into protocol/schemas/generated/protocol_validators.py beside the schemas themselves.
Everything here follows the live gateway's checks (gateway/*.py), not JSON Schema's defaults:

- "integer" is a JSON integer literal (Python int, never bool, never 5.0); "number" is an int or
  a finite float, never bool; "boolean" is true or false only.
- "const" and "enum" compare with types: 1 is not true and not 1.0.
- "pattern" matches the whole string (re.fullmatch); a pattern's ^ and $ are anchors only.
- minLength/maxLength count code points, or UTF-16 units with "x-length-unit": "utf16" (as the
  tablet counts: a character outside the basic plane is two).
"""
import base64, binascii, calendar, datetime, json, math, re, urllib.parse

# ---- the interpreter ---------------------------------------------------------------------------

class Invalid(ValueError):
    """A value the contract does not allow. `path` locates it; `why` says which check failed."""
    def __init__(self, path, why):
        self.path = tuple(path)
        self.why = why
        super().__init__('%s: %s' % ('/'.join(str(p) for p in self.path) or '(root)', why))


def same(a, b):
    """Equality that keeps JSON types apart: 1 is not true, 1 is not 1.0."""
    if type(a) is not type(b):
        return False
    if isinstance(a, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    return a == b


TYPES = {
    'string': lambda v: isinstance(v, str),
    'integer': lambda v: type(v) is int,
    'number': lambda v: type(v) in (int, float) and math.isfinite(v),
    'boolean': lambda v: type(v) is bool,
    'null': lambda v: v is None,
    'array': lambda v: isinstance(v, list),
    'object': lambda v: isinstance(v, dict),
}


def utf16_units(text):
    """Length as the tablet counts it. A lone surrogate is not text (the gateway's encode fails)."""
    return len(text.encode('utf-16-le')) // 2


def key_of(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True) + type(value).__name__


class Validator:
    """documents: {file name: schema}. Messages are the $defs of each contract document."""

    def __init__(self, documents):
        self.docs = documents
        self.const = documents['constants.json']['x-constants']
        self.compiled = {}

    # -- public ----------------------------------------------------------------------------------
    def check(self, contract, name, value, context=None):
        """Raise Invalid unless `value` is a valid `name` of `contract` in this context.
        context None: the static checks only (shape, types, patterns, bounds); a context adds
        what depends on the gateway's configuration and on the session's capabilities."""
        document = self.docs[contract]
        self.node(contract, document['$defs'][name], value, context, ())

    def valid(self, contract, name, value, context=None):
        try:
            self.check(contract, name, value, context)
            return True
        except Invalid:
            return False

    def messages(self, contract):
        return list(self.docs[contract]['$defs'])

    # -- the walk --------------------------------------------------------------------------------
    def resolve(self, doc, ref):
        name, _, pointer = ref.partition('#')
        doc = name or doc
        node = self.docs[doc]
        for part in [p for p in pointer.split('/') if p]:
            node = node[part.replace('~1', '/').replace('~0', '~')]
        return doc, node

    def pattern(self, text):
        found = self.compiled.get(text)
        if found is None:
            body = text[1:] if text.startswith('^') else text
            body = body[:-1] if body.endswith('$') and not body.endswith('\\$') else body
            found = self.compiled[text] = re.compile(body)
        return found

    def passes(self, doc, schema, value, context, path):
        try:
            self.node(doc, schema, value, context, path)
            return True
        except Invalid:
            return False

    def node(self, doc, schema, value, context, path):
        if schema is True:
            return
        if schema is False:
            raise Invalid(path, 'nothing is allowed here')
        if '$ref' in schema:
            target_doc, target = self.resolve(doc, schema['$ref'])
            self.node(target_doc, target, value, context, path)
        kinds = schema.get('type')
        if kinds is not None:
            kinds = [kinds] if isinstance(kinds, str) else kinds
            if not any(TYPES[k](value) for k in kinds):
                raise Invalid(path, 'not ' + ' or '.join(kinds))
        if 'const' in schema and not same(value, schema['const']):
            raise Invalid(path, 'not %s' % json.dumps(schema['const']))
        if 'enum' in schema and not any(same(value, e) for e in schema['enum']):
            raise Invalid(path, 'not one of the allowed values')
        if isinstance(value, str):
            self.string(schema, value, path)
        if type(value) in (int, float):
            if 'minimum' in schema and value < schema['minimum']:
                raise Invalid(path, 'below %s' % schema['minimum'])
            if 'maximum' in schema and value > schema['maximum']:
                raise Invalid(path, 'above %s' % schema['maximum'])
        if isinstance(value, dict):
            self.object(doc, schema, value, context, path)
        if isinstance(value, list):
            self.array(doc, schema, value, context, path)
        for part in schema.get('allOf', ()):
            self.node(doc, part, value, context, path)
        if 'anyOf' in schema and not any(self.passes(doc, s, value, context, path) for s in schema['anyOf']):
            raise Invalid(path, 'matches none of anyOf')
        if 'oneOf' in schema and sum(self.passes(doc, s, value, context, path) for s in schema['oneOf']) != 1:
            raise Invalid(path, 'does not match exactly one of oneOf')
        if 'not' in schema and self.passes(doc, schema['not'], value, context, path):
            raise Invalid(path, 'matches what is not allowed')
        if 'if' in schema:
            branch = 'then' if self.passes(doc, schema['if'], value, context, path) else 'else'
            if branch in schema:
                self.node(doc, schema[branch], value, context, path)
        if context is not None:
            self.contextual(schema, value, context, path)
        for rule in schema.get('x-rules', ()):
            name, args = (rule, {}) if isinstance(rule, str) else (rule['rule'], rule)
            RULES[name](self, value, context, path, args)

    def string(self, schema, value, path):
        if 'pattern' in schema and not self.pattern(schema['pattern']).fullmatch(value):
            raise Invalid(path, 'does not match %s' % schema['pattern'])
        if 'minLength' in schema or 'maxLength' in schema:
            if schema.get('x-length-unit') == 'utf16':
                try:
                    n = utf16_units(value)
                except UnicodeEncodeError:
                    raise Invalid(path, 'not text') from None
            else:
                n = len(value)
            if n < schema.get('minLength', 0) or n > schema.get('maxLength', n):
                raise Invalid(path, 'length %d outside %s..%s' % (n, schema.get('minLength', 0), schema.get('maxLength', '')))
        text = schema.get('x-text')
        if text == 'printable' and not value.isprintable():
            raise Invalid(path, 'not printable')
        if text == 'no-c0' and re.search('[\x00-\x1f\x7f]', value):
            raise Invalid(path, 'has a control character')
        if text == 'ascii-printable' and not re.fullmatch('[\x21-\x7e]*', value):
            raise Invalid(path, 'not printable ASCII')
        fmt = schema.get('x-format')
        if fmt is not None:
            FORMATS[fmt](value, path)
        if 'x-base64' in schema:
            self.base64(schema['x-base64'], value, path)

    def base64(self, spec, value, path):
        try:
            data = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError):
            raise Invalid(path, 'not base64') from None
        if len(data) < spec.get('minBytes', 0) or len(data) > spec.get('maxBytes', len(data)):
            raise Invalid(path, '%d bytes outside %s..%s' % (len(data), spec.get('minBytes', 0), spec.get('maxBytes', '')))
        if spec.get('evenBytes') and len(data) % 2:
            raise Invalid(path, 'an odd number of bytes')
        prefix = spec.get('prefixHex')
        if prefix and not data.startswith(bytes.fromhex(prefix)):
            raise Invalid(path, 'does not begin %s' % prefix)

    def object(self, doc, schema, value, context, path):
        for key in schema.get('required', ()):
            if key not in value:
                raise Invalid(path, 'needs %s' % key)
        properties = schema.get('properties', {})
        extra = schema.get('additionalProperties', True)
        for key, item in value.items():
            if key in properties:
                self.node(doc, properties[key], item, context, path + (key,))
            elif extra is False:
                raise Invalid(path, 'does not take %s' % key)
            elif isinstance(extra, dict):
                self.node(doc, extra, item, context, path + (key,))
            if 'propertyNames' in schema:
                self.node(doc, schema['propertyNames'], key, context, path + (key,))
        if len(value) < schema.get('minProperties', 0) or len(value) > schema.get('maxProperties', len(value)):
            raise Invalid(path, '%d fields outside %s..%s' % (len(value), schema.get('minProperties', 0), schema.get('maxProperties', '')))
        for key, needed in schema.get('dependentRequired', {}).items():
            if key in value and any(n not in value for n in needed):
                raise Invalid(path, '%s needs %s' % (key, ', '.join(needed)))

    def array(self, doc, schema, value, context, path):
        if len(value) < schema.get('minItems', 0) or len(value) > schema.get('maxItems', len(value)):
            raise Invalid(path, '%d items outside %s..%s' % (len(value), schema.get('minItems', 0), schema.get('maxItems', '')))
        if 'items' in schema:
            for index, item in enumerate(value):
                self.node(doc, schema['items'], item, context, path + (index,))
        if schema.get('uniqueItems') and len({key_of(v) for v in value}) != len(value):
            raise Invalid(path, 'an item is given twice')
        by = schema.get('x-unique-by')
        if by is not None:
            seen = [key_of(v.get(by)) for v in value if isinstance(v, dict)]
            if len(set(seen)) != len(seen):
                raise Invalid(path, 'a %s is given twice' % by)

    def contextual(self, schema, value, context, path):
        """The checks that depend on the gateway's configuration or the session."""
        where = schema.get('x-in-context')
        if where is not None:
            allowed = lookup(context, where)
            if allowed is not None and not any(same(value, a) for a in allowed):
                raise Invalid(path, 'not one of the configured %s' % where)
        needs = schema.get('x-needs')
        if needs is not None:
            for name in needs.get('context', ()):
                if not lookup(context, name):
                    raise Invalid(path, 'this gateway has no %s' % name)
            caps = context.get('capabilities')
            if caps is not None:
                for name in needs.get('capabilities', ()):
                    if name not in caps:
                        raise Invalid(path, 'the session did not advertise %s' % name)
        gated = schema.get('x-fields-need-capability')
        if gated is not None and isinstance(value, dict):
            caps = context.get('capabilities')
            for capability, fields in gated.items():
                if caps is not None and capability not in caps and any(f in value for f in fields):
                    raise Invalid(path, '%s only with %s' % (', '.join(fields), capability))


def lookup(context, dotted):
    node = context
    for part in dotted.split('.'):
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


def fail(path, why):
    raise Invalid(path, why)


# ---- formats -------------------------------------------------------------------------------------

def format_utc_second(value, path):
    try:
        datetime.datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ')
    except ValueError:
        fail(path, 'not a UTC time')


def format_iso_zoned(value, path):
    """rupertlife.stamp: at most 40 characters, Python's ISO-8601 reading, with a zone."""
    if len(value) > 40:
        fail(path, 'a time of more than 40 characters')
    try:
        when = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        fail(path, 'not an ISO-8601 time')
    if when.tzinfo is None:
        fail(path, 'a time without a zone')


def season_spec(value):
    """light_groups.parse_date: (month, day or None, weekday or None, nth, offset)."""
    found = re.fullmatch(r'(?:(?P<month>0[1-9]|1[0-2])-(?:(?P<day>0[1-9]|[12][0-9]|3[01])|(?P<weekday>mon|tue|wed|thu|fri|sat|sun)-(?P<nth>[1-4]|last))|(?P<thanksgiving>thanksgiving))(?P<offset>[+-](?:0|[1-9][0-9]?))?', value)
    if not found:
        return None
    offset = int(found.group('offset') or 0)
    if abs(offset) > 90:
        return None
    if found.group('thanksgiving'):
        return (11, None, 3, 4, offset)
    month = int(found.group('month'))
    if found.group('day'):
        day = int(found.group('day'))
        if day > calendar.monthrange(2027, month)[1]:
            return None
        return (month, day, None, None, offset)
    nth = found.group('nth')
    return (month, None, ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun').index(found.group('weekday')), 5 if nth == 'last' else int(nth), offset)


def format_season_date(value, path):
    if season_spec(value) is None:
        fail(path, 'not a season date of every year, moved by at most 90 days')


FORMATS = {'utc-second': format_utc_second, 'iso-zoned': format_iso_zoned, 'season-date': format_season_date}


# ---- rules: what one field's schema cannot say ---------------------------------------------------

def rule_capabilities_actions(v, actions, context, path, args):
    """server.valid_actions, from the capability order in constants.json; doorbell-v1 only to a
    gateway that has the doorbell, tv-text-v1 only to one with the keyboard path to its TV,
    tv-titles-v1 only to one whose room has titles, comms-v1 only to one with the messages."""
    c = v.const
    base, order, last, requires = c['capability_base'], c['capability_optional_order'], c['capability_last'], c['capability_requires']
    if actions == []:
        return
    if not isinstance(actions, list) or actions[:1] != [base]:
        fail(path, 'starts with %s' % base)
    for later, earlier in requires.items():
        if later != last and later in actions and earlier not in actions:
            fail(path, '%s only with %s' % (later, earlier))
    rest = actions[1:]
    if last in rest:
        if rest[-1] != last or requires[last] not in rest:
            fail(path, '%s comes last, after %s' % (last, requires[last]))
        rest = rest[:-1]
    if rest != [a for a in order if a in rest]:
        fail(path, 'not in the capability order')
    if context is not None and 'doorbell-v1' in actions and not context.get('doorbell'):
        fail(path, 'doorbell-v1 to a gateway without the doorbell')
    if context is not None and 'tv-text-v1' in actions and not lookup(context, 'tv.text'):
        fail(path, 'tv-text-v1 to a gateway without the keyboard path to its TV')
    if context is not None and 'tv-titles-v1' in actions and not lookup(context, 'tv.titles'):
        fail(path, 'tv-titles-v1 to a gateway without titles')
    if context is not None and 'comms-v1' in actions and not context.get('comms'):
        fail(path, 'comms-v1 to a gateway without the messages service')


def rule_hello_credential(v, hello, context, path, args):
    devices = None if context is None else context.get('devices')
    if devices is None or not isinstance(hello, dict):
        return
    ident, token = hello.get('device_id'), hello.get('token')
    if not isinstance(ident, str) or not isinstance(token, str) or not token.isascii() or ident not in devices or devices[ident] != token:
        fail(path, 'not a provisioned device and its token')


def rule_interaction_request(v, message, context, path, args):
    """server.Gateway.client, interaction: a lamp (light-state-v1) takes true or false; a mock
    control takes what its kind takes."""
    if context is None or not isinstance(message, dict):
        return
    control, value = message.get('control'), message.get('value')
    lamps = context.get('lamps')
    if lamps:
        try:
            hash(control)
        except TypeError:
            fail(path, 'a control is a string')
        if control in lamps:
            caps = context.get('capabilities') or []
            if 'light-state-v1' not in caps:
                fail(path, 'a lamp needs light-state-v1')
            if type(value) is not bool:
                fail(path, 'a lamp takes true or false')
            return
    kind = (context.get('controls') or {}).get(control) if isinstance(control, str) else None
    if kind == 'button' and value is True:
        return
    if kind == 'toggle' and type(value) is bool:
        return
    if kind == 'slider' and type(value) in (int, float) and math.isfinite(value) and 0 <= value <= 100:
        return
    fail(path, 'not a value this control takes' if kind else 'not a control of this interface')


def rule_light_set_request(v, message, context, path, args):
    """light_groups.LightGroups.valid_for, and room power only with light-room-v1."""
    if context is None or not isinstance(message, dict):
        return
    groups = context.get('groups') or {}
    group, kind, value = message.get('group'), message.get('kind'), message.get('value')
    if not isinstance(group, str) or not isinstance(kind, str):
        fail(path, 'group and kind are strings')
    scenes = groups.get('scenes') or []
    if group == groups.get('lamp'):
        if kind == 'scene':
            ok = isinstance(value, str) and value in scenes
        elif kind == 'level':
            ok = type(value) is int and 1 <= value <= 100
        elif kind == 'tone':
            ok = isinstance(value, str) and value in v.const['tones']
        elif kind == 'power':
            ok = type(value) is bool and bool(groups.get('room_entity'))
        else:
            ok = False
    elif groups.get('ceiling') is not None and group == groups['ceiling']:
        ok = kind == 'level' and type(value) is int and 1 <= value <= 100 or kind == 'power' and type(value) is bool
    else:
        ok = False
    if not ok:
        fail(path, 'not a request this gateway takes')
    if kind == 'power' and 'light-room-v1' not in (context.get('capabilities') or []):
        fail(path, 'room power needs light-room-v1')


def rule_house_set_request(v, message, context, path, args):
    """house.House.valid: the room's own light rule, its TV off, or off for the house."""
    if context is None or not isinstance(message, dict):
        return
    name, target = message.get('room'), message.get('target')
    off = message.get('kind') == 'power' and message.get('value') is False
    if name == v.const['house_room']:
        if target not in (v.const['room_target'], v.const['house_tv']) or not off:
            fail(path, 'the house takes only off, for its lights or its TVs')
        return
    room = (context.get('house') or {}).get(name) if isinstance(name, str) else None
    if room is None:
        fail(path, 'a room of this house')
    if target == v.const['house_tv']:
        if not room.get('tv') or not off:
            fail(path, 'a TV is only turned off')
        return
    rule_room_light_set_request(v, message, {'room_lights': room}, path, args)


def rule_scene_save_request(v, message, context, path, args):
    """scene_save.SceneSaves: a room this tablet holds scenes of, and one of that room's scenes. A fixed scene is
    taken and answered refused, never a reason to end the session."""
    if context is None or not isinstance(message, dict):
        return
    room = (context.get('scene_save') or {}).get(message.get('room')) if isinstance(message.get('room'), str) else None
    if room is None:
        fail(path, 'a room this tablet holds scenes of')
    if message.get('scene') not in room.get('scenes', []):
        fail(path, 'a scene of that room')


GROCERIES_CHANGE = {'set': ('item', 'in', 'quantity'), 'swap': ('item', 'product'), 'to_list': ('day',),
                    'want': ('product', 'name', 'quantity'), 'line': ('line', 'quantity')}


def rule_groceries_change(v, message, context, path, args):
    """Each change has its own fields and no other; only a line may go to none."""
    if not isinstance(message, dict) or message.get('do') not in GROCERIES_CHANGE:
        return
    do = message['do']
    if set(message) != {'v', 'type', 'id', 'do', *GROCERIES_CHANGE[do]}:
        fail(path, 'the fields of ' + do)
    quantity = message.get('quantity')
    if quantity is not None and type(quantity) in (int, float):
        if abs(quantity * 10 - round(quantity * 10)) > 1e-6 or do != 'line' and quantity < 0.1:
            fail(path, 'a quantity to a tenth')
    if do == 'swap' and message.get('product') is None:
        fail(path, 'a swap is for a product')


def rule_room_light_set_request(v, message, context, path, args):
    """room_lights.RoomLights.valid."""
    if context is None or not isinstance(message, dict):
        return
    room = context.get('room_lights') or {}
    target, kind, value = message.get('target'), message.get('kind'), message.get('value')
    if not isinstance(target, str) or not isinstance(kind, str):
        fail(path, 'target and kind are strings')
    if target == v.const['room_target']:
        ok = kind == 'power' and type(value) is bool or kind == 'scene' and isinstance(value, str) and value in (room.get('scenes') or [])
    else:
        light = (room.get('lights') or {}).get(target)
        if light is None:
            ok = False
        elif kind == 'power':
            ok = type(value) is bool
        elif kind == 'level':
            ok = type(value) is int and 1 <= value <= 100
        elif kind == 'tone':
            ok = bool(light.get('tones')) and isinstance(value, str) and value in v.const['tones']
        elif kind in ('mode', 'mode_is'):
            ok = isinstance(value, str) and value in (light.get('modes') or [])
        else:
            ok = False
    if not ok:
        fail(path, 'not a request this gateway takes')


def rule_tv_key_request(v, message, context, path, args):
    """server.Gateway.client, tv_key: this TV and one of its configured keys."""
    if context is None or not isinstance(message, dict):
        return
    tv = context.get('tv') or {}
    key = message.get('key')
    if message.get('tv') != tv.get('id') or not isinstance(key, str) or key not in (tv.get('keys') or []):
        fail(path, 'not a key of this TV')


def rule_tv_recent_remove_request(v, message, context, path, args):
    if context is None or not isinstance(message, dict):
        return
    tv = context.get('tv') or {}
    app = message.get('app')
    if not tv.get('apps') or message.get('tv') != tv.get('id') or not isinstance(app, str) or app not in tv['apps']:
        fail(path, 'not an app of this TV')


def rule_tv_text_request(v, message, context, path, args):
    """tv_keyboard and tv_text (tv-text-v1): this gateway's TV."""
    if context is None or not isinstance(message, dict):
        return
    tv = context.get('tv') or {}
    if message.get('tv') != tv.get('id'):
        fail(path, 'not this gateway\'s TV')


def rule_tv_grid_map(v, grid, context, path, args):
    """gateway/tv_grid.py Grid, beyond the file's shape: every cell is one visible character (in
    lower case on a grid with one case), a key word or a switch to another layout of the map;
    the start, the home, the stated moves and the switch landings are on keys; the synthetic
    example and only it is app "synthetic"; a reviewed map says when and where. Whether every
    key can be reached and the home keys end where they say is tv_grid.py's own check."""
    if not isinstance(grid, dict):
        return
    layouts = grid['layouts']
    for name, rows in layouts.items():
        for r, row in enumerate(rows):
            for c, token in enumerate(row):
                here = path + ('layouts', name, r, c)
                if token is None:
                    continue
                if len(token) == 1:
                    if not token.isprintable() or token.isspace():
                        fail(here, 'a key types one visible character')
                    if grid['fold_case'] and token != token.lower():
                        fail(here, 'on a grid with one case the map writes letters in lower case')
                elif token.startswith('PAGE:'):
                    if token[5:] == name or token[5:] not in layouts:
                        fail(here, 'a page switch names another layout of the map')
                elif token not in v.const['tv_grid_words']:
                    fail(here, 'not a character, a key word or a page switch')

    def on_a_key(layout, at, where):
        rows = layouts.get(layout)
        if rows is None or at[0] >= len(rows) or at[1] >= len(rows[at[0]]) or rows[at[0]][at[1]] is None:
            fail(where, 'no key there')

    start = grid['start']
    on_a_key(start['layout'], start['at'], path + ('start', 'at'))
    if 'home' in grid:
        on_a_key(start['layout'], grid['home']['at'], path + ('home', 'at'))
    for index, move in enumerate(grid.get('moves', ())):
        on_a_key(move['layout'], move['from'], path + ('moves', index, 'from'))
        if isinstance(move['to'], list):
            on_a_key(move['layout'], move['to'], path + ('moves', index, 'to'))
    for name, at in grid.get('switch_lands', {}).items():
        on_a_key(name, at, path + ('switch_lands', name))
    if (grid['status'] == 'synthetic') != (grid['app'] == 'synthetic'):
        fail(path + ('app',), 'the synthetic example, and only it, is app "synthetic"')
    if grid['status'] == 'reviewed' and 'reviewed' not in grid:
        fail(path + ('reviewed',), 'a reviewed map says when and where it was reviewed')


def rule_tv_grid_request(v, message, context, path, args):
    """tv_grid and tv_grid_cancel (tv-grid-v1, not wired yet): this gateway's TV, and for a run
    an app this gateway has a reviewed grid map for."""
    if context is None or not isinstance(message, dict):
        return
    tv = context.get('tv') or {}
    if message.get('tv') != tv.get('id'):
        fail(path, 'not this gateway\'s TV')
    if 'app' in message and message['app'] not in (tv.get('grid') or []):
        fail(path + ('app',), 'no grid map for this app on this gateway')


def rule_tv_grid_progress(v, frame, context, path, args):
    if isinstance(frame, dict) and type(frame.get('keys')) is int and type(frame.get('of')) is int and frame['keys'] > frame['of']:
        fail(path + ('keys',), 'more keys than the run has')


def rule_tv_titles_request(v, message, context, path, args):
    """The tablet's tv-titles-v1 messages: this gateway's TV. A ref is only ever a handle: whether
    the gateway holds it now is the gateway's answer (refused), not the message's validity."""
    if context is None or not isinstance(message, dict):
        return
    tv = context.get('tv') or {}
    if message.get('tv') != tv.get('id'):
        fail(path, 'not this gateway\'s TV')


def rule_tv_titles_frame(v, frame, context, path, args):
    """tv_titles: every title is on one of the services the frame lists, and at most a few are kept."""
    if not isinstance(frame, dict) or not isinstance(frame.get('services'), list) or not isinstance(frame.get('recent'), list):
        return
    services = frame['services']
    opened = frame.get('opened')
    if isinstance(opened, dict) and opened.get('service') not in services:
        fail(path + ('opened', 'service'), 'not one of the frame\'s services')
    for index, item in enumerate(frame['recent']):
        if isinstance(item, dict) and item.get('service') not in services:
            fail(path + ('recent', index, 'service'), 'not one of the frame\'s services')
    if sum(1 for item in frame['recent'] if isinstance(item, dict) and item.get('keep') is True) > v.const['tv_title_kept_most']:
        fail(path + ('recent',), 'more than %d kept' % v.const['tv_title_kept_most'])


LAUNCH_SLOT = re.compile(r'%(ID|[1-9])%')


def rule_tv_launch_table(v, table, context, path, args):
    """gateway/tv_launch.py Table, beyond the file's shape: every id pattern compiles and has
    only numbered groups; a data value's only percent signs are its slots (%ID%, the whole id, or
    %1% to %9%, a group of the pattern that exists); every row has a slot; a row is enabled only
    for families the table names."""
    if not isinstance(table, dict) or not isinstance(table.get('rows'), list):
        return
    families = table.get('families') if isinstance(table.get('families'), dict) else {}
    for index, row in enumerate(table['rows']):
        if not isinstance(row, dict):
            continue
        here = path + ('rows', index)
        try:
            pattern = re.compile(row['id']['pattern'])
        except (re.error, KeyError, TypeError, RecursionError, OverflowError):
            fail(here + ('id', 'pattern'), 'not a pattern')
        if pattern.groupindex or pattern.groups > 9:
            fail(here + ('id', 'pattern'), 'only numbered groups, at most nine')
        slots = 0
        for position, item in enumerate(row.get('data') or ()):
            value = item.get('value') if isinstance(item, dict) else None
            if not isinstance(value, str):
                continue
            found = LAUNCH_SLOT.findall(value)
            if '%' in LAUNCH_SLOT.sub('', value):
                fail(here + ('data', position, 'value'), 'a percent sign that is not a slot')
            for slot in found:
                if slot != 'ID' and int(slot) > pattern.groups:
                    fail(here + ('data', position, 'value'), 'a slot for a group the id pattern does not have')
            slots += len(found)
        if not slots:
            fail(here + ('data',), 'no slot for the id')
        for family in row.get('enabled_for') or ():
            if family not in families:
                fail(here + ('enabled_for',), 'not a family of the table')


def rule_tone_in_tones(v, row, context, path, args):
    if isinstance(row, dict) and isinstance(row.get('tone'), str) and (not isinstance(row.get('tones'), list) or row['tone'] not in row['tones']):
        fail(path, 'a tone that is not one of the row\'s tones')


def rule_mode_in_modes(v, row, context, path, args):
    if isinstance(row, dict) and isinstance(row.get('mode'), str) and (not isinstance(row.get('modes'), list) or row['mode'] not in row['modes']):
        fail(path, 'a mode that is not one of the light\'s modes')


def rule_adjusted_are_lights(v, frame, context, path, args):
    if not isinstance(frame, dict) or not isinstance(frame.get('lights'), list) or not isinstance(frame.get('scenes'), list):
        return
    ids = [row.get('id') for row in frame['lights'] if isinstance(row, dict)]
    for index, scene in enumerate(frame['scenes']):
        if isinstance(scene, dict) and isinstance(scene.get('adjusted'), list):
            for item in scene['adjusted']:
                if item not in ids:
                    fail(path + ('scenes', index, 'adjusted'), 'not a light of the frame')


def rule_interface_size(v, interface, context, path, args):
    """server.valid_interface: the interface as json.dumps writes it, at most 49152 bytes."""
    if len(json.dumps(interface, ensure_ascii=False).encode()) > v.const['interface_json_bytes_most']:
        fail(path, 'more than %d bytes' % v.const['interface_json_bytes_most'])


def rule_interface_control(v, control, context, path, args):
    """server.valid_interface: a toggle and a slider carry a value, a text and a button none."""
    if not isinstance(control, dict):
        return
    kind = control.get('type')
    fields = {'id', 'type', 'label'} | ({'value'} if kind in ('toggle', 'slider') else set())
    if set(control) != fields:
        fail(path, 'fields of a %s control' % kind)


def resolve_date(spec, year):
    month, day, weekday, nth, offset = spec
    if day is None:
        days = [d for d in range(1, calendar.monthrange(year, month)[1] + 1) if datetime.date(year, month, d).weekday() == weekday]
        day = days[-1] if nth == 5 else days[nth - 1]
    return datetime.date(year, month, day) + datetime.timedelta(days=offset)


def season_window(season, year):
    first, last = resolve_date(season[0], year), resolve_date(season[1], year)
    if last < first:
        last = resolve_date(season[1], year + 1)
    return first, last


def rule_room_scenes_file(v, room, context, path, args):
    """light_groups.parse_room_scenes and bind_room_scenes, beyond the file's shape: every season
    shorter than a year and used, at most eight scenes on any day of thirty years, a ceiling level
    in every scene exactly when the gateway has a ceiling group, and a tone per lamp naming the
    lamp group (context: ceiling, lamps)."""
    if not isinstance(room, dict):
        return
    seasons = {}
    for name, window in (room.get('seasons') or {}).items():
        spec = (season_spec(window['from']), season_spec(window['to']))
        for year in range(2026, 2056):
            first, last = season_window(spec, year)
            if (last - first).days >= 366:
                fail(path + ('seasons', name), 'a season is shorter than a year')
        seasons[name] = spec
    scenes = room.get('scenes') or []
    for index, scene in enumerate(scenes):
        if 'season' in scene and scene['season'] not in seasons:
            fail(path + ('scenes', index, 'season'), 'one of the file\'s seasons')
    used = {s.get('season') for s in scenes}
    if any(name not in used for name in seasons):
        fail(path + ('seasons',), 'every season has a scene')
    if context is not None and 'ceiling' in context:
        for index, scene in enumerate(scenes):
            if bool(context['ceiling']) != ('ceiling' in scene):
                fail(path + ('scenes', index), 'a ceiling level exactly when the gateway has a ceiling group')
    lamps = None if context is None else context.get('lamps')
    if lamps is not None:
        for index, scene in enumerate(scenes):
            tones = scene['lamps'].get('tones')
            if tones is not None and len(set(tones.values())) > 1 and set(tones) != set(lamps):
                fail(path + ('scenes', index, 'lamps', 'tones'), 'names every lamp of the lamp group and nothing else')
    if len(scenes) > v.const['light_groups_scenes_most']:
        start, end = datetime.date(2026, 1, 1), datetime.date(2056, 1, 1)
        always = sum('season' not in s for s in scenes)
        count = {name: sum(s.get('season') == name for s in scenes) for name in seasons}
        shown = {}
        for name, season in seasons.items():
            for year in range(start.year - 1, end.year + 1):
                first, last = season_window(season, year)
                day = max(first, start)
                while day <= last and day < end:
                    shown.setdefault(day, set()).add(name)
                    day += datetime.timedelta(days=1)
        worst = max([always] + [always + sum(count[n] for n in names) for names in shown.values()])
        if worst > v.const['light_groups_scenes_most']:
            fail(path + ('scenes',), 'more than %d scenes on one day' % v.const['light_groups_scenes_most'])


def rule_room_lights_file(v, room, context, path, args):
    """room_lights.parse_room_lights, beyond the file's shape: every scene sets every light, a
    tone only on a light with tones and lit, a mode exactly on a light with modes and lit."""
    if not isinstance(room, dict):
        return
    lights = room['lights']
    ids = [light['id'] for light in lights]
    for index, scene in enumerate(room['scenes']):
        if set(scene['lights']) != set(ids):
            fail(path + ('scenes', index, 'lights'), 'names every light of the room and nothing else')
        for light in lights:
            want = scene['lights'][light['id']]
            here = path + ('scenes', index, 'lights', light['id'])
            if 'tone' in want and not (light.get('tones') is True and want['level'] > 0):
                fail(here, 'a tone only on a light with tones, lit')
            modes = light.get('modes') or []
            if modes and want['level'] > 0:
                if not isinstance(want.get('mode'), str) or want['mode'] not in modes:
                    fail(here, 'a light with modes, lit, is set to one of its modes')
            elif 'mode' in want:
                fail(here, 'a mode only on a light with modes, lit')


def rule_ha_base_url(v, config, context, path, args):
    """doorbell.parse_doorbell: base_url is http(s)://host[:port] and nothing else; http needs
    allow_local_http."""
    if not isinstance(config, dict):
        return
    base = config.get('base_url')
    try:
        u = urllib.parse.urlsplit(base) if isinstance(base, str) else None
    except ValueError:
        u = None
    if u is None or u.scheme not in ('https', 'http') or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('', '/'):
        fail(path + ('base_url',), 'http(s)://host[:port] and nothing else')
    try:
        u.port
    except ValueError:
        fail(path + ('base_url',), 'http(s)://host[:port] and nothing else')
    if u.scheme != 'https' and config.get('allow_local_http') is not True:
        fail(path + ('base_url',), 'http needs allow_local_http')


def rule_clip_part(v, frame, context, path, args):
    """doorbell_clip: a part of a clip that has parts is one of them."""
    if isinstance(frame, dict) and type(frame.get('part')) is int and type(frame.get('parts')) is int and frame['parts'] > 0 and frame['part'] >= frame['parts']:
        fail(path + ('part',), 'past the last part')


def rule_distinct_values(v, value, context, path, args):
    if isinstance(value, dict) and len({key_of(x) for x in value.values()}) != len(value):
        fail(path, 'a value is given twice')


RULES = {
    'capabilities-actions': rule_capabilities_actions,
    'hello-credential': rule_hello_credential,
    'interaction-request': rule_interaction_request,
    'light-set-request': rule_light_set_request,
    'room-light-set-request': rule_room_light_set_request,
    'house-set-request': rule_house_set_request,
    'scene-save-request': rule_scene_save_request,
    'groceries-change': rule_groceries_change,
    'tv-key-request': rule_tv_key_request,
    'tv-recent-remove-request': rule_tv_recent_remove_request,
    'tv-text-request': rule_tv_text_request,
    'tv-grid-map': rule_tv_grid_map,
    'tv-grid-request': rule_tv_grid_request,
    'tv-grid-progress': rule_tv_grid_progress,
    'tv-titles-request': rule_tv_titles_request,
    'tv-titles-frame': rule_tv_titles_frame,
    'tv-launch-table': rule_tv_launch_table,
    'tone-in-tones': rule_tone_in_tones,
    'mode-in-modes': rule_mode_in_modes,
    'adjusted-are-lights': rule_adjusted_are_lights,
    'interface-size': rule_interface_size,
    'interface-control': rule_interface_control,
    'room-scenes-file': rule_room_scenes_file,
    'room-lights-file': rule_room_lights_file,
    'ha-base-url': rule_ha_base_url,
    'distinct-values': rule_distinct_values,
    'clip-part': rule_clip_part,
}
