"""A recipe out of what a person sent: a page's schema.org Recipe, or plain text. Only text comes out: no markup,
link or picture of the page. `clean` is the one place a recipe's shape and bounds are kept."""
import html, json, re, unicodedata

NAME, SERVES, TIME, LINE, STEP = 120, 40, 40, 240, 1200     # the longest of each, in UTF-16 units, as a tablet counts
                                                            # (protocol/schemas/constants.json, recipe_*)
LINES, STEPS = 100, 80
BYTES = 56000                                               # of one recipe as JSON: it goes to a tablet as one line


class Unreadable(ValueError):
    """What was sent has no recipe in it this can take; the words are for the person."""


def size(text):
    return len(text.encode('utf-16-le', 'ignore')) // 2


def plain(text, most=None):
    """One line of text as a person reads it."""
    if not isinstance(text, str):
        return ''
    text = re.sub(r'<[^<>]{0,2000}>', ' ', html.unescape(html.unescape(text)))
    text = ''.join(' ' if c.isspace() else c for c in unicodedata.normalize('NFC', text) if c.isspace() or unicodedata.category(c)[0] != 'C')
    text = re.sub(r' +([,.;:)])', r'\1', re.sub(r' {2,}', ' ', text)).strip()
    if most is not None and size(text) > most:
        while size(text) > most - 1:
            text = text[:-1]
        text = text.rsplit(' ', 1)[0].rstrip(' ,;') + '…'
    return text


def cut(step):
    """A step too long for one card, in parts, between its sentences."""
    parts = ['']
    for sentence in re.split(r'(?<=[.!?]) +', step):
        if parts[-1] and size(parts[-1]) + 1 + size(sentence) > STEP:
            parts.append('')
        parts[-1] = (parts[-1] + ' ' + sentence).strip()
    return [plain(p, STEP) for p in parts if p]


def clean(recipe):
    """{name, serves, time, ingredients, steps}, bounded, or Unreadable."""
    if not isinstance(recipe, dict):
        raise Unreadable('That is not a recipe.')
    lines = lambda value: value if isinstance(value, list) else []
    out = {'name': plain(recipe.get('name'), NAME), 'serves': plain(recipe.get('serves'), SERVES), 'time': plain(recipe.get('time'), TIME),
           'ingredients': [x for x in (plain(i, LINE) for i in lines(recipe.get('ingredients'))) if x],
           'steps': [part for s in lines(recipe.get('steps')) if plain(s) for part in cut(plain(s))]}
    if not out['name']:
        raise Unreadable('The recipe needs a name.')
    if not out['ingredients'] and not out['steps']:
        raise Unreadable('There are no ingredients or steps in it.')
    if len(out['ingredients']) > LINES or len(out['steps']) > STEPS or len(json.dumps(out, ensure_ascii=False).encode()) > BYTES:
        raise Unreadable('That is too long for one recipe.')
    return out


# ---- schema.org ---------------------------------------------------------------------------------------------
def find(value, depth=0):
    """The first Recipe in a page's structured data."""
    if depth > 12:
        return None
    if isinstance(value, dict):
        kind = value.get('@type')
        if 'Recipe' in (kind if isinstance(kind, list) else [kind]) and (value.get('recipeIngredient') or value.get('ingredients') or value.get('recipeInstructions')):
            return value
        value = list(value.values())
    if isinstance(value, list):
        for part in value[:500]:
            if isinstance(part, (dict, list)):
                found = find(part, depth + 1)
                if found is not None:
                    return found
    return None


def duration(text):
    m = re.fullmatch(r'P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:[\d.]+S)?)?', text.strip()) if isinstance(text, str) else None
    if not m:
        return ''
    minutes = int(m[1] or 0) * 1440 + int(m[2] or 0) * 60 + int(m[3] or 0)
    hours, left = divmod(minutes, 60)
    return '' if not 0 < minutes < 14400 else ' '.join(p for p in ('%d hr' % hours if hours else '', '%d min' % left if left else '') if p)


def serves(value):
    values = [plain(str(v)) for v in (value if isinstance(value, list) else [value]) if isinstance(v, (str, int)) and not isinstance(v, bool)]
    best = max(values, key=len, default='')
    m = re.fullmatch(r'(?:serves|yield:?|makes)?\s*(\d+(?:\s*(?:-|–|to)\s*\d+)?)\s*(?:servings?|serving\(s\)|people|portions?)?', best, re.I)
    return 'Serves ' + m[1] if m else best


