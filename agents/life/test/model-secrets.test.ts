/**
 * Every cloud function whose code reaches a model call binds the model's keys.
 *
 * Without them the call fails, and every unit test replaces the model, so nothing else catches it. For each exported
 * function, follow what its handler uses (imports, and the file's own helpers it calls) through the import graph; if
 * that reaches a model call, its options must bind ALL_SECRETS. Reach is by import, so it can say too much: binding a
 * secret a function never reads costs nothing.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.join(__dirname, '../src');
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []);
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const tree = new Map(walk(SRC).map((f) => [path.relative(SRC, f), stripComments(fs.readFileSync(f, 'utf8'))]));

const resolve = (from: string, spec: string): string | null =>
  ['.ts', '/index.ts'].map((ext) => path.normalize(path.join(path.dirname(from), spec + ext))).find((p) => tree.has(p)) ?? null;
const importsOf = (file: string): string[] =>
  [...tree.get(file)!.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s*'(\.[^']+)'|import\('(\.[^']+)'\)/g)]
    .map((m) => resolve(file, (m[1] ?? m[2])!)).filter((f): f is string => !!f);

/** The import path from a file to one that calls a model, or null. */
const callsModel = (f: string) => /\b(lensCall|openJudgeClient)\(/.test(tree.get(f)!) || f === 'judges/worker.ts';
function modelPath(file: string, seen = new Set<string>()): string[] | null {
  if (seen.has(file)) return null;
  seen.add(file);
  if (callsModel(file)) return [file];
  for (const next of importsOf(file)) {
    const found = modelPath(next, seen);
    if (found) return [file, ...found];
  }
  return null;
}

interface Fn { file: string; name: string; options: string; reaches: string | null }

/** Each `export const X = onY(` in a file: its options, and how its handler reaches a model, if it does. */
function functionsIn(file: string, text = tree.get(file)!): Fn[] {
  const imported = new Map<string, string>();
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    for (const part of m[1]!.split(',').map((p) => p.trim()).filter((p) => p && !p.startsWith('type '))) {
      imported.set(part.split(/\s+as\s+/).pop()!, m[2]!);
    }
  }
  const locals = new Map<string, string>();
  for (const m of text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=/gm)) {
    const rest = text.slice(m.index + 1);
    const next = rest.search(/^(?:export |async function |function |const )/m);
    locals.set((m[1] ?? m[2])!, text.slice(m.index, next < 0 ? undefined : m.index + 1 + next));
  }
  const starts = [...text.matchAll(/const (\w+)\s*=\s*(?:hasExchange \? )?(?:on[A-Z]\w*|scheduledJob)\(/g)];
  return starts.map((m, i) => {
    const block = text.slice(m.index, starts[i + 1]?.index);
    const handlerAt = block.search(/\basync\b|\(\s*\w*\s*\)\s*=>/);
    const options = block.slice(0, handlerAt < 0 ? 600 : handlerAt);
    let body = block;
    const used = new Set([m[1]!]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [name, code] of locals) {
        if (!used.has(name) && new RegExp(`\\b${name}\\b`).test(body)) { used.add(name); body += code; grew = true; }
      }
    }
    let reaches: string | null = null;
    for (const id of new Set(body.match(/\b[A-Za-z_$][\w$]*\b/g) ?? [])) {
      const target = imported.has(id) ? resolve(file, imported.get(id)!) : null;
      const found = target ? modelPath(target) : null;
      if (found) { reaches = `${id} -> ${found.join(' -> ')}`; break; }
    }
    return { file, name: m[1]!, options, reaches };
  });
}

const functions = [...tree.keys()].filter((f) => /const \w+\s*=\s*(?:hasExchange \? )?(?:on[A-Z]\w*|scheduledJob)\(/.test(tree.get(f)!)).flatMap((f) => functionsIn(f));
/** Functions that import a file that calls a model, but use only a part of it that doesn't. */
const NO_CALL: Record<string, string> = {
  getBrainInsights: 'names the scheduled tick to read when it last ran; it never runs it',
  completeSync: "stores the phone's report; health/sync.ts also holds the full refresh, which can ask a model",
};
const unbound = (fns: Fn[]) => fns.filter((f) => f.reaches && !(f.name in NO_CALL) && !/ALL_SECRETS/.test(f.options)).map((f) => `${f.file} ${f.name}: ${f.reaches}`);

describe('every function that reaches a model binds its keys', () => {
  it('finds the functions', () => {
    expect(functions.length).toBeGreaterThan(50);
    expect(functions.find((f) => f.name === 'chatWithRupert')?.reaches).toMatch(/chat\/rupert\.ts/);
  });

  it('none is missing them', () => expect(unbound(functions)).toEqual([]));

  it('flags one that is', () => {
    const planted = functionsIn('index.ts', `${tree.get('index.ts')!}\nexport const planted = onCall(\n  { secrets: [] },\n  async () => runBrainTick(),\n);\n`);
    expect(unbound(planted).some((l) => l.startsWith('index.ts planted:'))).toBe(true);
  });
});
