// Work can be pushed days after it was done. It was stored but never counted, because only the last two days were counted again.
import { describe, it, expect, vi, beforeEach } from 'vitest';
const ran = vi.hoisted(() => [] as { date: string; signals?: readonly string[] }[]);
vi.mock('../src/firestore/admin', () => ({ admin: {}, db: {} }));
vi.mock('../src/signals/daily', () => ({ runDailyRollups: async (date: string, signals?: readonly string[]) => { ran.push({ date, signals }); return {}; } }));
import { refreshDailyRollups } from '../src/ingest/refresh';
import { POLL_WINDOW_MS, workDay } from '../src/environment/adapters/github';

const DAY = 86_400_000;
const counted = () => ran.filter(r => !r.signals || r.signals.includes('work-activity')).map(r => r.date);

describe('the nightly count of commits', () => {
  beforeEach(() => { ran.length = 0; });

  // An ordinary night, and the nights after the clocks go back and forward.
  for (const night of ['2026-12-16T10:10:00Z', '2026-11-02T10:10:00Z', '2027-03-15T09:10:00Z']) {
    it(`covers every day a poll since the last run could add to (${night.slice(0, 10)})`, async () => {
      const now = Date.parse(night);
      await refreshDailyRollups(now);
      const yesterday = workDay(new Date(now - DAY).toISOString());
      for (let at = now - DAY - POLL_WINDOW_MS; workDay(new Date(at).toISOString()) <= yesterday; at += 3_600_000) {
        expect(counted()).toContain(workDay(new Date(at).toISOString()));
      }
    });
  }

  it('counts each day once, and recounts nothing else that far back', async () => {
    await refreshDailyRollups(Date.parse('2026-12-16T10:10:00Z'));
    expect(counted().sort()).toEqual(['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']);
    for (const r of ran.filter(x => x.date < '2026-12-14')) expect(r.signals).toEqual(['work-activity']);
  });
});
