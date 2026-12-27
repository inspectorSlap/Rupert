import { describe, it, expect } from 'vitest';
import type { Schedule } from '../src/lib/types';
import { firedInWindow, occurrencesBetween, nextOccurrence } from '../src/lib/schedule';
import { localDateString, localHour } from '../src/lib/time';

// Pure, deterministic unit tests (no emulator, no wall-clock) — every instant is
// an explicit UTC Date. These lock down the acceptance criterion:
// "RRULE activation flips `active` at the right LOCAL time incl. the DST edge."
//
// Reference (America/New_York, 2026): EST = UTC-5 (7am local = 12:00Z),
// EDT = UTC-4 (7am local = 11:00Z). DST begins Sun 2026-03-08, ends Sun 2026-11-01.

const TZ = 'America/New_York';
const DAILY_7AM = 'DTSTART:20260101T070000\nRRULE:FREQ=DAILY';
const WEEKDAYS_7AM = 'DTSTART:20260101T070000\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';

const sched = (rrule: string): Schedule => ({ rrule, tz: TZ });
const D = (iso: string) => new Date(iso);

describe('firedInWindow — wall-clock semantics', () => {
  it('fires daily 7am local at 12:00Z in winter (EST)', () => {
    const hit = firedInWindow(sched(DAILY_7AM), D('2026-01-15T11:59:30Z'), D('2026-01-15T12:00:30Z'));
    expect(hit).not.toBeNull();
    expect(hit!.toISOString()).toBe('2026-01-15T12:00:00.000Z');
    expect(localHour(hit!, TZ)).toBe(7);
    expect(localDateString(hit!, TZ)).toBe('2026-01-15');
  });

  it('does not fire when the minute window misses 7am', () => {
    const miss = firedInWindow(sched(DAILY_7AM), D('2026-01-15T12:00:30Z'), D('2026-01-15T12:30:00Z'));
    expect(miss).toBeNull();
  });

  it('treats `after` as EXCLUSIVE and `upTo` as INCLUSIVE (no double-fire across ticks)', () => {
    const s = sched(DAILY_7AM);
    // upTo exactly on the fire instant → included.
    expect(firedInWindow(s, D('2026-01-15T11:59:00Z'), D('2026-01-15T12:00:00Z'))).not.toBeNull();
    // after exactly on the fire instant → excluded (the previous tick already caught it).
    expect(firedInWindow(s, D('2026-01-15T12:00:00Z'), D('2026-01-15T12:00:59Z'))).toBeNull();
  });
});

describe('DST correctness — the same "7am" rule shifts UTC across the transition', () => {
  it('fires at 11:00Z in summer (EDT), not 12:00Z', () => {
    const s = sched(DAILY_7AM);
    const summer = firedInWindow(s, D('2026-07-15T10:59:30Z'), D('2026-07-15T11:00:30Z'));
    expect(summer).not.toBeNull();
    expect(summer!.toISOString()).toBe('2026-07-15T11:00:00.000Z');
    expect(localHour(summer!, TZ)).toBe(7);
    // 12:00Z in summer is 8am EDT — must NOT fire.
    expect(firedInWindow(s, D('2026-07-15T11:59:30Z'), D('2026-07-15T12:00:30Z'))).toBeNull();
  });

  it('winter fire is 12:00Z and summer fire is 11:00Z (same local 7am)', () => {
    const s = sched(DAILY_7AM);
    const w = firedInWindow(s, D('2026-01-15T11:59:00Z'), D('2026-01-15T12:01:00Z'));
    const su = firedInWindow(s, D('2026-07-15T10:59:00Z'), D('2026-07-15T11:01:00Z'));
    expect(w!.getUTCHours()).toBe(12);
    expect(su!.getUTCHours()).toBe(11);
    expect(localHour(w!, TZ)).toBe(7);
    expect(localHour(su!, TZ)).toBe(7);
  });

  it('spring-forward week: Fri before = 12:00Z, Mon after = 11:00Z', () => {
    const s = sched(DAILY_7AM);
    // DST begins Sun 2026-03-08.
    const friBefore = firedInWindow(s, D('2026-03-06T11:59:00Z'), D('2026-03-06T12:01:00Z'));
    const monAfter = firedInWindow(s, D('2026-03-09T10:59:00Z'), D('2026-03-09T11:01:00Z'));
    expect(friBefore!.toISOString()).toBe('2026-03-06T12:00:00.000Z');
    expect(monAfter!.toISOString()).toBe('2026-03-09T11:00:00.000Z');
  });

  it('fall-back week: Fri before = 11:00Z, Mon after = 12:00Z', () => {
    const s = sched(DAILY_7AM);
    // DST ends Sun 2026-11-01.
    const friBefore = firedInWindow(s, D('2026-10-30T10:59:00Z'), D('2026-10-30T11:01:00Z'));
    const monAfter = firedInWindow(s, D('2026-11-02T11:59:00Z'), D('2026-11-02T12:01:00Z'));
    expect(friBefore!.toISOString()).toBe('2026-10-30T11:00:00.000Z');
    expect(monAfter!.toISOString()).toBe('2026-11-02T12:00:00.000Z');
  });
});

describe('BYDAY — weekdays only', () => {
  it('fires on weekdays, skips the weekend', () => {
    const s = sched(WEEKDAYS_7AM);
    // 2026-01-16 Fri, -17 Sat, -18 Sun, -19 Mon (EST → 12:00Z).
    expect(firedInWindow(s, D('2026-01-16T11:59:00Z'), D('2026-01-16T12:01:00Z'))).not.toBeNull(); // Fri
    expect(firedInWindow(s, D('2026-01-17T11:59:00Z'), D('2026-01-17T12:01:00Z'))).toBeNull();     // Sat
    expect(firedInWindow(s, D('2026-01-18T11:59:00Z'), D('2026-01-18T12:01:00Z'))).toBeNull();     // Sun
    expect(firedInWindow(s, D('2026-01-19T11:59:00Z'), D('2026-01-19T12:01:00Z'))).not.toBeNull(); // Mon
  });
});

describe('occurrencesBetween — counts', () => {
  it('daily: 3 fires across a 3-day inclusive/exclusive window', () => {
    // after = 14th fire instant (exclusive) → 15,16,17 included.
    const hits = occurrencesBetween(sched(DAILY_7AM), D('2026-01-14T12:00:00Z'), D('2026-01-17T12:00:00Z'));
    expect(hits.map((d) => localDateString(d, TZ))).toEqual(['2026-01-15', '2026-01-16', '2026-01-17']);
  });

  it('weekdays: 6 fires across Fri→Fri spanning a weekend', () => {
    const hits = occurrencesBetween(sched(WEEKDAYS_7AM), D('2026-01-09T00:00:00Z'), D('2026-01-16T23:59:59Z'));
    expect(hits).toHaveLength(6); // Jan 9,12,13,14,15,16 (skips Sat/Sun 10,11)
  });
});

describe('nextOccurrence', () => {
  it('daily: next is tomorrow 7am', () => {
    const next = nextOccurrence(sched(DAILY_7AM), D('2026-01-15T12:00:01Z'));
    expect(next!.toISOString()).toBe('2026-01-16T12:00:00.000Z');
  });

  it('weekdays: Friday-after-fire jumps to Monday', () => {
    const next = nextOccurrence(sched(WEEKDAYS_7AM), D('2026-01-16T12:00:01Z'));
    expect(next!.toISOString()).toBe('2026-01-19T12:00:00.000Z');
  });
});
