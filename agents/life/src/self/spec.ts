// The feature notes' format: one parser, one exact lookup. No model takes part. Nothing matching returns the topics, never a guess.
//
//   <!-- spec id=morning-card aliases="morning brief|the brief" -->
//   ### The morning card
//   - **Does:** …
//   - **Code:** `agents/life/src/miner/pipeline.ts`, …
//   - **Does not:** …
//   <!-- /spec -->

/** The fields a spec block may have, in the order they must appear. Any other label is an error. */
export const SPEC_FIELDS = [
  'Does', 'Triggers', 'Inputs', 'Outputs', 'Code', 'Surfaces', 'Chat tools', 'Messages',
  'Settings', 'Data', 'Depends on', 'Limits', 'Does not',
] as const;
export type SpecField = (typeof SPEC_FIELDS)[number];

/** Every block must say what it does, where it lives in code, and what it does NOT do. */
export const REQUIRED_FIELDS: readonly SpecField[] = ['Does', 'Code', 'Does not'];

export interface SpecBlock {
  agent: string;
  id: string;
  aliases: string[];
  title: string;
  fields: Partial<Record<SpecField, string>>;
  /** The block exactly as written in the doc, markers excluded. This is what the tool returns. */
  text: string;
  /** 1-based line of the opening marker. */
  line: number;
}

export interface SpecError { line: number; message: string }

export interface ParsedSpecs { blocks: SpecBlock[]; errors: SpecError[] }

const OPEN = /^<!--\s*spec\s+(.*?)\s*-->\s*$/;
const CLOSE = /^<!--\s*\/spec\s*-->\s*$/;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIELD = /^- \*\*([^*]+):\*\*\s?(.*)$/;

/** The fixed normalisation a query and every id/alias go through before an exact comparison. */
export function normalizeTopic(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/\s+/g, ' ');
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(\w+)=(?:"([^"]*)"|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out[m[1]!] = m[2] ?? m[3] ?? '';
  return out;
}

/** Parse every topic in one agent's feature notes. Errors are collected, never thrown. */
export function parseSpecs(md: string, agent: string): ParsedSpecs {
  const lines = md.split('\n');
  const blocks: SpecBlock[] = [];
  const errors: SpecError[] = [];
  const seen = new Map<string, string>(); // normalised id/alias → block id
  // Markers inside a fenced code block are an example, not a topic.
  let fenced = false;
  const inFence = lines.map((l) => { if (/^\s*```/.test(l)) { fenced = !fenced; return true; } return fenced; });

  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    const open = OPEN.exec(lines[i]!);
    if (!open) {
      if (CLOSE.test(lines[i]!)) errors.push({ line: i + 1, message: 'a /spec marker with no open spec' });
      continue;
    }
    const start = i;
    const a = attrs(open[1]!);
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (CLOSE.test(lines[j]!)) { end = j; break; }
      if (OPEN.test(lines[j]!)) break;
    }
    if (end < 0) { errors.push({ line: start + 1, message: `spec ${a.id ?? '?'} has no closing <!-- /spec -->` }); continue; }
    i = end;

    const id = a.id ?? '';
    if (!ID.test(id)) { errors.push({ line: start + 1, message: `spec id "${id}" must be lowercase words joined by hyphens` }); continue; }
    const aliases = (a.aliases ?? '').split('|').map((x) => x.trim()).filter(Boolean);
    const body = lines.slice(start + 1, end);

    // Title: the first non-empty line, a ### heading.
    const titleAt = body.findIndex((l) => l.trim() !== '');
    const title = titleAt >= 0 ? /^###\s+(.+)$/.exec(body[titleAt]!)?.[1]?.trim() : undefined;
    if (!title) { errors.push({ line: start + 2, message: `spec ${id}: the first line must be a ### heading` }); continue; }

    // Fields: "- **Label:** text", each followed by indented continuation lines; nothing else.
    const fields: Partial<Record<SpecField, string>> = {};
    let current: SpecField | null = null;
    let lastOrder = -1;
    let bad = false;
    for (let k = titleAt + 1; k < body.length; k++) {
      const l = body[k]!;
      const lineNo = start + 2 + k;
      if (l.trim() === '') continue;
      const f = FIELD.exec(l);
      if (f) {
        const label = f[1]!.trim() as SpecField;
        const order = SPEC_FIELDS.indexOf(label);
        if (order < 0) { errors.push({ line: lineNo, message: `spec ${id}: unknown field "${label}" (allowed: ${SPEC_FIELDS.join(', ')})` }); bad = true; break; }
        if (fields[label] !== undefined) { errors.push({ line: lineNo, message: `spec ${id}: field "${label}" appears twice` }); bad = true; break; }
        if (order < lastOrder) { errors.push({ line: lineNo, message: `spec ${id}: field "${label}" is out of order (order: ${SPEC_FIELDS.join(', ')})` }); bad = true; break; }
        lastOrder = order;
        current = label;
        fields[label] = f[2]!.trim();
        continue;
      }
      if (current && /^\s{2,}\S/.test(l)) { fields[current] = `${fields[current]}\n${l.trimEnd()}`.trim(); continue; }
      errors.push({ line: lineNo, message: `spec ${id}: only "- **Field:** …" lines and indented continuations belong in a spec block` });
      bad = true;
      break;
    }
    if (bad) continue;
    const missing = REQUIRED_FIELDS.filter((r) => !fields[r]);
    if (missing.length) { errors.push({ line: start + 1, message: `spec ${id}: missing ${missing.join(', ')}` }); continue; }

    let dup = false;
    for (const key of [id, ...aliases]) {
      const n = normalizeTopic(key);
      if (!n) continue;
      const owner = seen.get(n);
      if (owner && owner !== id) { errors.push({ line: start + 1, message: `"${key}" is used by both ${owner} and ${id}: a topic must lead to one spec` }); dup = true; }
      else if (owner === id && key !== id) { /* an alias equal to its own id is harmless */ }
      else seen.set(n, id);
    }
    if (dup) continue;

    blocks.push({ agent, id, aliases, title, fields, text: body.join('\n').trim(), line: start + 1 });
  }
  return { blocks, errors };
}

export interface LookupResult {
  /** Exact matches, at most one per agent (aliases are unique within an agent). */
  matches: SpecBlock[];
  /** When nothing matches: every topic, so the caller can pick a real one. Empty when something matched. */
  topics: { agent: string; id: string; title: string; aliases: string[] }[];
}

/** The deterministic lookup: exact match on id or alias after normalizeTopic, across the given agents. */
export function lookupSpec(blocks: SpecBlock[], query: string): LookupResult {
  const q = normalizeTopic(query);
  const matches = q ? blocks.filter((b) => [b.id, ...b.aliases].some((k) => normalizeTopic(k) === q)) : [];
  return {
    matches,
    topics: matches.length ? [] : blocks.map((b) => ({ agent: b.agent, id: b.id, title: b.title, aliases: b.aliases })),
  };
}
