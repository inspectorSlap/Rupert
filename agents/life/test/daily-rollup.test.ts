import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { summarizeNightFromEvents } from '../src/research/solar-overnight';
import { etDayBounds, dailyWork, dailyWeather, dailySolar, dailyCalendar, dailyAiUsage } from '../src/signals/derive/daily';
import { DAILY_IDS } from '../src/signals/registry';
import { SANDBOX_DATA_SOURCES } from '../src/analysis/inputs';

describe('night/day summarizer: a log gap is unknown time, never phantom firing (synthetic gap)', () => {
  const transitions = [
    { at: '2026-10-09T08:42:15.921Z', from: 'armed',      to: 'sustaining' },
    { at: '2026-10-09T09:44:04.717Z', from: 'sustaining', to: 'firing' },
    { at: '2026-10-10T17:22:04.961Z', from: 'armed',      to: 'sustaining' },
    { at: '2026-10-10T18:24:03.979Z', from: 'sustaining', to: 'firing' },
    { at: '2026-10-10T19:26:12.677Z', from: 'firing',     to: 'cooling' },
    { at: '2026-10-10T22:30:35.435Z', from: 'cooling',    to: 'armed' },
  ].map(t => ({ ...t, ruleId: 'bz-sustained', kind: 'transition' as const })) as any[];
  const { start, end } = etDayBounds('2026-10-10');
  const day = summarizeNightFromEvents({ transitions, rules: [{ id: 'bz-sustained', label: 'x', dataPoint: 'bz' }], windowStart: start, windowEnd: end })['bz-sustained'];

  it('counts only the real 62-minute fire', () => {
    expect(day.firingMinutes).toBe(62);
    expect(day.fires).toBe(1);
  });
  it('reports the state the engine recorded, not the stale carried one', () => {
    expect(day.stateAtStart).toBe('armed');
    expect(day.stateAtEnd).toBe('armed');
  });
  it('without `from` (old records) it falls back to carrying state — the gap guard needs `from`', () => {
    const noFrom = transitions.map(({ from: _f, ...t }) => t);
    const d = summarizeNightFromEvents({ transitions: noFrom, rules: [{ id: 'bz-sustained', label: 'x', dataPoint: 'bz' }], windowStart: start, windowEnd: end })['bz-sustained'];
    expect(d.firingMinutes).toBeGreaterThan(62);
  });
});

describe('both event readers pass the recorded `from` state to the summarizer', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  for (const f of ['signals/daily.ts', 'research/solar-overnight-store.ts']) {
    it(f, () => expect(src(f)).toMatch(/from:\s*d\.get\('from'\)/));
  }
});

describe('etDayBounds (DST-safe ET days)', () => {
  it('a normal EDT day is 24 h from 04:00Z', () => {
    const { start, end } = etDayBounds('2026-10-10');
    expect(start.toISOString()).toBe('2026-10-10T04:00:00.000Z');
    expect(end.getTime() - start.getTime()).toBe(24 * 3600e3);
  });
  it('the fall-back day is 25 h', () => {
    const { start, end } = etDayBounds('2026-11-01');
    expect(end.getTime() - start.getTime()).toBe(25 * 3600e3);
  });
});

describe('dailyWork', () => {
  const commits = [
    { at: '2026-10-04T15:05:52Z', repo: 'sample-org/project', account: 'project' },
    { at: '2026-10-05T02:57:20Z', repo: 'sample-org/project', account: 'project' },
    { at: '2026-10-05T05:30:00Z', repo: 'sample-user/calendar', account: 'personal' },
  ];
  const d = dailyWork(commits, '2026-10-04');
  it('buckets a 01:30 ET commit into the previous work day and counts it as late night', () => {
    expect(d.commits).toBe(3);
    expect(d.lateNightCommits).toBeGreaterThanOrEqual(1);
    expect(d.lastCommitLocal).toBe('01:30');
  });
  it('an after-midnight last commit is > 1440 minutes into the work day', () => {
    expect(d.lastCommitMinute).toBe(1440 + 90);
  });
  it('splits by workspace', () => {
    expect(d.byWorkspace).toEqual({ project: 2, personal: 1 });
  });
});

describe('no readings → null metrics, never zeros', () => {
  it('weather', () => {
    const w = dailyWeather([]);
    expect(w.readings).toBe(0);
    expect(w.tempMeanF).toBeNull();
    expect(w.pressureRangeHpa).toBeNull();
  });
  it('solar: rule minutes are null when the event log does not cover the day', () => {
    const s = dailySolar({ kp: [3], bz: [-6, 2], wind: [], bzRules: [{ id: 'bz-sustained', fireValue: -5 }], ruleNights: null });
    expect(s.ruleFiringMinutes).toBeNull();
    expect(s.windMean).toBeNull();
    expect(s.bzBelowShare['bz-sustained']).toBe(0.5);
  });
  it('ai-usage', () => {
    expect(dailyAiUsage([]).weeklyPctMax).toBeNull();
  });
});

