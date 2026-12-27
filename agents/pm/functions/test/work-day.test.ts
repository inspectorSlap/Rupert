import { describe, it, expect } from 'vitest';
import {
  mergeIntervals, dayIntervals, meetingShape, levelVs, commsByDay, buildWorkDayReport, priorWeekdays, MIN_BASELINE_DAYS, usableReport, excludeCalendars, eventsPerCalendar,
  countByDay, localMidnight, mailDays, localDate,
} from '../src/swarm/work-day';
import type { CalendarEvent } from '../src/calendar/reader';

const ev = (date: string, s: string, e: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: `${date}-${s}`, title: 'x', start: `${date}T${s}:00-04:00`, end: `${date}T${e}:00-04:00`, attendees: [],
  isAllDay: false, calendarName: 'Work', isPrimary: true, ...extra,
});

const WED = '2026-10-14', THU = '2026-10-15';
const wed = [ev(WED, '09:30', '10:30'), ev(WED, '10:00', '11:00'), ev(WED, '11:00', '12:00', { isFreebusy: true }),
  ev(WED, '14:00', '14:45', { isFreebusy: true }), ev(WED, '15:30', '16:00', { isFreebusy: true }), ev(WED, '18:30', '19:30', { isFreebusy: true })];
const thu = [ev(THU, '09:00', '10:00'), ev(THU, '10:00', '11:00'), ev(THU, '11:00', '12:30'), ev(THU, '12:30', '14:00'),
  ev(THU, '14:30', '15:00'), ev(THU, '15:30', '16:00', { isFreebusy: true }), ev(THU, '17:00', '17:30', { isFreebusy: true })];

describe('meeting shape', () => {
  it('merges gaps of 15 minutes or less, not longer ones', () => {
    expect(mergeIntervals([[0, 60], [70, 100], [130, 140]], 15)).toEqual([[0, 100], [130, 140]]);
  });

  it('Thursday reads as one 5-hour block; Wednesday peaks at 2.5 hours', () => {
    const w = meetingShape(dayIntervals(wed, WED)), t = meetingShape(dayIntervals(thu, THU));
    expect(t.longestBlockMin).toBe(300);
    expect(w.longestBlockMin).toBe(150);
    expect(t.blocks[0]).toBe('09:00–14:00');
    expect(t.largestFreeMin).toBeLessThan(w.largestFreeMin);
  });

  it('the evening busy block (6:30–7:30 pm) is outside the work window', () => {
    expect(meetingShape(dayIntervals(wed, WED)).lastEnd).toBe('16:00');
  });

  it('a meeting mirrored as a busy block on another account counts once; holds and all-day events never count', () => {
    const iv = dayIntervals([ev(THU, '09:00', '10:00'), ev(THU, '09:00', '10:00', { isFreebusy: true, id: 'b' }),
      ev(THU, '11:00', '12:00', { isRupertHold: true }), { ...ev(THU, '00:00', '23:59'), isAllDay: true }], THU);
    expect(iv).toEqual([[540, 600]]);
  });
});

describe('levels against their own baseline', () => {
  it('abstains with too little history', () => {
    expect(levelVs(9, [1, 2]).level).toBe('no-baseline');
    expect(levelVs(9, Array(MIN_BASELINE_DAYS - 1).fill(3)).level).toBe('no-baseline');
  });

  it('reads 2× the normal at the top of the range as very heavy, and under half as light', () => {
    const hist = [3, 4, 4, 5, 5, 4, 3, 6, 4, 5];
    expect(levelVs(10, hist).level).toBe('very-heavy');
    expect(levelVs(4, hist).level).toBe('normal');
    expect(levelVs(1, hist).level).toBe('light');
  });
});

describe('client comms', () => {
  it('Rupert/Alert is monitor, created is create, updated is edit; dry runs never count; the last alert time is kept', () => {
    const at = (iso: string) => new Date(iso);
    const m = commsByDay([
      { action: 'monitor', at: at('2026-10-14T13:00:00Z') }, { action: 'monitor', at: at('2026-10-15T01:05:00Z') },
      { action: 'create', at: at('2026-10-14T14:00:00Z') }, { action: 'create', at: at('2026-10-14T15:00:00Z'), dryRun: true },
      { action: 'edit', at: at('2026-10-14T16:00:00Z') },
    ]);
    expect(m.get(WED)).toEqual({ alerts: 2, created: 1, updated: 1, lastAlertMin: 21 * 60 + 5 });
  });
});

