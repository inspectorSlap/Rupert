import './fixtures/profile';
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isApparatusReservedColumnId, parseSurfaceContract } from '@holonograph/types-public';
import { judgesFor } from '../src/judges/registry';

const agents = resolve(__dirname, '../..');
const contract = JSON.parse(readFileSync(join(agents, 'aperture/contract.template.json'), 'utf8')) as any;
const surface = (id: string) => contract.surfaces.find((s: any) => s.id === id);

function sources(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.ts') && f.name !== 'intent-map.ts')
    .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n');
}
const code = ['life/src', 'pm/functions/src', 'home/functions/src', 'otto/functions/src'].map((d) => sources(join(agents, d))).join('\n');

// A label on stored place answers. No model is called.
const NOT_A_CALL = 'life.location-place-identity-v1';

describe('the contract that ships with Rupert', () => {
  it("passes the lens's own parser and uses no reserved column", () => {
    expect(() => parseSurfaceContract(contract)).not.toThrow();
    expect(contract.surfaces.flatMap((s: any) => s.substrateColumns).filter((c: any) => isApparatusReservedColumnId(c.id))).toEqual([]);
  });

  it('declares nothing Holonoport refuses', () => {
    for (const s of contract.surfaces) expect(s).not.toHaveProperty('trajectoryPolicy');
    expect(contract).not.toHaveProperty('systemSurfaces');
  });

  it('names every surface the agents call, and nothing they do not', () => {
    const called = [...new Set([...code.matchAll(/['"`]((?:life|pm|home|otto)\.[a-z0-9.-]+-v\d+)['"`]/g)].map((m) => m[1]))].sort();
    expect(contract.surfaces.map((s: any) => s.id).sort()).toEqual(called.filter((id) => id !== NOT_A_CALL));
  });

  it('routes every surface to a model, with no key name', () => {
    expect(contract.routings.map((r: any) => r.surfaceId).sort()).toEqual(contract.surfaces.map((s: any) => s.id).sort());
    for (const r of contract.routings) expect(r.lightSourceId).toMatch(/^anthropic\/claude-(opus|sonnet|haiku)\/[\d-]+$/);
    for (const r of contract.routings) expect(contract.pricing).toHaveProperty([r.lightSourceId]);
  });

  it('gives each judged dimension a pass mark and its own judge surface', () => {
    const judges = contract.surfaces.filter((s: any) => s.role === 'judge').map((s: any) => s.id);
    const used: string[] = [];
    for (const s of contract.surfaces.filter((x: any) => x.role !== 'judge')) {
      for (const d of s.dimensions.filter((x: any) => x.scoring === 'llm-judge')) {
        expect(typeof d.passThreshold, `${s.id} ${d.id}`).toBe('number');
        expect(surface(d.judgeSurfaceId)?.dimensions.map((x: any) => x.id)).toContain(d.id);
        used.push(d.judgeSurfaceId);
      }
    }
    expect([...new Set(used)].sort()).toEqual(judges.sort());
  });

  it("declares each of Life's own judges", () => {
    for (const id of ['life.chat-response-v1', 'life.morning-brief-v3']) {
      for (const r of judgesFor(id)!.rubrics) {
        expect(surface(id).dimensions).toContainEqual(expect.objectContaining({ id: r.dimensionId, judgeSurfaceId: r.judgeSurfaceId }));
      }
    }
  });
});
