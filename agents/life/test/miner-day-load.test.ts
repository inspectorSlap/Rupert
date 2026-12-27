import { vi } from 'vitest';
vi.mock('../src/profile/settings', async (original) => {
  const { settings } = await original<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, possessivePronoun: 'his', static: { ...settings.static, timezone: 'America/New_York' }, stepInstrumentChange: '2026-09-01' } };
});
import { describe, it, expect } from 'vitest';
import { parseWorkDay, overallLoad, readDayLoad, formatDayLoad, clock } from '../src/miner/day-load';

const lv = (level: string, median: number | null = 2, p90: number | null = 4) => ({ level, median, p90, days: 30 });
const meetings = (o: Partial<Record<string, unknown>> = {}) => ({
  count: 3, hours: 2, longestBlockMin: 60, largestFreeMin: 240, firstStart: '09:00', lastEnd: '15:00', blocks: ['09:00–10:00'],
  hoursLevel: lv('normal'), longestBlockLevel: lv('normal', 90, 150), ...o,
});
const workDay = (today = '2026-10-23', o: { yMeet?: object; tMeet?: object; alerts?: object; created?: object } = {}) => ({
  computedAt: `${today}T09:00:00Z`,
  yesterday: { date: '2026-10-22', weekend: false, meetings: meetings(o.yMeet),
    alerts: { count: 4, lastAt: '09:05', level: lv('normal', 4, 6), ...o.alerts }, created: { count: 0, level: lv('normal', 1, 3), ...o.created } },
  today: { date: today, weekend: false, meetings: meetings(o.tMeet) },
});
const work = (level: string, commits = 5) => ({ yesterday: '2026-10-22', commits, busy: { level, median: 6, p90: 15, max: 40, maxDay: null, days: 60 } }) as any;

describe('parseWorkDay', () => {
  it('accepts the report computed for the brief day', () => {
    expect(parseWorkDay(workDay(), '2026-10-23')).not.toBeNull();
  });
  it('a stale or malformed report is no data (abstain)', () => {
    expect(parseWorkDay(workDay('2026-10-22'), '2026-10-23')).toBeNull();
    expect(parseWorkDay({ today: { date: '2026-10-23' } }, '2026-10-23')).toBeNull();
    expect(parseWorkDay(null, '2026-10-23')).toBeNull();
  });
});

describe('overallLoad — effort adds up', () => {
  it('one very heavy kind, or two heavy kinds, is a very heavy day', () => {
    expect(overallLoad(['very-heavy', 'normal', 'normal', 'light'])).toBe('very-heavy');
    expect(overallLoad(['heavy', 'heavy', 'normal', 'light'])).toBe('very-heavy');
  });
  it('one heavy kind is a heavy day, whatever the commits say', () => {
    expect(overallLoad(['heavy', 'normal', 'normal', 'light'])).toBe('heavy');
  });
  it('light only when every kind read light and none is missing', () => {
    expect(overallLoad(['light', 'light', 'light', 'light'])).toBe('light');
    expect(overallLoad(['light', null, 'light', 'light'])).toBe('normal');
  });
  it('nothing readable abstains', () => {
    expect(overallLoad([null, null])).toBeNull();
  });
});

