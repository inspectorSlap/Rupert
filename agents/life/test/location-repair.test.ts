import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/firestore/admin', () => ({ db: {}, admin: { firestore: { Timestamp: { now: () => null } } } }));
vi.mock('../src/utils/geocoding', () => ({ reverseGeocode: vi.fn(async () => ({ placeName: null, placeAddress: null, candidates: [] })) }));

import { resolveConfig, runLocationEngine, haversineM, type Fix } from '../src/location/location-signal';
import { planStopRepair, inheritedIdentity, planHash, etDateOfMs, type StoredStop } from '../src/location/stop-repair';
import { buildStopDoc } from '../src/ingest/location';

const cfg = resolveConfig();
const HOME = { lat: 35.0, lng: -120.0 };
const min = (n: number) => n * 60_000;
const et = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
const away = (fixes: Fix[]) => runLocationEngine(fixes, cfg, HOME).periods.filter(p => p.meaningful && !p.atHome);

function mergedStop(id: string, fixes: Fix[], o: Partial<StoredStop> = {}): StoredStop {
  const lat = fixes.reduce((s, f) => s + f.lat, 0) / fixes.length, lng = fixes.reduce((s, f) => s + f.lng, 0) / fixes.length;
  return { id, source: 'signal', arrivedAt: new Date(fixes[0].tMs).toISOString(), leftAt: new Date(fixes[fixes.length - 1].tMs).toISOString(), lat, lng, ...o };
}
const TG = { lat: 34.98, lng: -119.97 };
const DINER = { lat: 35.03, lng: -119.98 };
const t0 = Date.parse('2026-11-07T16:53:00Z');
const at = (p: { lat: number; lng: number }, m: number, o: Partial<Fix> = {}): Fix => ({ ...p, tMs: t0 + min(m), activity: 'still', accuracyM: 30, ...o });
const gym = Array.from({ length: 16 }, (_, i) => at(TG, i * 2, { accuracyM: 100 }));
const diner = Array.from({ length: 16 }, (_, i) => at(DINER, 64 + i * 3));
const drive = at({ lat: 35.0298, lng: -119.9795 }, 63, { accuracyM: 4, activity: 'in_vehicle' });
const leave = [at({ lat: 35.031, lng: -119.984 }, 110), at({ lat: 35.032, lng: -119.987 }, 111), at({ lat: 35.04, lng: -120.03 }, 116), at({ lat: 35.05, lng: -120.05 }, 119)];
const saturday = [...gym, drive, ...diner, ...leave];

