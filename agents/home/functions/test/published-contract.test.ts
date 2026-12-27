// The deploy's check that the lens already serves our surfaces (scripts/check-published-contract.mjs).
import { describe, expect, it } from 'vitest';
import copy from './fixtures/contract.home.json';
import scan from '../../holonograph.surface-contract.json';

type Contract = { surfaces: Record<string, unknown>[]; routings: { surfaceId: string; lightSourceId: string }[] };
const load = async () => ((await import('../../scripts/check-published-contract.mjs' as string)) as { contractProblems: (p: Contract, c: Contract) => string[] }).contractProblems;
const published = (change: (c: Contract) => void): Contract => { const c = structuredClone(copy) as unknown as Contract; change(c); return c; };
const [SUBJECT, JUDGE] = copy.surfaces.map((s) => s.id);

describe('the published contract check', () => {
  it('passes the contract it was copied from, in any order, reworded, beside other agents', async () => {
    const problems = await load();
    expect(problems(published((c) => { c.surfaces.reverse(); c.surfaces[0]!.description = 'x'; c.surfaces.push({ id: 'other.x-v1', dimensions: [] }); }), copy as unknown as Contract)).toEqual([]);
  });

  it('names what is missing, retired, changed or routed elsewhere', async () => {
    const problems = await load();
    const of = (change: (c: Contract) => void) => problems(published(change), copy as unknown as Contract);
    expect(of((c) => { c.surfaces = []; c.routings = []; })).toHaveLength(4);
    expect(of((c) => { c.surfaces[0]!.status = 'deprecated'; })).toEqual([`${SUBJECT}: deprecated, not active`]);
    expect(of((c) => { (c.surfaces[1]!.dimensions as { passThreshold: number }[])[0]!.passThreshold = 5; })).toEqual([`${JUDGE}: its dimensions or columns differ from our copy`]);
    const [first] = copy.routings;
    expect(of((c) => { c.routings[0]!.lightSourceId = 'm'; })).toEqual([`${first!.surfaceId}: routed to m, not ${first!.lightSourceId}`]);
    expect(of((c) => { c.routings.shift(); })).toEqual([`${first!.surfaceId}: routed to nothing, not ${first!.lightSourceId}`]);
  });

  it('covers the same surfaces the seam scan declares', () => { expect(scan.declaredSurfaces).toEqual(copy.surfaces.map((s) => s.id)); });
});
