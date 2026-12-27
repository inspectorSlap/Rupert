import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import { parseWorkDay, readDayLoad, formatDayLoad } from '../src/miner/day-load';
import { writerSystem, type WriterInput } from '../src/miner/writer';
import { weekdayLabel, type Gathered } from '../src/miner/gather';
import type { Lead } from '../src/miner/leads';

vi.mock('../src/platform/lens-call', () => ({ lensCall: vi.fn() }));

const lv = (level: string, median: number | null = 2, p90: number | null = 4) => ({ level, median, p90, days: 30 });
const meetings = (o: Partial<Record<string, unknown>> = {}) => ({
  count: 3, hours: 2, longestBlockMin: 60, largestFreeMin: 240, firstStart: '09:00', lastEnd: '15:00', blocks: ['09:00–10:00'],
  hoursLevel: lv('normal'), longestBlockLevel: lv('normal', 90, 150), ...o,
});
const workDay = (today: string, yesterday: string, o: { yMeet?: object; tMeet?: object; weekend?: boolean } = {}) => ({
  computedAt: `${today}T09:00:00Z`,
  yesterday: { date: yesterday, weekend: o.weekend ?? false, meetings: meetings(o.yMeet),
    alerts: { count: 4, lastAt: '09:05', level: lv('normal', 4, 6) }, created: { count: 0, level: lv('normal', 1, 3) } },
  today: { date: today, weekend: false, meetings: meetings(o.tMeet) },
});
const work = (level: string, commits = 5) => ({ yesterday: '', commits, busy: { level, median: 6, p90: 15, max: 40, maxDay: null, days: 60 } }) as any;
const todayShape = (text: string) => text.split("TODAY'S SHAPE:")[1].split('\n').filter(Boolean);

describe('LC-0010 day read replay (Nov 11, 13, 15, 17, 20)', () => {
  const replays: Array<{ today: string; yesterday: string; weekend: boolean }> = [
    { today: '2026-11-11', yesterday: '2026-11-10', weekend: false },
    { today: '2026-11-13', yesterday: '2026-11-12', weekend: false },
    { today: '2026-11-15', yesterday: '2026-11-14', weekend: true },
    { today: '2026-11-17', yesterday: '2026-11-16', weekend: false },
    { today: '2026-11-20', yesterday: '2026-11-19', weekend: false },
  ];
  for (const r of replays) {
    it(`${r.today}: heavy yesterday is carried forward and today is never labelled light`, () => {
      for (const yLevel of ['heavy', 'very-heavy'] as const) {
        const wd = workDay(r.today, r.yesterday, { weekend: r.weekend,
          yMeet: { longestBlockMin: 300, longestBlockLevel: lv(yLevel, 90, 150) },
          tMeet: { count: 2, hours: 1, longestBlockMin: 30, longestBlockLevel: lv('light', 90, 150), hoursLevel: lv('light') } });
        expect(parseWorkDay(wd, r.today)).not.toBeNull();
        const text = formatDayLoad(readDayLoad(r.today, wd, work('light', 1), []));
        const label = yLevel === 'heavy' ? 'HEAVY' : 'VERY HEAVY';
        const lines = todayShape(text);
        expect(lines[0]).toBe(`- Carried from yesterday: ${label}`);
        expect(lines.slice(1).join('\n')).not.toMatch(/\b(LIGHT|light|normal|HEAVY|heavy|Overall|easy|quiet)\b/);
      }
    });
  }
});

const gathered = (o: Partial<Gathered> = {}): Gathered => ({
  date: '2026-11-17', dateLabel: weekdayLabel('2026-11-17'), yesterdayLabel: weekdayLabel('2026-11-16'), asOf: '2026-11-17T10:00:00Z',
  sleep: null, hrv: null, heart: null, recovery: null, steps: { yesterday: null, today: null }, body: null,
  scripts: [], notability: [], weather: null, calendar: { today: [], tomorrow: [] },
  work: null, workload: { workDay: workDay('2026-11-17', '2026-11-16', { yMeet: { longestBlockLevel: lv('very-heavy', 90, 150) } }) },
  claudePlan: null, location: null, profile: null, lifeEvents: [], recentQuestions: [],
  analysis: [], solar: null, feeds: [], overnight: { items: [], clearIds: [] }, errors: [],
  ...o,
} as unknown as Gathered);
const input = (g: Gathered, leads: Lead[] = []): WriterInput => ({ gathered: g, leads, investigations: [], overCap: [], partial: [], failures: [] });

describe('writer prompt — day load and shape', () => {
  it('T10: describes today only by its shape and never as light, open, easy or quiet', () => {
    const p = writerSystem(input(gathered()));
    expect(p).toMatch(/describe it only by its shape \(long unbroken blocks, the pickup squeeze\)/);
    expect(p).toMatch(/Never call today light, open, easy or quiet/);
  });

  it('T11: brief date and yesterday carry their weekday labels, not bare ISO dates', () => {
    const p = writerSystem(input(gathered()));
    expect(p).toMatch(/writing his morning card for Tuesday, Nov 17\./);
    expect(p).toMatch(/YESTERDAY'S LOAD \(Monday, Nov 16\)/);
    expect(p).not.toMatch(/morning card for 2026-11-17/);
    expect(p).not.toMatch(/YESTERDAY'S LOAD \(2026-11-16\)/);
  });

  it("T12: a weigh-in dated before the brief carries its own weekday+date, not the brief's", () => {
    const weighIn: Lead = { id: 'record:weight', kind: 'record', priority: 13, metric: 'weight', signal: 'body', investigate: false,
      summary: `Weight (${weekdayLabel('2026-11-14')}) 180.2 lb is a new low across 30 days`,
      facts: { value: 180.2, date: '2026-11-14', dateLabel: weekdayLabel('2026-11-14') } };
    const g = gathered({ body: { date: '2026-11-14', dateLabel: weekdayLabel('2026-11-14'), weightLb: 180.2, bodyFatPct: null, changeLb: null, previousDate: null } });
    const p = writerSystem(input(g, [weighIn]));
    const line = p.split('\n').find(l => l.startsWith('- [record]')) ?? '';
    expect(line).toMatch(/Saturday, Nov 14/);
    expect(line).not.toMatch(/Tuesday, Nov 17/);
  });

  it('R6: this test does not import the PM work-day module', () => {
    const src = fs.readFileSync(__filename, 'utf8');
    expect(src).not.toMatch(/from ['"][^'"]*work-day['"]/);
  });
});
