import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isApparatusReservedColumnId, parseSurfaceContract } from '@holonograph/types-public';

const template = JSON.parse(readFileSync(process.env.APERTURE_CONTRACT_TEMPLATE || resolve(__dirname, 'fixtures', 'life-contract.json'), 'utf8')) as { surfaces: { id: string; substrateColumns?: { id: string }[] }[] };

describe('the contract template, as the lens reads it', () => {
  it("passes the lens's own parser", () => {
    expect(() => parseSurfaceContract(template)).not.toThrow();
  });

  it('declares no column in a namespace the lens reserves (judge.*, lens.*)', () => {
    const reserved = template.surfaces.flatMap((s) => (s.substrateColumns ?? []).filter((c) => isApparatusReservedColumnId(c.id)).map((c) => `${s.id}: ${c.id}`));
    expect(reserved).toEqual([]);
  });
  it('every judged dimension of every live producer declares its pass threshold', () => {
    const missing = (template.surfaces as any[])
      .filter((s) => s.role !== 'judge' && s.status !== 'deprecated')
      .flatMap((s) => (s.dimensions ?? [])
        .filter((d: any) => (d.scoring === 'llm-judge' || d.judgeSurfaceId) && typeof d.passThreshold !== 'number')
        .map((d: any) => `${s.id}: ${d.id}`));
    expect(missing).toEqual([]);
  });
});
