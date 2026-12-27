// Location switches. Each is checked at the one place its feature starts, and the web app and chat change them the same way.
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const store: Record<string, any> = {};
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: (id: string) => ({ get: async () => ({ data: () => store[id] }), set: async (v: any) => { store[id] = { ...(store[id] ?? {}), ...v }; } }) }) },
  admin: { firestore: { Timestamp: { now: () => ({ toDate: () => new Date(0) }) } } },
}));
import { getLocationSettings, setLocationSettings, LOCATION_SWITCHES } from '../src/location/settings';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('location switches', () => {
  it('default on, write only known true/false switches, say who changed them', async () => {
    const st = await getLocationSettings({ fresh: true });
    for (const k of LOCATION_SWITCHES) expect(st[k]).toBe(true);
    const after = await setLocationSettings({ weatherFollowsPhone: false }, 'pwa');
    expect(after.weatherFollowsPhone).toBe(false);
    expect(after.placesInBrief).toBe(true);
    expect(store.location.updatedBy).toBe('pwa');
    await expect(setLocationSettings({ nope: true }, 'chat')).rejects.toThrow(/unknown location setting/);
    await expect(setLocationSettings({ placesInBrief: 'no' }, 'chat')).rejects.toThrow(/true or false/);
  });
  it('each switch is enforced where its feature starts', () => {
    const ingest = src('src/ingest/location.ts');
    expect(ingest).toMatch(/if \(switches\.askToConfirmPlaces\) try \{\n\s+const opened = await openPlaceConfirmation/);
    expect(ingest).toMatch(/if \(switches\.rupertReviewsStops\) try \{\n\s+await writeQueueItem/);
    expect(src('src/environment/adapters/openweather.ts')).toMatch(/if \(followPhone\) try \{/);
    expect(src('src/miner/gather.ts')).toMatch(/\.placesInBrief \? SignalReader\.locationWindow\(/);
    // one home radius: the configured one decides home/away too
    expect(ingest).toMatch(/const atHome = distMeters <= cfg\.home_radius_m;/);
  });
  it('the web app and chat both control them', () => {
    expect(src('src/index.ts')).toMatch(/export const updateLocationSettings = onCall/);
    expect(src('src/chat/rupert.ts')).toMatch(/name: 'location_settings'/);
    expect(src('src/chat/rupert.ts')).toMatch(/case 'location_settings':/);
    expect(src('hosting/app.js')).toMatch(/httpsCallable\('updateLocationSettings'\)/);
  });
});
