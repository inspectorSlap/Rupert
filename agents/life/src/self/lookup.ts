// self_spec: what Rupert reads before he says what he can or can't do. The notes ship with the release, so they
// describe the code that is running. An installation that keeps its own model of itself binds its own lookup.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { settings } from '../profile/settings';
import { lookupSpec, normalizeTopic, parseSpecs, type SpecBlock } from './spec';

export const SELF_AGENTS = ['life', 'pm', 'home', 'otto', 'exchange'] as const;

export interface SelfAnswer {
  agent: string; id: string; title: string; spec: string;
  /** Topics of the same agent whose "Depends on" names this one. */
  usedBy: { id: string; title: string }[];
}
export interface SelfSpecResult {
  matches: SelfAnswer[];
  /** No match: every topic, by agent, to pick from. Empty when something matched. */
  topics: { agent: string; id: string; title: string; aliases: string[] }[];
  /** Notes that couldn't be read in full: that part is incomplete. */
  problems: string[];
}

type Read = (agent: string) => string;
const named = (notes: string): string => notes.replace(/{{operator}}/g, () => settings.operatorName).replace(/{{child}}/g, () => settings.childName);
/** What the add-on's own notes say. Its features are Life's, so they are read with his. */
let added = '';
const shipped: Read = agent => named(readFileSync(join(__dirname, 'features', `${agent}.md`), 'utf8') + (agent === 'life' ? added : ''));

/**
 * Adds an add-on's notes.md to the shipped notes. One that can't be read, or that takes a name a shipped topic has, stops
 * the start: Rupert would otherwise say he can't do what the add-on does.
 */
export function addNotes(notes: string): () => void {
  const { blocks, errors } = parseSpecs(notes, 'life');
  if (errors.length) throw new Error(`The add-on's notes.md, line ${errors[0]!.line}: ${errors[0]!.message}`);
  if (!blocks.length) throw new Error("The add-on's notes.md has no topic in it");
  const taken = new Set(parseSpecs(shipped('life'), 'life').blocks.flatMap(b => [b.id, ...b.aliases].map(normalizeTopic)));
  const clash = blocks.flatMap(b => [b.id, ...b.aliases]).find(name => taken.has(normalizeTopic(name)));
  if (clash) throw new Error(`The add-on's notes.md: Rupert already has a topic called "${clash}". Pick another name`);
  const before = added;
  added = `${before}\n${notes}`;
  return () => { added = before; };
}

const dependsOn = (b: SpecBlock): string[] => (b.fields['Depends on'] ?? '').toLowerCase().split(/[^a-z0-9:-]+/).filter(Boolean);

export async function lookUpFeature(topic: string, agent?: string, read: Read = shipped): Promise<SelfSpecResult> {
  const agents = SELF_AGENTS.filter(a => !agent || a === agent);
  const problems: string[] = agents.length ? [] : [`no agent "${agent}" (agents: ${SELF_AGENTS.join(', ')})`];
  const all = agents.flatMap(a => {
    try {
      const { blocks, errors } = parseSpecs(read(a), a);
      if (errors.length) problems.push(`${a}: ${errors.length} topic(s) can't be read (first: line ${errors[0]!.line}: ${errors[0]!.message})`);
      return blocks;
    } catch (e: any) {
      problems.push(`${a}: its notes can't be read (${e?.message ?? e})`);
      return [];
    }
  });
  const r = lookupSpec(all, topic);
  return {
    matches: r.matches.map(b => ({
      agent: b.agent, id: b.id, title: b.title, spec: b.text,
      usedBy: all.filter(o => o.agent === b.agent && o.id !== b.id && dependsOn(o).includes(b.id)).map(o => ({ id: o.id, title: o.title })),
    })),
    topics: r.topics,
    problems,
  };
}

export type SelfLookup = (topic: string, agent?: string) => Promise<unknown>;
let lookup: SelfLookup = lookUpFeature;

/** An installation's own lookup, in place of the shipped notes. Reword the tool to match with a chat extension's `reviseTool`. */
export function bindSelfLookup(own: SelfLookup): () => void {
  lookup = own;
  return () => { if (lookup === own) lookup = lookUpFeature; };
}

export const selfSpec: SelfLookup = (topic, agent) => lookup(topic, agent);