describe('report', () => {
  it('reports yesterday and today against prior weekdays, with times only', () => {
    const hist = priorWeekdays(WED, 10).flatMap(d => [ev(d, '09:00', '10:00'), ev(d, '14:00', '15:00')]);
    const r = buildWorkDayReport(new Date('2026-10-15T09:30:00Z'), [...hist, ...wed, ...thu], new Map());
    expect(r.yesterday.date).toBe(WED);
    expect(r.today.date).toBe(THU);
    expect(r.today.meetings.longestBlockLevel.level).toBe('very-heavy');
    expect(JSON.stringify(r)).not.toContain('"title"');
  });
});

describe('the cached report the heartbeat sends', () => {
  const r = buildWorkDayReport(new Date('2026-10-22T14:00:00Z'), [], new Map());
  it('is used while it is for today and fresh', () => {
    expect(usableReport(r, new Date('2026-10-22T15:30:00Z'))).toBe(r);
  });
  it('a stale report or yesterday\'s report is not sent (Life abstains)', () => {
    expect(usableReport(r, new Date('2026-10-22T16:30:00Z'))).toBeNull();
    expect(usableReport(r, new Date('2026-10-23T10:00:00Z'))).toBeNull();
    expect(usableReport(undefined, new Date())).toBeNull();
  });
});

describe('personal calendars are not work', () => {
  const evs = [ev(THU, '15:00', '15:30', { calendarName: 'Robin Personal', isFreebusy: true }), ev(THU, '09:00', '10:00', { calendarName: 'Work' })];
  it('an excluded calendar (a personal calendar) never counts as a meeting', () => {
    expect(excludeCalendars(evs, ['personal']).map(e => e.calendarName)).toEqual(['Work']);
    expect(excludeCalendars(evs, [])).toHaveLength(2);
  });
  it('counts timed events per calendar for the operator', () => {
    expect(eventsPerCalendar(evs)).toEqual({ 'Robin Personal': 1, Work: 1 });
  });
});

describe('mail the classifier never sees', () => {
  const TUE = '2026-12-08', MIDWEEK = '2026-12-09', now = new Date('2026-12-10T12:00:00Z');
  const base = priorWeekdays(MIDWEEK, 30);

  it('reads inbox and sent against their own weekdays: a 40-email day is heavy where the classifier saw one', () => {
    const inbox = new Map([...base.map(d => [d, 10] as [string, number]), [MIDWEEK, 40]]);
    const sent = new Map([...base.map(d => [d, 8] as [string, number]), [MIDWEEK, 10]]);
    const r = buildWorkDayReport(now, [], new Map([[MIDWEEK, { alerts: 1, created: 1, updated: 4, lastAlertMin: 600 }]]), { inbox, sent });
    expect(r.yesterday.date).toBe(MIDWEEK);
    expect(r.yesterday.inbox).toEqual({ count: 40, level: expect.objectContaining({ level: 'very-heavy', median: 10 }) });
    expect(r.yesterday.sent?.level.level).toBe('heavy');
    expect(r.yesterday.updated.count).toBe(4);
  });

  it('a source that could not be read is left out, never reported as zero mail', () => {
    const r = buildWorkDayReport(now, [], new Map(), { inbox: null, sent: new Map([[MIDWEEK, 3]]) });
    expect(r.yesterday.inbox).toBeUndefined();
    expect(r.yesterday.sent?.count).toBe(3);
    expect('inbox' in r.yesterday).toBe(false);
  });

  it('counts by ET day: 9 pm ET belongs to that day, not the next', () => {
    const m = countByDay([new Date('2026-12-09T02:00:00Z'), new Date('2026-12-09T14:00:00Z'), null]);
    expect(m.get(TUE)).toBe(1);
    expect(m.get(MIDWEEK)).toBe(1);
  });

  it('midnight ET is right on both sides of daylight saving', () => {
    expect(localMidnight('2026-12-09').toISOString()).toBe('2026-12-09T05:00:00.000Z');
    expect(localMidnight('2026-10-14').toISOString()).toBe('2026-10-14T04:00:00.000Z');
    expect(localMidnight('2026-11-01').toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(localDate(localMidnight('2026-03-08'))).toBe('2026-03-08');
  });

  it('needs yesterday and its 30 baseline weekdays, oldest first', () => {
    const days = mailDays('2026-12-10');
    expect(days).toHaveLength(31);
    expect(days[30]).toBe(MIDWEEK);
    expect(days[0] < days[29]).toBe(true);
  });
});
