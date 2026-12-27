import { describe, it, expect } from 'vitest';
import { prunePast } from '../src/services/pruneSchedule';
import type { Occurrence, OneOff } from '../src/lib/scheduleV2/types';

const oneoff = (date: string): OneOff => ({ id: `o-${date}`, date, label: 'x', ops: [] });
const occ = (date: string): Occurrence => ({ fixtureId: 'f', date });

describe('prunePast', () => {
  it('drops entries dated before today, keeps today + future', () => {
    const oneoffs = [oneoff('2026-10-10'), oneoff('2026-11-07'), oneoff('2026-11-08'), oneoff('2026-11-20')];
    const occs = [occ('2026-10-12'), occ('2026-11-08'), occ('2026-12-01')];
    const { oneoffs: ko, occurrences: kc, result } = prunePast(oneoffs, occs, '2026-11-08');
    expect(ko.map((o) => o.date)).toEqual(['2026-11-08', '2026-11-20']); // today kept, past dropped
    expect(kc.map((o) => o.date)).toEqual(['2026-11-08', '2026-12-01']);
    expect(result.oneoffs).toEqual({ kept: 2, dropped: 2 });
    expect(result.occurrences).toEqual({ kept: 2, dropped: 1 });
    expect(result.changed).toBe(true);
  });

  it('keeps TODAY (>= today, not > today)', () => {
    const { oneoffs } = prunePast([oneoff('2026-11-08')], [], '2026-11-08');
    expect(oneoffs).toHaveLength(1);
  });

  it('no change when everything is today or future', () => {
    const { result } = prunePast([oneoff('2026-11-08'), oneoff('2026-12-25')], [occ('2026-11-09')], '2026-11-08');
    expect(result.changed).toBe(false);
    expect(result.oneoffs.dropped).toBe(0);
  });

  it('handles empty inputs', () => {
    const { result } = prunePast([], [], '2026-11-08');
    expect(result).toMatchObject({ changed: false, oneoffs: { kept: 0, dropped: 0 } });
  });

  it('keeps a week-scoped NOTE until the end of its week (not dropped on day two)', () => {
    // Spirit week dated Sunday 2026-11-08; "today" is Wednesday the 11th, mid-week.
    const spiritWeek: OneOff = { id: 'sw', date: '2026-11-08', label: 'Spirit Week', kind: 'note', scope: 'week', ops: [] };
    const dayNote: OneOff = { id: 'wg', date: '2026-11-08', label: 'Wear green', kind: 'note', ops: [] }; // day scope → past
    const { oneoffs } = prunePast([spiritWeek, dayNote], [], '2026-11-11');
    expect(oneoffs.map((o) => o.id)).toEqual(['sw']); // week note survives; the Sunday day-note is gone
  });
});
