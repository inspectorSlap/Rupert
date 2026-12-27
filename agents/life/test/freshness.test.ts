import { describe, it, expect } from 'vitest';
import {
  checkItem,
  evaluateBriefFreshness,
  deriveProvenance,
  inferSubjectKind,
  type BriefItemLike,
  type WorldState,
} from '../src/brain/freshness';

const NOW = '2026-09-15T16:00:00Z';
const TODAY_ET = '2026-09-15';

const world = (over: Partial<WorldState> = {}): WorldState => ({
  nowIso: NOW,
  todayEt: TODAY_ET,
  latestSleepSessionDate: '2026-09-15',
  ...over,
});

const item = (id: string, over: Partial<BriefItemLike> = {}): BriefItemLike => ({
  id,
  category: 'health',
  message: `msg-${id}`,
  createdAt: NOW,
  ...over,
});

describe('checkItem — single-item freshness', () => {
  it('treats an item composed after `now` (negative age) as fresh (clock-skew/replay guard)', () => {
    const v = checkItem(item('a', { createdAt: '2026-09-15T17:00:00Z' }), world());
    expect(v.verdict).toBe('fresh');
  });

  it('sleep line about the latest ended session → fresh', () => {
    const v = checkItem(
      item('a', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-15' } }),
      world({ latestSleepSessionDate: '2026-09-15' }),
    );
    expect(v.verdict).toBe('fresh');
  });

  it('sleep line about an OLDER session than the latest → stale (the supersession key)', () => {
    const v = checkItem(
      item('a', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-14' } }),
      world({ latestSleepSessionDate: '2026-09-15' }),
    );
    expect(v.verdict).toBe('stale');
  });

  it('sleep line with a subject but no session on record → stale', () => {
    const v = checkItem(
      item('a', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-15' } }),
      world({ latestSleepSessionDate: null }),
    );
    expect(v.verdict).toBe('stale');
  });

  it('today-scoped kind (hrv/activity/schedule): subjectDate === todayEt → fresh, else stale', () => {
    const fresh = checkItem(
      item('a', { category: 'hrv', provenance: { subjectKind: 'hrv', subjectDate: TODAY_ET } }),
      world(),
    );
    const stale = checkItem(
      item('b', { category: 'hrv', provenance: { subjectKind: 'hrv', subjectDate: '2026-09-14' } }),
      world(),
    );
    expect(fresh.verdict).toBe('fresh');
    expect(stale.verdict).toBe('stale');
  });

  it('observation-stamped kind ages the READING, not the composition', () => {
    const fresh = checkItem(
      item('a', { category: 'weather', provenance: { subjectKind: 'weather', sourceStamp: '2026-09-15T15:30:00Z' } }),
      world(),
    );
    const stale = checkItem(
      item('b', { category: 'weather', provenance: { subjectKind: 'weather', sourceStamp: '2026-09-15T11:00:00Z' } }),
      world(),
    );
    expect(fresh.verdict).toBe('fresh');
    expect(stale.verdict).toBe('stale');
  });

  it('sleep line WITHOUT a subject falls to the TIGHT backstop (min(1080,480)=480), not the 1080 sleep budget', () => {
    const fresh = checkItem(
      item('a', { provenance: { subjectKind: 'sleep' }, createdAt: '2026-09-15T09:00:00Z' } as Partial<BriefItemLike>),
      world(),
    );
    const stale = checkItem(
      item('b', { provenance: { subjectKind: 'sleep' }, createdAt: '2026-09-15T07:00:00Z' } as Partial<BriefItemLike>),
      world(),
    );
    expect(fresh.verdict).toBe('fresh');
    expect(stale.verdict).toBe('stale');
  });
});

describe('evaluateBriefFreshness — supersession', () => {
  it('THE THREE SLEEP NUMBERS: three same-subject sleep lines collapse to the newest', () => {
    const sleepProv = { subjectKind: 'sleep' as const, subjectDate: '2026-09-15' };
    const items: BriefItemLike[] = [
      item('a', { provenance: sleepProv, createdAt: '2026-09-15T14:00:00Z' }),
      item('b', { provenance: sleepProv, createdAt: '2026-09-15T14:02:00Z' }),
      item('c', { provenance: sleepProv, createdAt: '2026-09-15T15:02:00Z' }), // newest
    ];
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.map((i) => i.id)).toEqual(['c']);
    expect(r.dropped.filter((v) => v.verdict === 'superseded').map((v) => v.id).sort()).toEqual(['a', 'b']);
  });

  it('generic is EXEMPT: multiple generic lines all deliver (never superseded)', () => {
    const items: BriefItemLike[] = [
      item('a', { category: 'note', createdAt: '2026-09-15T15:00:00Z' }),
      item('b', { category: 'note', createdAt: '2026-09-15T15:02:00Z' }),
      item('c', { category: 'note', createdAt: '2026-09-15T15:04:00Z' }),
    ];
    expect(inferSubjectKind('note')).toBe('generic');
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.length).toBe(3);
  });

  it("REPRODUCES the historical bug: three sleep insights categorized 'health' infer 'generic' → none supersede", () => {
    expect(inferSubjectKind('health')).toBe('generic');
    const items: BriefItemLike[] = [
      item('a', { category: 'health', createdAt: '2026-09-15T15:00:00Z' }),
      item('b', { category: 'health', createdAt: '2026-09-15T15:02:00Z' }),
      item('c', { category: 'health', createdAt: '2026-09-15T15:04:00Z' }),
    ];
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.length).toBe(3); // the defect: all three ship
  });

  it('THE FIX: deriveProvenance(kindOverride=sleep) gives the lines a real subject → they collapse to one', () => {
    const sleep = { sessionDate: '2026-09-15', endTime: '2026-09-15T09:00:00Z' };
    const ctx = { sleep, nowIso: NOW };
    const withProv = (id: string, createdAt: string): BriefItemLike =>
      item(id, { category: 'health', createdAt, provenance: deriveProvenance('health', ctx, 'sleep') });
    const items = [
      withProv('a', '2026-09-15T15:00:00Z'),
      withProv('b', '2026-09-15T15:02:00Z'),
      withProv('c', '2026-09-15T15:04:00Z'),
    ];
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.length).toBe(1);
    expect(r.delivered[0].id).toBe('c');
  });

  it('restores composition order (ascending createdAt) in the delivered digest', () => {
    const items: BriefItemLike[] = [
      item('weather', { category: 'weather', provenance: { subjectKind: 'weather', sourceStamp: '2026-09-15T15:30:00Z' }, createdAt: '2026-09-15T15:05:00Z' }),
      item('sleep', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-15' }, createdAt: '2026-09-15T15:00:00Z' }),
    ];
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.map((i) => i.id)).toEqual(['sleep', 'weather']); // 15:00 before 15:05
  });

  it('stale items never reach supersession and never deliver', () => {
    const items: BriefItemLike[] = [
      item('stale', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-10' }, createdAt: '2026-09-15T15:00:00Z' }),
      item('fresh', { provenance: { subjectKind: 'sleep', subjectDate: '2026-09-15' }, createdAt: '2026-09-15T15:02:00Z' }),
    ];
    const r = evaluateBriefFreshness(items, world());
    expect(r.delivered.map((i) => i.id)).toEqual(['fresh']);
    expect(r.dropped.find((v) => v.id === 'stale')?.verdict).toBe('stale');
  });
});

