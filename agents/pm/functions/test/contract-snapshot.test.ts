import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { SNAPSHOT_PATH, pmContract, pmSlice } from './helpers/contract';

const LIFE_TEMPLATE = process.env['LIFE_CONTRACT'];

describe.skipIf(!LIFE_TEMPLATE || !existsSync(LIFE_TEMPLATE))('the snapshot of PM\'s slice of Life\'s contract', () => {
  it('matches Life\'s template', () => {
    const live = pmSlice(JSON.parse(readFileSync(LIFE_TEMPLATE as string, 'utf8')));
    if (process.env['UPDATE_PM_CONTRACT']) writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(live, null, 2)}\n`);
    expect(pmContract()).toEqual(live);
  });
});

describe('the snapshot itself', () => {
  it('holds PM\'s surfaces and routings, not an empty slice', () => {
    const c = pmContract();
    expect(c.surfaces.length).toBeGreaterThanOrEqual(19);
    expect(c.routings.length).toBeGreaterThanOrEqual(19);
    expect(c.surfaces.every((s) => s.id.startsWith('pm.'))).toBe(true);
  });
});
