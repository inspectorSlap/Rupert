import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { makeFakeFirestore } = await import('./helpers/fake-firestore');
  fake.current = makeFakeFirestore();
  return { db: fake.current.db, admin: fake.current.admin };
});

import { ingestAiUsage } from '../src/ingest/ai-usage';
import { COL } from '../src/firestore/collections';
import { RAW } from '../src/signals/raw-collections';

const windows = (...pcts: number[]) => pcts.map((percentUsed, i) => ({ label: `window ${i + 1}`, percentUsed, resetsAt: '2026-11-16T15:00:00Z' }));
const withExtra = (...pcts: number[]) => ({ plan: { plan: 'max', windows: windows(...pcts), extraUsage: { enabled: true, percentUsed: 5, spent: 1.5, monthlyLimit: 20, currency: 'USD' } } });
const plainReading = (...pcts: number[]) => ({ plan: { windows: windows(...pcts) } });

const signalDoc = async () => (await fake.current.db.collection(COL.signalOutputs).doc('ai-usage').get()).data();
const pollDoc = async () => (await fake.current.db.collection(RAW.adapterState).doc('ai-usage').get()).data();

describe('ai-usage ingest: check-ins and readings', () => {
  beforeEach(() => fake.current.db._store.clear());

  it('a check-in is stored as lastCheckIn with its received time and status, and records an ok poll', async () => {
    const before = Date.now();
    const res = await ingestAiUsage({ checkIn: { status: 'not signed in' } });
    const doc = await signalDoc();
    expect(doc.lastCheckIn.status).toBe('not signed in');
    expect(Date.parse(doc.lastCheckIn.at)).toBeGreaterThanOrEqual(before);
    expect(doc.current).toBeUndefined();
    expect(res).toEqual({ lastCheckIn: doc.lastCheckIn });
    expect((await pollDoc()).lastPoll).toMatchObject({ status: 'ok', everyMin: 120 });
  });

  it('a check-in leaves the last reading byte-for-byte unchanged', async () => {
    await ingestAiUsage(withExtra(42, 10));
    const reading = JSON.stringify((await signalDoc()).current);
    await ingestAiUsage({ checkIn: { status: 'checked' } });
    const doc = await signalDoc();
    expect(JSON.stringify(doc.current)).toBe(reading);
    expect(doc.lastCheckIn.status).toBe('checked');
  });

  it('a reading after a check-in updates the reading and keeps the check-in', async () => {
    await ingestAiUsage({ checkIn: { status: 'not signed in' } });
    const checkIn = (await signalDoc()).lastCheckIn;
    await ingestAiUsage(withExtra(42));
    const doc = await signalDoc();
    expect(doc.current.value.windows.map((w: any) => w.percentUsed)).toEqual([42]);
    expect(doc.current.value.extraUsage.spent).toBe(1.5);
    expect(doc.lastCheckIn).toEqual(checkIn);
    expect((await pollDoc()).lastPoll).toMatchObject({ status: 'ok', everyMin: 120 });
  });

  it('a reading replaces the previous reading fully, and a later check-in keeps it', async () => {
    await ingestAiUsage(withExtra(42, 10));
    await ingestAiUsage(plainReading(80));
    const value = (await signalDoc()).current.value;
    expect(value.windows.map((w: any) => w.percentUsed)).toEqual([80]);
    expect(value.extraUsage).toBeNull();
    await ingestAiUsage({ checkIn: { status: 'later' } });
    expect((await signalDoc()).current.value).toEqual(value);
  });

  it('a malformed post throws, and records no poll', async () => {
    await expect(ingestAiUsage({ checkIn: { status: 42 } })).rejects.toThrow();
    await expect(ingestAiUsage({ plan: { windows: 'nope' } })).rejects.toThrow();
    await expect(ingestAiUsage({ junk: true })).rejects.toThrow();
    expect(fake.current.db._store.get(RAW.adapterState)?.has('ai-usage') ?? false).toBe(false);
  });
});