describe('dailyCalendar', () => {
  it('an all-day event (exclusive end date) lands on its own day only', () => {
    const ev = [{ title: 'Trip', start: '2026-10-12', end: '2026-10-13', isAllDay: true }];
    expect(dailyCalendar(ev, '2026-10-12', 'x').allDayEvents).toBe(1);
    expect(dailyCalendar(ev, '2026-10-13', 'x').allDayEvents).toBe(0);
  });
  it('timed minutes and first/last local times', () => {
    const ev = [
      { title: 'Pickup', start: '2026-10-13T15:00:00-04:00', end: '2026-10-13T15:30:00-04:00' },
      { title: 'Call', start: '2026-10-13T09:00:00-04:00', end: '2026-10-13T10:00:00-04:00' },
    ];
    const c = dailyCalendar(ev, '2026-10-13', 'x');
    expect(c.timedMinutes).toBe(90);
    expect(c.firstStartLocal).toBe('09:00');
    expect(c.lastEndLocal).toBe('15:30');
  });
});

describe('structural: every daily signal is derivable, sandbox-visible, and published only by the signal layer', () => {
  const SRC = path.join(__dirname, '..', 'src');
  const daily = fs.readFileSync(path.join(SRC, 'signals', 'daily.ts'), 'utf8');
  it('DAILY_IDS covers the latest-keyed signals Phase 0 needs', () => {
    expect([...DAILY_IDS].sort()).toEqual(['ai-usage', 'calendar', 'life-events', 'printer', 'solar', 'weather', 'work-activity', 'workload']);
  });
  for (const id of DAILY_IDS) {
    it(`${id}: has a deriveDaily case and is a sandbox source`, () => {
      expect(daily).toContain(`case '${id}':`);
      expect(SANDBOX_DATA_SOURCES as readonly string[]).toContain(id);
    });
  }
  it('publishDailyOutput / runDailyRollups are imported nowhere outside the signal layer (signals/, ingest/)', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []);
    const offenders = walk(SRC).filter(f => !f.includes(`${path.sep}signals${path.sep}`) && !f.includes(`${path.sep}ingest${path.sep}`))
      .filter(f => /publishDailyOutput|from '.*signals\/daily'/.test(fs.readFileSync(f, 'utf8')))
      .filter(f => !f.endsWith(`${path.sep}index.ts`));
    expect(offenders.map(f => path.relative(SRC, f))).toEqual([]);
  });
});

describe('life events (Operator\'s ground truth)', async () => {
  const { parseLifeEvent, daysCovered, parseEventEnd } = await import('../src/ingest/life-events');
  const now = new Date('2026-10-11T15:00:00Z');
  it('accepts a month-long event in the supplied words', () => {
    const e = parseLifeEvent({ kind: 'pain', label: 'my feet hurt after walking', start: '2026-07-01', end: '2026-07-31', severity: 3 }, now);
    expect(e).toMatchObject({ kind: 'pain', start: '2026-07-01', end: '2026-07-31', severity: 3 });
    expect(daysCovered(e, now)).toHaveLength(31);
  });
  it('an ongoing event (no end) covers through today', () => {
    expect(daysCovered({ start: '2026-10-09', end: null }, now)).toEqual(['2026-10-09', '2026-10-10', '2026-10-11']);
  });
  it.each([
    [{ kind: 'vibes', label: 'x', start: '2026-07-01' }, /kind/],
    [{ kind: 'pain', label: '', start: '2026-07-01' }, /label/],
    [{ kind: 'pain', label: 'x', start: 'July' }, /YYYY-MM-DD/],
    [{ kind: 'pain', label: 'x', start: '2026-07-31', end: '2026-07-01' }, /before start/],
    [{ kind: 'pain', label: 'x', start: '2026-12-01' }, /future/],
    [{ kind: 'pain', label: 'x', start: '2026-07-01', severity: 7 }, /severity/],
  ])('rejects bad input %#', (input, msg) => {
    expect(() => parseLifeEvent(input, now)).toThrow(msg);
  });
  it('an ongoing event can be ended ("I feel better than last week")', () => {
    expect(parseEventEnd('2026-10-09', '2026-10-10', now)).toBe('2026-10-10');
    expect(() => parseEventEnd('2026-10-09', '2026-10-08', now)).toThrow(/before the event's start/);
    expect(() => parseEventEnd('2026-10-09', '2026-10-12', now)).toThrow(/future/);
    expect(() => parseEventEnd('2026-10-09', 'last week', now)).toThrow(/YYYY-MM-DD/);
  });
  it('retraction never deletes: the ingest has no delete call', () => {
    expect(fs.readFileSync(path.join(__dirname, '..', 'src', 'ingest', 'life-events.ts'), 'utf8')).not.toMatch(/\.delete\(/);
  });
});
