import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));

import { TOOLS, toolsFor } from '../src/chat/rupert';
import { SELF_AGENTS, bindSelfLookup, lookUpFeature, selfSpec } from '../src/self/lookup';
import { parseSpecs, type SpecBlock } from '../src/self/spec';

const ROOT = join(__dirname, '../../..');
const note = (id: string, title: string, extra = '', aliases = '') =>
  `<!-- spec id=${id} aliases="${aliases}" -->\n### ${title}\n- **Does:** ${title}.\n- **Code:** \`a.ts\`\n${extra}- **Does not:** anything else.\n<!-- /spec -->\n`;

describe('self_spec', () => {
  const notes: Record<string, string> = {
    life: note('places', 'Places', '', 'where I am') + note('card', 'The card', '- **Depends on:** places\n', 'morning brief'),
    pm: note('email', 'Email') + note('exchange', 'Its Exchange client'),
    home: note('groceries', 'Groceries'),
    otto: note('riddles', 'Riddles'),
    exchange: note('exchange', 'The Exchange'),
  };
  const read = (a: string) => notes[a]!;

  it('returns a topic word for word, by its id or an alias, with the topics that depend on it', async () => {
    const r = await lookUpFeature('Where I am', undefined, read);
    expect(r.matches).toEqual([{ agent: 'life', id: 'places', title: 'Places', spec: notes.life!.split('\n').slice(1, 5).join('\n'), usedBy: [{ id: 'card', title: 'The card' }] }]);
    expect((await lookUpFeature('the Morning Brief', undefined, read)).matches[0]!.id).toBe('card');
  });
  it('a topic two agents share returns both; naming an agent narrows it', async () => {
    expect((await lookUpFeature('exchange', undefined, read)).matches.map(m => m.agent)).toEqual(['pm', 'exchange']);
    expect((await lookUpFeature('exchange', 'pm', read)).matches.map(m => m.agent)).toEqual(['pm']);
  });
  it('no exact match returns the topics, never a guess', async () => {
    const r = await lookUpFeature('grocery', undefined, read);
    expect(r.matches).toEqual([]);
    expect(r.topics.map(t => t.id)).toEqual(['places', 'card', 'email', 'exchange', 'groceries', 'riddles', 'exchange']);
  });
  it('notes that are missing or malformed are named as a problem, and the rest still answers', async () => {
    const r = await lookUpFeature('groceries', undefined, a => { if (a === 'pm') throw Error('gone'); return a === 'life' ? '<!-- spec id=x -->\n### X\n<!-- /spec -->' : notes[a]!; });
    expect(r.matches).toHaveLength(1);
    expect(r.problems).toEqual([expect.stringContaining('life: 1 topic(s)'), expect.stringContaining("pm: its notes can't be read (gone)")]);
  });
  it('an installation can bind its own lookup, and unbinding restores the shipped notes', async () => {
    const undo = bindSelfLookup(async topic => ({ mine: topic }));
    expect(await selfSpec('x')).toEqual({ mine: 'x' });
    undo();
    expect(await selfSpec('chat', 'life')).toMatchObject({ matches: [{ id: 'chat' }] });
  });
  it('is offered in chat and on the read-only handoff turn', () => {
    expect(TOOLS.find(t => t.name === 'self_spec')!.input_schema.properties).toMatchObject({ agent: { enum: [...SELF_AGENTS] } });
    expect(toolsFor('director').map(t => t.name)).toContain('self_spec');
  });
});

describe('the shipped feature notes', () => {
  const blocks: SpecBlock[] = [];
  for (const agent of SELF_AGENTS) {
    const parsed = parseSpecs(readFileSync(join(__dirname, '../src/self/features', `${agent}.md`), 'utf8'), agent);
    blocks.push(...parsed.blocks);
    it(`${agent}: every topic can be read, and the first is the agent itself`, () => {
      expect(parsed.errors).toEqual([]);
      expect(parsed.blocks[0]!.id).toBe(agent);
    });
  }
  afterEach(() => vi.restoreAllMocks());
  it('every file they point at exists', () => {
    const gone = blocks.flatMap(b => [...b.fields.Code!.matchAll(/`([^`\s]+)`/g)].map(m => `${b.agent}/${b.id}: ${m[1]}`).filter(x => !existsSync(join(ROOT, x.split(': ')[1]!))));
    expect(gone).toEqual([]);
  });
  it('every "Depends on" names a topic of the same agent, or agent:topic', () => {
    const ids = new Set(blocks.flatMap(b => [`${b.agent}:${b.id}`]));
    const bad = blocks.flatMap(b => (b.fields['Depends on'] ?? '').split(',').map(x => x.trim()).filter(Boolean)
      .filter(x => !ids.has(x.includes(':') ? x : `${b.agent}:${x}`)).map(x => `${b.agent}/${b.id}: ${x}`));
    expect(bad).toEqual([]);
  });
  it('every chat tool and every kind of model call is in some topic', () => {
    const text = blocks.map(b => b.text).join('\n');
    const names = (n: string) => new RegExp(`(^|[^A-Za-z0-9_.-])${n.replace(/[.]/g, '\\.')}($|[^A-Za-z0-9_-])`).test(text);
    const surfaces = JSON.parse(readFileSync(join(ROOT, 'agents/aperture/contract.template.json'), 'utf8')).surfaces.map((s: any) => s.surfaceId ?? s.id);
    expect([...TOOLS.map(t => t.name), ...surfaces].filter(n => !names(n))).toEqual([]);
  });
});
