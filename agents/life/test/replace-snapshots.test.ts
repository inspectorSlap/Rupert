// A map that is the latest state of something is replaced whole, never deep-merged. The merge kept an
// earlier write's keys: the bridge's diagnostics held an old step error, the device location an old arrival that
// chat and the brief read, a recovered script its last error. These hold the rule and each place it applies.
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { replacing } from '../src/firestore/replace';

describe('replacing()', () => {
  it('names each top-level field written, so each is replaced whole and every other field is kept', () => {
    expect(replacing({ location: { lat: 1 }, updatedAt: 'x' })).toEqual({ mergeFields: ['location', 'updatedAt'] });
  });
  it('refuses a dotted key, which Firestore would read as a path into a map', () => {
    expect(() => replacing({ 'a.b': 1 })).toThrow(/field path/);
  });
});

describe('the latest-state maps are written with replacing()', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
  const cases: [string, RegExp][] = [
    ['ingest/bridge.ts', /set\(deviceUpdate, replacing\(deviceUpdate\)\)/],            // lastDiagnostics
    ['ingest/location.ts', /set\(devLoc, replacing\(devLoc\)\)/],                        // devices/primary.location
    ['signals/processor.ts', /set\(failed, replacing\(failed\)\)/],                      // scripts/{id}.health
    ['signals/processor.ts', /set\(recovered, replacing\(recovered\)\)/],
    ['health/sync.ts', /set\(refreshed, replacing\(refreshed\)\)/],                      // lastDataRefreshResult
  ];
  it.each(cases)('%s', (file, re) => expect(src(file)).toMatch(re));
});

describe('in the store', () => {
  it('a replaced map keeps none of its earlier keys; the fields not written are kept', async () => {
    const { makeFakeFirestore } = await import('./helpers/fake-firestore');
    const { db } = makeFakeFirestore() as any;
    const ref = db.collection('devices').doc('primary');
    await ref.set({ fcmToken: 't', location: { lat: 1, stopId: 'old', arrivedAt: '2026-05-21' } });
    const next = { location: { lat: 2, status: 'stationary' } };
    await ref.set(next, replacing(next));
    expect((await ref.get()).data()).toEqual({ fcmToken: 't', location: { lat: 2, status: 'stationary' } });
  });
});