describe('readDayLoad', () => {
  it('Thu 10-22: a 5-hour unbroken block makes the day very heavy even with light commits', () => {
    const wd = workDay('2026-10-23', { yMeet: { count: 8, hours: 6, longestBlockMin: 300, blocks: ['08:00–13:00', '13:30–14:30'], longestBlockLevel: lv('very-heavy', 90, 150) } });
    const d = readDayLoad('2026-10-23', wd, work('light', 1), []);
    expect(d.yesterday.overall).toBe('very-heavy');
    expect(d.yesterday.heavyKinds).toEqual(['meetings']);
    const text = formatDayLoad(d);
    expect(text).toMatch(/longest unbroken block 5 h \(8:00 AM–1:00 PM\) — VERY HEAVY/);
    expect(text).not.toMatch(/Overall: LIGHT/);
  });
  it('client comms at twice his usual read at his level of abstraction', () => {
    const d = readDayLoad('2026-10-23', workDay('2026-10-23', { alerts: { count: 9, lastAt: '21:05', level: lv('very-heavy', 4, 6) } }), work('typical'), []);
    expect(formatDayLoad(d)).toMatch(/Rupert\/Alert\): 9 — VERY HEAVY \(2.3× his usual 4\), the last at 9:05 PM/);
  });
  it("without PM's analytics it says NO DATA and the overall read abstains — commits alone never decide", () => {
    const d = readDayLoad('2026-10-23', null, work('light', 1), []);
    expect(d.yesterday.overall).toBeNull();
    expect(formatDayLoad(d)).toMatch(/NO DATA/);
    expect(formatDayLoad(d)).toMatch(/CAN'T TELL/);
  });
  it("names the squeeze between today's last work meeting and pickup", () => {
    const d = readDayLoad('2026-10-23', workDay('2026-10-23', { tMeet: { lastEnd: '13:00' } }), work('typical'),
      [{ title: 'Child: Pickup', when: '1:15 PM', start: '2026-10-23T13:15:00-04:00', allDay: false }]);
    expect(d.today.lines.join('\n')).toMatch(/Last work meeting ends 1:00 PM; next personal commitment "Child: Pickup" at 1:15 PM — 15 min between them/);
  });
  it('never carries a meeting title or client name — PM sends times only', () => {
    expect(formatDayLoad(readDayLoad('2026-10-23', workDay(), work('typical'), []))).not.toMatch(/title/i);
  });
});

describe('carried-forward yesterday level in today\'s shape', () => {
  const todayShape = (text: string) => text.split("TODAY'S SHAPE:")[1].split('\n').filter(Boolean);
  it('today states yesterday\'s heavy level as carried forward', () => {
    const wd = workDay('2026-10-23', { yMeet: { longestBlockLevel: lv('heavy', 90, 150) } });
    const text = formatDayLoad(readDayLoad('2026-10-23', wd, work('typical'), []));
    expect(todayShape(text)[0]).toBe('- Carried from yesterday: HEAVY');
  });
  it('very heavy yesterday is carried forward as VERY HEAVY', () => {
    const wd = workDay('2026-10-23', { yMeet: { longestBlockLevel: lv('very-heavy', 90, 150) } });
    const text = formatDayLoad(readDayLoad('2026-10-23', wd, work('typical'), []));
    expect(todayShape(text)[0]).toBe('- Carried from yesterday: VERY HEAVY');
  });
  it("today's shape never prints its own overall or light/heavy/normal label", () => {
    const wd = workDay('2026-10-23', { yMeet: { longestBlockLevel: lv('very-heavy', 90, 150) }, tMeet: { longestBlockLevel: lv('light', 90, 150), longestBlockMin: 60 } });
    const lines = todayShape(formatDayLoad(readDayLoad('2026-10-23', wd, work('light', 1), [])));
    expect(lines[0]).toBe('- Carried from yesterday: VERY HEAVY');
    expect(lines.slice(1).join('\n')).not.toMatch(/LIGHT|normal|HEAVY|Overall/);
  });
  it('with no PM data the carried line says NO DATA, not a guessed level', () => {
    const text = formatDayLoad(readDayLoad('2026-10-23', null, work('light', 1), []));
    expect(todayShape(text)[0]).toMatch(/^- Carried from yesterday: NO DATA/);
    expect(todayShape(text)[0]).not.toMatch(/LIGHT|normal|HEAVY/);
  });
  it('the YESTERDAY\'S LOAD header carries the weekday and date when given a label', () => {
    const d = readDayLoad('2026-10-23', workDay(), work('typical'), []);
    expect(formatDayLoad(d, 'Monday, Nov 16')).toMatch(/^YESTERDAY'S LOAD \(Monday, Nov 16\):\n/);
  });
  it('without a label the header falls back to the ISO date', () => {
    const d = readDayLoad('2026-10-23', workDay(), work('typical'), []);
    expect(formatDayLoad(d)).toMatch(/^YESTERDAY'S LOAD \(2026-10-22\):\n/);
  });
});

describe('clock', () => {
  it('formats 24h ET times for the card', () => {
    expect(clock('00:30')).toBe('12:30 AM');
    expect(clock('13:05')).toBe('1:05 PM');
  });
});