def lines_of(text):
    """The lines of a text that may carry the breaks of a page."""
    text = re.sub(r'(?i)<\s*(?:br|/p|/li|/div)\b[^<>]{0,200}>', '\n', html.unescape(text) if isinstance(text, str) else '')
    return [x for x in (plain(l) for l in re.split(r'[\r\n]+', text)) if x]


def steps_of(value, depth=0):
    if depth > 6:
        return []
    if isinstance(value, str):
        return [unnumbered(l) for l in lines_of(value)]
    if isinstance(value, list):
        return [s for part in value[:300] for s in steps_of(part, depth + 1)]
    if isinstance(value, dict):
        inner = value.get('itemListElement') or value.get('steps')
        if inner:
            steps = steps_of(inner, depth + 1)
            name = plain(value.get('name'))
            if steps and name and 'HowToSection' in str(value.get('@type')):
                steps[0] = name.rstrip(':') + ': ' + steps[0]
            return steps
        text = value.get('text') or value.get('description') or value.get('name')
        # One step of the page is one step here, whatever breaks it has inside.
        return [' '.join(lines_of(text))] if isinstance(text, str) and plain(text) else []
    return []


def from_schema(node):
    node = find(node)
    if node is None:
        raise Unreadable('That page has no recipe this can read.')
    lines = node.get('recipeIngredient') or node.get('ingredients') or []
    if isinstance(lines, str):
        lines = lines_of(lines)
    return clean({'name': node.get('name') if isinstance(node.get('name'), str) else node.get('headline'), 'serves': serves(node.get('recipeYield')),
                  'time': duration(node.get('totalTime')) or duration(node.get('cookTime')), 'ingredients': lines, 'steps': steps_of(node.get('recipeInstructions'))})


SCRIPT = re.compile(r'<script\b[^>]{0,500}application/ld\+json[^>]{0,500}>(.*?)</script', re.I | re.S)


def from_page(page):
    for block in SCRIPT.findall(page)[:60]:
        try:
            node = find(json.loads(block.strip(), strict=False))
        except (ValueError, RecursionError):
            continue
        if node is not None:
            return from_schema(node)
    raise Unreadable('That page has no recipe this can read. Open it and use the Send to kitchen button, or paste its text.')


# ---- plain text -----------------------------------------------------------------------------------------------
INGREDIENTS = re.compile(r'(?:the |recipe )?ingredients?(?: list)?\s*:?', re.I)
STEPS_HEAD = re.compile(r'(?:the )?(?:instructions?|directions?|methods?|steps|preparation|how to make(?: it)?|cooking instructions)\s*:?', re.I)
STOP = re.compile(r'(?:recipe |chef.?s |cook.?s )?(?:notes?|tips?|nutrition(?:al)?(?: facts| information)?|reviews?|comments?|equipment|video|storage|leave a (?:comment|reply)|related recipes|you (?:may|might) also like|did you make this.*)\s*:?', re.I)


def unnumbered(line):
    return re.sub(r'^(?:step\s*\d{1,2}\s*[:.)-]?|\d{1,2}\s*[.)](?=\s)|[-*•▢□☐✓·–]+)\s*', '', line, flags=re.I) or line


def from_text(text, title=''):
    """What stands under "Ingredients" and under "Directions" (or their like). Without both headings it is not guessed."""
    lines = [plain(l) for l in re.split(r'[\r\n]+', text) if plain(l)]
    part, before, found = None, [], {'ingredients': [], 'steps': []}
    for line in lines:
        if INGREDIENTS.fullmatch(line):
            if found['ingredients'] and found['steps']:
                break
            part, found['ingredients'] = 'ingredients', []      # a page's own menu names it first; the last one before the steps counts
        elif STEPS_HEAD.fullmatch(line) and found['ingredients']:
            part = 'steps'
        elif STOP.fullmatch(line) and found['steps']:
            break
        elif part is None:
            before.append(line)
        elif not re.fullmatch(r'(?:step\s*)?\d{1,2}[.)]?', line, re.I):         # a number that stands alone
            found[part].append(unnumbered(line))
    if not found['ingredients'] or not found['steps']:
        raise Unreadable('I could not tell the ingredients from the steps.')
    return clean({'name': plain(title) or (before[0] if before else ''), **found})
