import { beforeEach, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  const docs = new Map<string, Map<string, any>>();
  const col = (name: string) => docs.get(name) ?? docs.set(name, new Map()).get(name)!;
  const refuseUndefined = (data: any, path = ''): void => {
    for (const [key, value] of Object.entries(data ?? {})) {
      if (value === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${path}${key}")`);
      if (value && typeof value === 'object' && !(value instanceof Date)) refuseUndefined(value, `${path}${key}.`);
    }
  };
  const snap = (id: string, data: any) => ({ id, exists: data !== undefined, data: () => data, get: (f: string) => data?.[f] });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => snap(id, col(name).get(id)),
        set: async (data: any) => { refuseUndefined(data); col(name).set(id, { ...col(name).get(id), ...data }); },
      }),
      add: async (data: any) => { refuseUndefined(data); const id = `f${col(name).size + 1}`; col(name).set(id, data); return { id }; },
      where: (field: string, _op: string, value: any) => {
        const run = async () => {
          const hits = [...col(name)].filter(([, d]) => d[field] === value).map(([id, d]) => snap(id, d));
          return { empty: !hits.length, docs: hits };
        };
        return { get: run, limit: () => ({ get: run }) };
      },
    }),
  };
  return { db, docs, col };
});
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({
  db: store.db,
  admin: { firestore: { Timestamp: { now: () => ({ toMillis: () => 0, toDate: () => new Date(0) }), fromMillis: (ms: number) => ms } } },
}));
vi.mock('../src/firestore/config', () => ({
  getConfig: async () => ({
    attentionScanEnabled: true, attentionWindowDays: 3, attentionLookaheadDays: 7, attentionGraceHours: 24,
    attentionCandidateCap: 25, chatModel: 'claude-sonnet-5',
  }),
}));

import { DETECTORS, runAttentionScan } from '../src/attention/registry';
import { importanceDetector } from '../src/attention/detectors/importance';

const candidate = {
  id: 'evt1', dedupKey: 'importance:evt:evt1', selectionReason: 'upcoming meeting', defaultNeedleType: 'important-meeting' as const,
  subject: 'Pitch: Acme', when: '2099-01-01T15:00:00Z', eventId: 'evt1', resolution: { state: 'n/a' as const }, system: 's', user: 'u',
};
const judge = vi.fn(async () => ({
  verdict: { isNeedle: true, confidence: 0.9, evidence: 'external pitch', severity: 'high' as const }, correlationId: 'corr-1',
}));

beforeEach(() => {
  store.docs.clear();
  judge.mockClear();
  DETECTORS.splice(0, DETECTORS.length, { ...importanceDetector, selectCandidates: async () => [candidate], judge });
});

it('stores a meeting needle, whose finding has no thread, message or link', async () => {
  const result = await runAttentionScan(new Date('2026-12-01T12:00:00Z'));
  expect(result).toMatchObject({ ok: true, judged: 1, created: 1, counts: { meetings: 1 } });
  expect([...store.col('attentionFindings').values()][0]).toMatchObject({ subject: 'Pitch: Acme', status: 'open', eventId: 'evt1' });
  expect(store.col('swarm').get('attention')).toMatchObject({ error: null, report: { upcomingMeetings: [{ subject: 'Pitch: Acme' }] } });
  await runAttentionScan(new Date('2026-12-01T12:30:00Z'));
  expect(judge).toHaveBeenCalledOnce();
});

it('judges again a needle that was cached but never stored', async () => {
  store.col('attentionSeen').set('importance:evt:evt1', { detectorId: 'importance', verdict: 'needle' });
  expect(await runAttentionScan(new Date('2026-12-01T12:00:00Z'))).toMatchObject({ judged: 1, created: 1 });
});

it('does not judge again a candidate cached as not a needle', async () => {
  store.col('attentionSeen').set('importance:evt:evt1', { detectorId: 'importance', verdict: 'not' });
  expect(await runAttentionScan(new Date('2026-12-01T12:00:00Z'))).toMatchObject({ judged: 0, created: 0 });
});
