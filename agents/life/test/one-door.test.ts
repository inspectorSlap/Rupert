/**
 * ONE DOOR: one path for inbound data, one source for Rupert's analysis.
 * This test and doors 4 and 5 in eslint.config.mjs check the same rules independently, so disabling one doesn't open the door.
 *
 *   1. Every collection is declared + classified (firestore/collections.ts or signals/raw-collections.ts);
 *      no literal / aliased / path-string collection reference exists anywhere in src.
 *   2. Every collection the security rules expose (i.e. the PWA can read) is declared.
 *   3. Raw inbound archives are touched ONLY by the signal layer (signals/, ingest/, scripts/) —
 *      no import of raw-collections and no raw collection name as a string outside it.
 *   4. The signal layer is the three folders below. eslint.config.mjs is stricter: it names each file in them that needs raw data.
 *   5. Every inbound feed has an owning signal; every ingested field is owned by exactly one signal.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { COLLECTION_CLASS, SUB } from '../src/firestore/collections';
import { RAW_SOURCES, RAW_SUB } from '../src/signals/raw-collections';
import { SIGNALS, SIGNAL_IDS, signalForField, type SignalDef } from '../src/signals/registry';
import { ADAPTERS } from '../src/environment/adapters/registry';
import { mapUltrahumanDay } from '../src/ingest/ultrahuman';
import { DAILY_BOOKKEEPING_FIELDS } from '../src/signals/derive/health';
import { admin } from '../src/firestore/admin';

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);
const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/');
const FILES = walk(SRC).map(f => ({ file: rel(f), code: fs.readFileSync(f, 'utf8') }));

const SIGNAL_LAYER = /^src\/(signals|ingest|scripts)\//;
const REGISTRY_FILES = new Set(['src/firestore/collections.ts', 'src/signals/raw-collections.ts']);
const DECLARED = new Set([...Object.keys(COLLECTION_CLASS), ...Object.keys(RAW_SOURCES)]);
const RAW_NAMES = Object.keys(RAW_SOURCES);
/** Signal-layer internals: raw archives + raw readers + derivations + the output writer + the SignalValue mint. */
const INTERNAL = /from\s+['"](?:\.\.?\/)+(?:signals\/)?(?:raw-collections|raw-read|outputs|internal\/[\w-]+|derive\/[\w-]+)['"]/;
const importsRaw = (code: string) => INTERNAL.test(code);
const importsIngest = (code: string) => /from\s+['"](?:\.\.?\/)+ingest\/[\w-]+['"]/.test(code);
/** The composition roots that wire inbound routes/triggers (door 5's list in eslint.config.mjs, less the signal layer). */
const INBOUND_ROOTS = new Set(['src/index.ts', 'src/exchange/subscriber.ts', 'src/health/sync.ts', 'src/chat/rupert.ts']);
/** Strip comments so prose mentioning a collection doesn't count as a reference. */
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('ONE DOOR — the data door', () => {
  it('a collection is never named by a literal, alias, variable or path string', () => {
    const offenders: string[] = [];
    for (const { file, code } of FILES) {
      const c = stripComments(code);
      for (const m of c.matchAll(/\.collection\(\s*([^)]*)\)/g)) {
        if (!/^(COL|SUB|RAW|RAW_SUB)\.[A-Za-z_][A-Za-z0-9_]*$/.test(m[1].trim())) offenders.push(`${file}: .collection(${m[1]})`);
      }
      for (const m of c.matchAll(/\b(db|firestore\(\))\s*\.\s*(doc|collectionGroup)\(/g)) offenders.push(`${file}: ${m[0]}`);
    }
    expect(offenders).toEqual([]);
  });

  it('every registry name is unique across classes and well-formed', () => {
    const top = [...Object.keys(COLLECTION_CLASS), ...Object.keys(RAW_SOURCES)];
    expect(top.length).toBe(new Set(top).size);
    const subs = [...Object.values(SUB), ...Object.values(RAW_SUB)];
    expect(subs.length).toBe(new Set(subs).size);
  });

  it('every collection the security rules expose to the PWA is declared', () => {
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules.template'), 'utf8');
    const undeclared: string[] = [];
    // A rule that is closed to everyone exposes nothing: an installation's add-on keeps such collections, server only.
    const open = rules.split('\n').filter(l => !/allow read, write: if false;/.test(l)).join('\n');
    for (const m of open.matchAll(/match\s+\/([A-Za-z_][A-Za-z0-9_]*)\/\{/g)) {
      if (m[1] === 'databases') continue;
      if (!DECLARED.has(m[1])) undeclared.push(m[1]);
    }
    // Collections in the rules but not used by functions are still declared (the PWA reads them).
    expect(undeclared, 'declare these in collections.ts / raw-collections.ts').toEqual([]);
  });

  it('A9: the security rules give clients NO read of any raw collection — only signal outputs', () => {
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules.template'), 'utf8')
      .split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
    const exposed = [...rules.matchAll(/match\s+\/([A-Za-z_][A-Za-z0-9_]*)\//g)].map(m => m[1]);
    expect(exposed.filter(c => RAW_NAMES.includes(c)), 'raw collections must stay closed to clients').toEqual([]);
    expect(rules, 'a recursive wildcard would re-open raw subcollections').not.toMatch(/\{path=\*\*\}/);
    expect(exposed).toContain('signalOutputs');
  });

  it('A9: the PWA (hosting/) never names a raw collection', () => {
    const dir = path.join(ROOT, 'hosting');
    const files = [path.join(dir, 'app.js'), ...fs.readdirSync(path.join(dir, 'modules')).map(f => path.join(dir, 'modules', f))]
      .filter(f => f.endsWith('.js'));
    const hits: string[] = [];
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (const m of code.matchAll(/collection(?:Group)?\(\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/g)) {
        if (RAW_NAMES.includes(m[1]) || Object.values(RAW_SUB).includes(m[1] as any)) hits.push(`${path.basename(f)}: ${m[1]}`);
      }
    }
    expect(hits, 'read signalOutputs (readSignals / _sigRef) instead').toEqual([]);
  });

  it('ingest/ (the inbound door) is imported only by the signal layer and the inbound roots', () => {
    const leaks = FILES.filter(f => importsIngest(f.code) && !SIGNAL_LAYER.test(f.file) && !INBOUND_ROOTS.has(f.file)).map(f => f.file);
    expect(leaks).toEqual([]);
  });

  it('signal-layer internals (raw archives, raw readers, derive, outputs, mint) stay in the signal layer', () => {
    const leaks = FILES.filter(f => importsRaw(f.code) && !SIGNAL_LAYER.test(f.file)).map(f => f.file);
    expect(leaks, 'read the signal output (signals/reader.ts), not the raw archive').toEqual([]);
  });

  it('no raw collection name appears as a string outside the signal layer', () => {
    const hits: string[] = [];
    for (const { file, code } of FILES) {
      if (SIGNAL_LAYER.test(file) || REGISTRY_FILES.has(file)) continue;
      const c = stripComments(code);
      for (const n of RAW_NAMES) if (new RegExp(`['"\`]${n}['"\`/]`).test(c)) hits.push(`${file}: '${n}'`);
    }
    expect(hits).toEqual([]);
  });

  it('the device position is read only through the location signal (never devices/primary.location)', () => {
    const hits = FILES.filter(f => !SIGNAL_LAYER.test(f.file) && /COL\.devices/.test(f.code)
      && /\.data\(\)\??\.location|get\(['"]location['"]\)/.test(stripComments(f.code))).map(f => f.file);
    expect(hits, 'read SignalReader.current(\'location\')').toEqual([]);
  });

  it('research reads only signal outputs: the solar program correlates the Solar Storm signal, not feed values', () => {
    const programs = fs.readFileSync(path.join(SRC, 'research/programs.ts'), 'utf8');
    expect(programs).toContain("'solar-signal'");
    expect(programs).toMatch(/'solar\.bz-sustained\.firingMin'/);
    expect(/dataSources:\s*\[[^\]]*'noaa-(kp|bz)'/.test(programs), 'program still sources raw noaa-* adapters').toBe(false);
    for (const { file, code } of FILES.filter(f => f.file.startsWith('src/research/'))) {
      expect(/['"`]env\.(noaa-kp|noaa-bz|solar-wind)\./.test(code), `${file} uses a raw env.* predictor path`).toBe(false);
    }
  });
});

describe('ONE DOOR — every inbound feed has an owning signal', () => {
  it('every environment adapter declares a registered signal, and that signal lists it', () => {
    for (const a of ADAPTERS) {
      expect(SIGNAL_IDS, `adapter ${a.id}`).toContain(a.signal);
      expect((SIGNALS[a.signal] as SignalDef).adapters ?? [], `signal ${a.signal} must list adapter ${a.id}`).toContain(a.id);
    }
  });

  it('every adapter a signal lists is a real polled adapter', () => {
    const ids = new Set(ADAPTERS.map(a => a.id));
    for (const id of SIGNAL_IDS) for (const a of (SIGNALS[id] as SignalDef).adapters ?? []) expect(ids, `${id} lists ${a}`).toContain(a);
  });

  it('every dailyMetrics field the ingest writes is owned by exactly one signal', () => {
    const { dailyMetrics } = mapUltrahumanDay({}, '2026-10-10', admin.firestore.Timestamp.fromMillis(0));
    const TRANSIENT = new Set(['stepsAtMs']);   // stripped before the doc write
    const written = new Set([
      ...Object.keys(dailyMetrics).filter(k => !TRANSIENT.has(k)),
      'activeCalories', 'steps', 'restingHeartRate',        // the bridge's daily payload
      'stepsBySource', 'currentHrBySource',                 // freshest-wins arbitration maps
    ]);
    const bookkeeping = new Set<string>(DAILY_BOOKKEEPING_FIELDS);
    const unowned = [...written].filter(k => !bookkeeping.has(k) && !signalForField('dailyMetrics', k));
    expect(unowned, 'declare these fields on a signal in signals/registry.ts').toEqual([]);

    const owners = new Map<string, string[]>();
    for (const id of SIGNAL_IDS) for (const fld of (SIGNALS[id] as SignalDef).fields ?? []) owners.set(fld, [...(owners.get(fld) ?? []), id]);
    const shared = [...owners].filter(([, o]) => o.length > 1).map(([k, o]) => `${k}: ${o.join(',')}`);
    expect(shared, 'a field has exactly one owning signal').toEqual([]);
  });
});
