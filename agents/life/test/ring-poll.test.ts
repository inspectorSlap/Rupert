import './fixtures/profile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store: Record<string, Record<string, any>> = {};
const GONE = Symbol('gone');
vi.mock('firebase-admin/firestore', () => ({ Timestamp: { now: () => ({ toDate: () => new Date('2026-12-26T12:00:00Z') }) }, FieldValue: { delete: () => GONE } }));
vi.mock('../src/ingest/refresh', () => ({ refreshDay: vi.fn(async () => {}), DAILY_METRIC_SIGNALS: [] }));
vi.mock('../src/ingest/health-store', () => ({ recordSteps: vi.fn(), recordCurrentHr: vi.fn() }));
vi.mock('../src/environment/adapters/registry', () => ({ ADAPTERS: [] }));
vi.mock('../src/firestore/admin', () => ({
  admin: { firestore: { Timestamp: { now: () => ({}), fromMillis: (ms: number) => ms } } },
  db: {
    collection: (col: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: !!store[`${col}/${id}`], data: () => store[`${col}/${id}`], get: (f: string) => store[`${col}/${id}`]?.[f] }),
        set: async (v: any) => { store[`${col}/${id}`] = { ...store[`${col}/${id}`], ...v }; },
        update: async (v: any) => { for (const [k, x] of Object.entries(v)) if (x === GONE) delete store[`${col}/${id}`]![k]; },
      }),
      where: () => ({ limit: () => ({ get: async () => { const d = store['scripts/sleep-quality']; return { empty: !d, docs: d ? [{ data: () => d }] : [] }; } }) }),
    }),
  },
}));

import { pollRing } from '../src/ingest/ultrahuman';
import { feedComponent } from '../src/swarm/health-components';

const asked = vi.fn();
const answer = (status: number) => vi.stubGlobal('fetch', async (...a: unknown[]) => { asked(...a); return { ok: status === 200, status, json: async () => ({ data: { metric_data: [] } }) }; });
const phone = () => { store['scripts/sleep-quality'] = { config: { sleepSource: 'phone' } }; };
const poll = () => store['adapterState/ultrahuman']?.lastPoll;
const health = () => feedComponent({ adapterId: 'ultrahuman', ...poll(), at: '2026-12-26T12:00:00Z' }, Date.parse('2026-12-26T12:01:00Z'));

beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; asked.mockClear(); answer(200); vi.stubEnv('ULTRAHUMAN_API_KEY', 'invented'); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('the health page and the ring', () => {
  it('a ring that answers is fine, and so is a day it has nothing for yet', async () => {
    await pollRing(['2026-12-26'], { lightOnly: true });
    expect(health()).toMatchObject({ status: 'green', detail: 'Ultrahuman ring feed: last poll ok, 1m ago' });
    answer(404);
    await pollRing(['2026-12-26'], { lightOnly: true });
    expect(poll().status).toBe('ok');
  });
  it.each([['', 'red'], [undefined, 'red'], ['none', 'yellow']])('says there is no key when the ring is the sleep source (%s): %s', async (key, status) => {
    vi.stubEnv('ULTRAHUMAN_API_KEY', key);
    await pollRing(['2026-12-26']);
    expect(asked).not.toHaveBeenCalled();
    expect(health().status).toBe(status); // `none` was chosen, so it is something to settle and not an outage
    expect(health().detail).toContain('there is no Ultrahuman key');
  });
  it('says the key was refused, or what else the ring answered', async () => {
    answer(401);
    await pollRing(['2026-12-26']);
    expect(health()).toMatchObject({ status: 'red', detail: expect.stringContaining('refused the key (HTTP 401)') });
    answer(500);
    await pollRing(['2026-12-26']);
    expect(health().detail).toContain('Ultrahuman answered HTTP 500');
  });
  it('asks nothing and says nothing when the phone is the source and there is no key, even after a ring was used', async () => {
    await pollRing(['2026-12-26'], { lightOnly: true });
    expect(poll()).toBeTruthy();
    asked.mockClear(); phone(); vi.stubEnv('ULTRAHUMAN_API_KEY', '');
    expect(await pollRing(['2026-12-26'])).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(poll()).toBeUndefined();
  });
  it('still asks a ring that has a key when the phone is the source: its HRV counts', async () => {
    phone();
    await pollRing(['2026-12-26'], { lightOnly: true });
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
