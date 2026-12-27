import { describe, it, expect } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { parseSetConfig } from '../src/lib/routineSchema';
import { getConfigCore, setConfigCore } from '../src/services/adminConfig';

/* ── validation ─────────────────────────────────────────────────────────── */

const ev = { id: 'soccer', label: 'Soccer', kind: 'sport', start: '18:00', end: '19:30' };
const free = { id: 'free', label: 'Free time', kind: 'free', start: '12:00' };
const schedule = { wake: '07:30', bedtime: '21:30', nightStart: null, schoolStart: '09:00', schoolEnd: '15:00' };

describe('parseSetConfig', () => {
  it('accepts a valid routine + schedule', () => {
    const r = parseSetConfig({ routine: { tz: 'America/New_York', week: { '0': [free], '1': [ev] } }, schedule });
    expect(r.ok).toBe(true);
  });

  it('accepts a schedule-only write', () => {
    expect(parseSetConfig({ schedule }).ok).toBe(true);
  });

  it('rejects an empty body', () => {
    const r = parseSetConfig({});
    expect(r).toEqual({ ok: false, error: expect.stringContaining('routine') });
  });

  it('rejects a bad start time, naming the path', () => {
    const r = parseSetConfig({ routine: { week: { '1': [{ ...ev, start: '6pm' }] } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('start');
  });

  it('rejects end before start', () => {
    const r = parseSetConfig({ routine: { week: { '1': [{ ...ev, start: '18:00', end: '17:00' }] } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('after start');
  });

  it('rejects a real event with no end time', () => {
    const r = parseSetConfig({ routine: { week: { '1': [{ id: 'x', label: 'X', kind: 'school', start: '09:00' }] } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('end time');
  });

  it('allows a free/open-ended phase with no end', () => {
    expect(parseSetConfig({ routine: { week: { '0': [free] } } }).ok).toBe(true);
  });

  it('rejects a bad weekday key', () => {
    expect(parseSetConfig({ routine: { week: { '7': [ev] } } }).ok).toBe(false);
  });

  it('rejects a malformed override date', () => {
    const r = parseSetConfig({ routine: { week: { '1': [ev] }, overrides: { 'Sept 17': { remove: ['x'] } } } });
    expect(r.ok).toBe(false);
  });

  it('strips unknown keys (e.g. the client-only accent)', () => {
    const r = parseSetConfig({ routine: { week: { '1': [{ ...ev, accent: 'var(--cyan)' }] } } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.routine!.week['1'][0]).not.toHaveProperty('accent');
  });
});

/* ── core (fake Firestore) ──────────────────────────────────────────────── */

function fakeDb(seed: Record<string, Record<string, unknown>> = {}) {
  const store = new Map<string, Record<string, unknown>>(Object.entries(seed));
  const docRef = (path: string) => ({
    __path: path,
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
  });
  const collection = (name: string) => ({ doc: (id: string) => docRef(`${name}/${id}`) });
  const batch = () => {
    const ops: Array<{ path: string; data: Record<string, unknown>; merge: boolean }> = [];
    return {
      set: (ref: { __path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
        ops.push({ path: ref.__path, data, merge: !!opts?.merge }),
      commit: async () => {
        for (const o of ops) store.set(o.path, o.merge ? { ...(store.get(o.path) ?? {}), ...o.data } : o.data);
      },
    };
  };
  return { db: { collection, batch } as unknown as Firestore, store };
}

describe('adminConfig core', () => {
  it('round-trips a routine + schedule write', async () => {
    const { db } = fakeDb();
    const input = parseSetConfig({ routine: { tz: 'America/New_York', week: { '0': [free], '1': [ev] } }, schedule });
    expect(input.ok).toBe(true);
    if (!input.ok) return;

    const res = await setConfigCore(db, input.value);
    expect(res.wrote.sort()).toEqual(['routine', 'schedule']);

    const cfg = await getConfigCore(db);
    expect(Object.keys(cfg.routine.week)).toEqual(['0', '1']);
    expect(cfg.routine.tz).toBe('America/New_York');
    expect(cfg.schedule.bedtime).toBe('21:30');
  });

  it('a schedule-only write leaves the routine untouched', async () => {
    const { db, store } = fakeDb({ 'routine/current': { tz: 'America/New_York', week: { '3': [ev] } } });
    const input = parseSetConfig({ schedule: { ...schedule, bedtime: '21:45' } });
    if (!input.ok) throw new Error(input.error);

    const res = await setConfigCore(db, input.value);
    expect(res.wrote).toEqual(['schedule']);
    expect((store.get('routine/current') as { week: object }).week).toEqual({ '3': [ev] }); // unchanged
    expect((await getConfigCore(db)).schedule.bedtime).toBe('21:45');
  });

  it('preserves the existing tz when a routine write omits it', async () => {
    const { db } = fakeDb({ 'routine/current': { tz: 'America/Chicago', week: {} } });
    const input = parseSetConfig({ routine: { week: { '1': [ev] } } });
    if (!input.ok) throw new Error(input.error);

    await setConfigCore(db, input.value);
    expect((await getConfigCore(db)).routine.tz).toBe('America/Chicago');
  });
});
