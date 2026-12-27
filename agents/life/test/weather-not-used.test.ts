import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ docs: {} as Record<string, any> }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-admin/firestore', () => ({ FieldValue: { delete: () => undefined }, Timestamp: { now: () => 'now' } }));
vi.mock('../src/firestore/admin', () => ({ db: { collection: () => ({ doc: (id: string) => ({
  get: async () => ({ data: () => state.docs[id], get: (k: string) => state.docs[id]?.[k] }),
  set: async (x: any) => { state.docs[id] = { ...state.docs[id], ...x }; }, update: async (x: any) => { state.docs[id] = { ...state.docs[id], ...x }; },
}) }) } }));
const fetched = vi.hoisted(() => vi.fn(async () => { throw new Error('OpenWeatherMap fetch failed: 401 Unauthorized'); }));
vi.mock('../src/environment/adapters/registry', async () => {
  const { OpenWeatherAdapter } = await vi.importActual<any>('../src/environment/adapters/openweather');
  return { ADAPTERS: [Object.assign(new OpenWeatherAdapter(), { fetch: fetched })] };
});
import { pollAllAdapters } from '../src/ingest/environment-poll';

beforeEach(() => { state.docs = {}; fetched.mockClear(); });
afterEach(() => vi.unstubAllEnvs());
it('leaves weather alone when its key is `none`, and clears an old failure', async () => {
  vi.stubEnv('OPENWEATHER_API_KEY', 'none');
  state.docs.openweather = { lastPoll: { status: 'error' } };
  expect(await pollAllAdapters()).toEqual([{ adapterId: 'openweather', status: 'skipped' }]);
  expect(fetched).not.toHaveBeenCalled();
  expect(state.docs.openweather.lastPoll).toBeUndefined();
});
it.each(['a-real-key', ''])('still reports a failure with the key %j', async key => {
  vi.stubEnv('OPENWEATHER_API_KEY', key);
  expect((await pollAllAdapters())[0].status).toBe('error');
  expect(state.docs.openweather.lastPoll.status).toBe('error');
});
