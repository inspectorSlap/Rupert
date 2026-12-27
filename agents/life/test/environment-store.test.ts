import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';

const sets: Array<{ path: string; data: any; opts: any }> = [];
vi.mock('../src/firestore/admin', () => ({
  db: {
    batch: () => ({ set: (ref: any, data: any, opts?: any) => sets.push({ path: ref.path, data, opts }), commit: async () => {} }),
    collection: (c: string) => ({ doc: (id?: string) => ({ path: `${c}/${id ?? 'auto'}` }) }),
  },
}));
vi.mock('../src/signals/outputs', () => ({ publishSignalOutput: vi.fn(async () => {}), patchDisplayReading: vi.fn(async () => {}) }));
vi.mock('../src/signals/derive/environment', () => ({ deriveReading: vi.fn(() => null) }));

import { storeEnvironmentReadings, STATE_FIELDS } from '../src/ingest/environment-store';

function apply(prev: any, data: any, opts: any): any {
  if (opts?.mergeFields) { const out = { ...prev }; for (const f of opts.mergeFields) out[f] = data[f]; return out; }
  const deep = (a: any, b: any): any => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)
    ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, k in b ? deep(a[k], b[k]) : a[k]])) : b);
  return opts?.merge ? deep(prev, data) : data;
}

describe('adapterState.lastReading is replaced whole on every store', () => {
  it('a new reading without alerts clears the old reading\'s alerts (the 10-16 watch), and lastPoll survives', async () => {
    const before = { adapterId: 'openweather', lastPoll: { at: 'x', everyMin: 60 },
      lastReading: { value: 70, metadata: { description: 'storms', alerts: [{ event: 'Severe Thunderstorm Watch', end: 1792202400 }] } } };
    sets.length = 0;
    await storeEnvironmentReadings([{ adapterId: 'openweather', timestamp: new Date('2026-10-30T14:59:00Z'), value: 64, unit: '°F', label: 'clear', metadata: { description: 'clear sky' } } as any]);
    const st = sets.find(s => s.path === 'adapterState/openweather')!;
    expect(st.opts).toEqual({ mergeFields: STATE_FIELDS });
    const after = apply(before, st.data, st.opts);
    expect(after.lastReading.metadata.alerts).toBeUndefined();
    expect(after.lastReading.metadata.description).toBe('clear sky');
    expect(after.lastPoll).toEqual(before.lastPoll);
  });
  it('the old `merge: true` would have kept the ghost alert (why this test exists)', () => {
    const ghost = apply({ lastReading: { metadata: { alerts: [{ event: 'Severe Thunderstorm Watch' }] } } }, { lastReading: { metadata: { description: 'clear' } } }, { merge: true });
    expect(ghost.lastReading.metadata.alerts).toHaveLength(1);
  });
});