describe('deriveProvenance — the composer half of the contract', () => {
  const ctx = (over: Record<string, any> = {}) => ({ sleep: null, nowIso: NOW, ...over });

  it("category 'health' with no override infers generic (no subjectDate — the bug surface)", () => {
    const p = deriveProvenance('health', ctx());
    expect(p.subjectKind).toBe('generic');
    expect(p.subjectDate).toBeUndefined();
  });

  it('kindOverride=sleep + a sleep doc yields a keyed sleep provenance (subjectDate + sourceRef)', () => {
    const p = deriveProvenance('health', ctx({ sleep: { sessionDate: '2026-09-15', endTime: '2026-09-15T09:00:00Z' } }), 'sleep');
    expect(p).toMatchObject({
      subjectKind: 'sleep',
      subjectDate: '2026-09-15',
      sourceRef: 'signal:sleep/2026-09-15',
      sourceStamp: '2026-09-15T09:00:00Z',
    });
  });

  it('sleep with only an endTime derives subjectDate from the ET date of endTime', () => {
    const p = deriveProvenance('sleep', ctx({ sleep: { endTime: '2026-09-15T09:00:00Z' } }));
    expect(p.subjectKind).toBe('sleep');
    expect(p.subjectDate).toBe('2026-09-15'); // etDate(09:00Z) = 05:00 ET
    expect(p.sourceStamp).toBe('2026-09-15T09:00:00Z');
  });

  it('today-scoped kinds get subjectDate = todayEt', () => {
    expect(deriveProvenance('hrv', ctx()).subjectDate).toBe(TODAY_ET);
    expect(deriveProvenance('schedule', ctx()).subjectDate).toBe(TODAY_ET);
  });

  it('weather/space-weather carry NO sourceStamp at this layer (observation time unknown)', () => {
    const p = deriveProvenance('weather', ctx());
    expect(p).toEqual({ subjectKind: 'weather' });
  });
});
