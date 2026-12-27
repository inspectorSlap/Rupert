import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const contract = JSON.parse(fs.readFileSync(process.env.APERTURE_CONTRACT_TEMPLATE || path.join(__dirname, 'fixtures', 'life-contract.json'), 'utf8'));

describe('life.insight-miner-v1 theme columns', () => {
  const surface = contract.surfaces.find((s: any) => s.id === 'life.insight-miner-v1');
  const column = (id: string) => surface.substrateColumns.find((c: any) => c.id === id);
  it('declares grounding.theme as conditional', () => {
    expect(column('grounding.theme')?.emissionExpectation).toBe('conditional');
  });

  it('declares grounding.prior_finding_date as conditional', () => {
    expect(column('grounding.prior_finding_date')?.emissionExpectation).toBe('conditional');
  });

  it('declares grounding.lead as conditional', () => {
    expect(column('grounding.lead')?.emissionExpectation).toBe('conditional');
  });
});