describe('Saturday 2026-11-07 — the merged stop becomes the gym and the diner', () => {
  const stored = mergedStop('exampleEventId000001', [...gym, drive, ...diner]);
  const plan = planStopRepair([stored], away(saturday));

  it('the stored stop sits at the Lakeview midpoint, kilometres from both places', () => {
    expect(haversineM(stored.lat, stored.lng, TG.lat, TG.lng)).toBeGreaterThan(2000);
    expect(haversineM(stored.lat, stored.lng, DINER.lat, DINER.lng)).toBeGreaterThan(2000);
  });

  it('one split: the gym, then the diner, each where it was', () => {
    expect(plan.groups).toHaveLength(1);
    const [g] = plan.groups;
    expect(g.kind).toBe('split');
    expect(g.old.map(o => o.id)).toEqual(['exampleEventId000001']);
    expect(g.parts).toHaveLength(2);
    expect(haversineM(g.parts[0].centroid.lat, g.parts[0].centroid.lng, TG.lat, TG.lng)).toBeLessThan(50);
    expect(haversineM(g.parts[1].centroid.lat, g.parts[1].centroid.lng, DINER.lat, DINER.lng)).toBeLessThan(50);
  });

  it('the parts carry Saturday\'s own times: the gym 11:53–12:23 ET, the diner 12:57–13:42 ET', () => {
    const [gymStop, dinerStop] = plan.groups[0].parts;
    expect([et(gymStop.startMs), et(gymStop.endMs)]).toEqual(['11:53', '12:23']);
    expect([et(dinerStop.startMs), et(dinerStop.endMs)]).toEqual(['12:57', '13:42']);
    expect(gymStop.startMs).toBe(Date.parse(stored.arrivedAt));
    expect(dinerStop.endMs).toBe(Date.parse(stored.leftAt));
    expect(plan.groups[0].parts.map(p => etDateOfMs(p.startMs))).toEqual(['2026-11-07', '2026-11-07']);
  });

  it('the written docs are dated 2026-11-07 with Saturday\'s times, never today\'s', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-12T15:00:00Z'));
    try {
      const docs = await Promise.all(plan.groups[0].parts.map(p => buildStopDoc(p, { corpus: [], routines: [] })));
      expect(docs.map(d => d.doc.date)).toEqual(['2026-11-07', '2026-11-07']);
      expect(docs.map(d => d.doc.arrivedAt)).toEqual([new Date(t0).toISOString(), new Date(t0 + min(64)).toISOString()]);
      expect(docs.map(d => d.doc.leftAt)).toEqual([new Date(t0 + min(30)).toISOString(), new Date(t0 + min(109)).toISOString()]);
      expect(docs.every(d => d.doc.type === 'stop' && d.doc.source === 'signal')).toBe(true);
      expect(JSON.stringify(docs.map(d => d.doc))).not.toContain('2026-11-12');
    } finally { vi.useRealTimers(); }
  });

  it('a stop the fixed engine reproduces exactly is left alone, and re-running after the repair changes nothing', () => {
    const [gymStop, dinerStop] = plan.groups[0].parts;
    const repaired: StoredStop[] = [gymStop, dinerStop].map((p, i) => ({
      id: `new${i}`, source: 'signal', arrivedAt: new Date(p.startMs + 300).toISOString(), leftAt: new Date(p.endMs).toISOString(), lat: p.centroid.lat, lng: p.centroid.lng,
    }));
    const again = planStopRepair(repaired, away(saturday));
    expect(again.groups).toEqual([]);
    expect(again.unchanged).toBe(2);
  });
});
describe('every re-derived stop is dated by the ET date of its own arrival', () => {
  it('etDateOfMs is the New York calendar date, not UTC', () => {
    expect(etDateOfMs(Date.parse('2026-11-08T01:30:00Z'))).toBe('2026-11-07');
    expect(etDateOfMs(Date.parse('2026-11-08T05:00:00Z'))).toBe('2026-11-08');
    expect(etDateOfMs(Date.parse('2026-11-08T04:59:59Z'))).toBe('2026-11-07');
    expect(etDateOfMs(Date.parse('2026-11-01T03:30:00Z'))).toBe('2026-10-31');
    expect(etDateOfMs(Date.parse('2026-11-01T04:30:00Z'))).toBe('2026-11-01');
  });
  const n0 = Date.parse('2026-11-08T04:20:00Z');
  const atN = (p: { lat: number; lng: number }, m: number): Fix => ({ ...p, tMs: n0 + min(m), activity: 'still', accuracyM: 20 });
  const bar = Array.from({ length: 21 }, (_, i) => atN(TG, i * 3));
  const late = Array.from({ length: 10 }, (_, i) => atN(DINER, 75 + i * 3));
  const home = [atN(HOME, 95)];
  const stored = mergedStop('midnight', [...bar, ...late]);

  it('a stop that crosses midnight stays on the day it began; the next stop lands on the next day', async () => {
    const plan = planStopRepair([stored], away([...bar, ...late, ...home]));
    expect(plan.groups).toHaveLength(1);
    const [barStop, lateStop] = plan.groups[0].parts;
    expect([et(barStop.startMs), et(barStop.endMs)]).toEqual(['23:20', '00:20']);
    expect(etDateOfMs(barStop.endMs)).toBe('2026-11-08');
    const docs = await Promise.all([barStop, lateStop].map(p => buildStopDoc(p, { corpus: [], routines: [] })));
    expect(docs[0].doc.date).toBe('2026-11-07');
    expect(docs[1].doc.date).toBe('2026-11-08');
    expect(docs[0].doc.arrivedAt).toBe('2026-11-08T04:20:00.000Z');
  });

  it('an evening stop after 19:00 ET (already tomorrow in UTC) is dated today', async () => {
    const e0 = Date.parse('2026-11-07T00:30:00Z');
    const fx = (p: { lat: number; lng: number }, m: number): Fix => ({ ...p, tMs: e0 + min(m), activity: 'still', accuracyM: 20 });
    const evening = [...Array.from({ length: 11 }, (_, i) => fx(TG, i * 3)), ...Array.from({ length: 8 }, (_, i) => fx(DINER, 45 + i * 3))];
    const plan = planStopRepair([mergedStop('friday', evening)], away([...evening, fx(HOME, 80)]));
    const docs = await Promise.all(plan.groups[0].parts.map(p => buildStopDoc(p, { corpus: [], routines: [] })));
    expect(docs.map(d => d.doc.date)).toEqual(['2026-11-06', '2026-11-06']);
  });
});
describe('scope — the repair touches only stops the replay provably reproduces', () => {
  const periods = away(saturday);

  it('a stored stop whose arrival the replay does not reproduce is skipped (an older engine difference)', () => {
    const off = mergedStop('off', [...gym, drive, ...diner], { arrivedAt: new Date(t0 - min(15)).toISOString() });
    const plan = planStopRepair([off], periods);
    expect(plan.groups).toEqual([]);
    expect(plan.skipped[0].reason).toMatch(/off its stored arrival/);
  });

  it('a stored stop the replay would EXTEND is skipped: #207 only ends a stop earlier or splits it', () => {
    const short = mergedStop('short', gym.slice(0, 10));
    const plan = planStopRepair([short], periods);
    expect(plan.groups).toEqual([]);
    expect(plan.skipped[0].reason).toMatch(/extends/);
  });

  it('a stray departure tail is a trim: same arrival, earlier end, the centroid back at the place', () => {
    const tail = [at({ lat: 34.986, lng: -119.974 }, 32, { accuracyM: 20 })];
    const fixes = [...gym, ...tail, { ...HOME, tMs: t0 + min(40), activity: 'still' }];
    const stored = mergedStop('tail', [...gym, ...tail]);
    const plan = planStopRepair([stored], away(fixes));
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].kind).toBe('trimmed');
    expect(et(plan.groups[0].parts[0].endMs)).toBe('12:23');
  });

  it('a stop the live writer stored twice is one group that replaces both', () => {
    const a = mergedStop('dupA', [...gym, drive, ...diner]), b = mergedStop('dupB', [...gym, drive, ...diner]);
    const plan = planStopRepair([a, b], periods);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].old.map(o => o.id)).toEqual(['dupA', 'dupB']);
  });

  it('checkin-era stops (not the engine\'s) are never touched', () => {
    const plan = planStopRepair([mergedStop('chk', [...gym, drive, ...diner], { source: 'checkin' })], periods);
    expect(plan.groups).toEqual([]);
    expect(plan.unchanged).toBe(0);
  });

  it('the plan hash pins exactly what will be written', () => {
    const s = mergedStop('exampleEventId000001', [...gym, drive, ...diner]);
    const h = planHash(planStopRepair([s], periods));
    expect(planHash(planStopRepair([s], away(saturday)))).toBe(h);
    expect(planHash(planStopRepair([s], away(saturday.slice(0, -1))))).toBe(h);
    expect(planHash(planStopRepair([{ ...s, id: 'other' }], periods))).not.toBe(h);
    expect(planHash(planStopRepair([s], away([...gym, drive, ...diner.slice(0, -2), ...leave])))).not.toBe(h);
  });
});
describe('inheritedIdentity', () => {
  const confirmed = { name: 'Example Park Dental', source: 'question' as const, requestId: 'r1', at: '2026-10-25T11:17:26Z' };
  const likely = { name: 'Sample Cafe', confidence: 0.88, reasoning: 'corpus', at: '2026-10-31T21:00:48Z' };

  it('a trimmed stop keeps its confirmed name, its likely pick and its rejections', () => {
    expect(inheritedIdentity('trimmed', 0, [{ stopId: 'x', confirmed, likely, rejected: ['CAVA'] }]))
      .toEqual({ confirmed, likely, rejected: ['CAVA'] });
  });

  it('a split gives the confirmed name to the first part only, rejections to every part, and drops the midpoint\'s likely pick', () => {
    const old = [{ stopId: 'x', confirmed, likely, rejected: ['Meadow Tours, Inc.'] }];
    expect(inheritedIdentity('split', 0, old)).toEqual({ confirmed, rejected: ['Meadow Tours, Inc.'] });
    expect(inheritedIdentity('split', 1, old)).toEqual({ rejected: ['Meadow Tours, Inc.'] });
  });

  it('Saturday: "not Oakfield Swim Club" reaches both parts; the rejected likely pick does not', () => {
    const old = [{ stopId: 'panpb', likely: { ...likely, name: 'Oakfield Swim Club' }, rejected: ['Oakfield Swim Club', 'Playground'] }];
    expect(inheritedIdentity('split', 0, old)).toEqual({ rejected: ['Oakfield Swim Club', 'Playground'] });
    expect(inheritedIdentity('split', 1, old)).toEqual({ rejected: ['Oakfield Swim Club', 'Playground'] });
  });

  it('duplicates union their rejections; two different confirmed answers carry neither', () => {
    expect(inheritedIdentity('trimmed', 0, [{ stopId: 'a', rejected: ['A'] }, { stopId: 'b', rejected: ['A', 'B'] }])).toEqual({ rejected: ['A', 'B'] });
    expect(inheritedIdentity('trimmed', 0, [{ stopId: 'a', confirmed }, { stopId: 'b', confirmed: { ...confirmed, name: 'Elsewhere' } }])).toBeNull();
    expect(inheritedIdentity('trimmed', 0, [null, undefined])).toBeNull();
  });
});
