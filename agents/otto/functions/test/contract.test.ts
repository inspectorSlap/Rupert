/**
 * Otto's call sites against the shared contract. A surface with no routing gets 404 NO_ROUTING on one path and
 * the lens default model on another, and neither shows up until a skin fails. The surfaces come from
 * scanning the source, so a new call can't skip this test by not being listed in it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SKIN_JUDGE_DIMENSION, SKIN_JUDGE_SURFACE } from '../src/judges/plan';
import { JUDGE_MODEL_ANTHROPIC } from '../src/judges/skin-judge';
import { anthropicModelToCanonical } from '../src/swarm/lens-call';

const SRC = join(__dirname, '../src');
const template = JSON.parse(readFileSync(join(__dirname, '../../../aperture/contract.template.json'), 'utf8')) as any;
const mine = (id: string) => id.startsWith('otto.');
const contract = {
  surfaces: template.surfaces.filter((s: any) => mine(s.id)) as any[],
  routings: template.routings.filter((r: any) => mine(r.surfaceId)) as { surfaceId: string; lightSourceId: string }[],
};
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
});
const source = walk(SRC).map((p) => ({ path: p, text: readFileSync(p, 'utf8') }));

/** Every `lensCall("surface", { ... model: "x" ... })` in the source. */
const calls = source.flatMap(({ text }) => [...text.matchAll(/\blensCall\(\s*["']([^"']+)["'],\s*\{([\s\S]*?)\n\s*\}\s*(?:,\s*\w+\s*)?\);/g)].map((m) => ({
  surfaceId: m[1],
  model: /\bmodel:\s*["']([^"']+)["']/.exec(m[2])?.[1],
  pinned: /\bpinModel:\s*true/.test(m[2]),
})));
const allCallSites = source.flatMap(({ text }) => [...text.matchAll(/(?<!function )\blensCall\(/g)]).length;

const routing = (id: string) => contract.routings.filter((r) => r.surfaceId === id);
const surface = (id: string) => contract.surfaces.find((s) => s.id === id);

describe('the scan', () => {
  it('finds every call: a surface passed in a variable would dodge these tests', () => {
    expect(calls.map((c) => c.surfaceId).sort()).toEqual(['otto.riddle-check-v1', 'otto.skin-compose-v1']);
    expect(calls).toHaveLength(allCallSites);
  });
});

describe('routing', () => {
  it.each(calls.map((c) => [c.surfaceId, c] as const))('%s has one routing, on the model the call names', (_id, call) => {
    expect(call.model).toBeTruthy();
    expect(call.pinned).toBe(false);
    expect(routing(call.surfaceId).map((r) => r.lightSourceId)).toEqual([anthropicModelToCanonical(call.model!)]);
  });

  it('the judge surface has one routing, on the model the judge names', () => {
    expect(routing(SKIN_JUDGE_SURFACE).map((r) => r.lightSourceId)).toEqual([anthropicModelToCanonical(JUDGE_MODEL_ANTHROPIC)]);
  });

  it('every surface the contract gives Otto is one Otto calls, and the other way round', () => {
    const called = [...calls.map((c) => c.surfaceId), SKIN_JUDGE_SURFACE].sort();
    expect(contract.surfaces.map((s) => s.id).sort()).toEqual(called);
    expect(contract.routings.map((r) => r.surfaceId).sort()).toEqual(called);
  });

  it('the seam contract declares the producers, for the scanner', () => {
    const seam = JSON.parse(readFileSync(join(__dirname, '../../holonograph.surface-contract.json'), 'utf8'));
    expect(seam.declaredSurfaces.sort()).toEqual(calls.map((c) => c.surfaceId).sort());
    expect(seam.llmCallees).toEqual(['lensCall']);
  });
});

describe('the judged dimension', () => {
  it('names the judge surface the code writes to, and stays pending only as long as the contract allows', () => {
    const producer = surface('otto.skin-compose-v1')!;
    expect(producer.dimensions.find((d: any) => d.id === SKIN_JUDGE_DIMENSION)?.judgeSurfaceId).toBe(SKIN_JUDGE_SURFACE);
    expect(producer.judgePendingStalenessMs).toBeGreaterThan(0);
  });

  it('is declared on the judge surface too, without pointing further', () => {
    const judge = surface(SKIN_JUDGE_SURFACE)!;
    expect(judge.role).toBe('judge');
    expect(judge.dimensions.find((d: any) => d.id === SKIN_JUDGE_DIMENSION)).toMatchObject({ id: SKIN_JUDGE_DIMENSION });
    expect(judge.dimensions.find((d: any) => d.id === SKIN_JUDGE_DIMENSION)).not.toHaveProperty('judgeSurfaceId');
  });

  it('follows the surface id schema: a second dot means judge', () => {
    expect(SKIN_JUDGE_SURFACE).toMatch(/^otto\.[a-z-]+\.[a-z-]+-v\d+$/);
    for (const c of calls) expect(c.surfaceId).toMatch(/^otto\.[a-z-]+-v\d+$/);
  });
});
