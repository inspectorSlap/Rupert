import { describe, it, expect } from 'vitest';
import { resolveEventTime, isNaiveIso, localWallOf, zoneLabel } from '../src/calendar/wall-time';
import { fmtDateTime, fmtTime } from '../src/utils/date';
import { checkWeekday } from '../src/calendar/weekday-guard';

const NY = 'America/New_York';
const LA = 'America/Los_Angeles';

describe('the screenshot case', () => {
  it('"10am Sunday" previews as 10:00 – 10:30 AM ET, not 6:00 AM', () => {
    const start = resolveEventTime('2026-10-11T10:00:00', NY);
    const end   = resolveEventTime('2026-10-11T10:30:00', NY);
    expect(`${fmtDateTime(start.iso, NY)} – ${fmtTime(end.iso, NY)} ${zoneLabel(NY, start.instant)}`)
      .toBe('Sun, Oct 11, 10:00 AM – 10:30 AM ET');
  });

  it('the formatters themselves never read a naive string as UTC', () => {
    expect(fmtDateTime('2026-10-11T10:00:00')).toBe('Sun, Oct 11, 10:00 AM');
    expect(fmtTime('2026-10-11T10:30:00')).toBe('10:30 AM');
  });

  it('what is booked equals what is previewed (Google/Zoom get local + tz)', () => {
    const r = resolveEventTime('2026-10-11T10:00:00', NY);
    expect(r.local).toBe('2026-10-11T10:00:00');
    expect(r.iso).toBe('2026-10-11T14:00:00.000Z');
  });
});

describe('resolveEventTime', () => {
  it('naive wall time resolves in the given zone, DST-correct', () => {
    expect(resolveEventTime('2026-12-01T10:00', NY).iso).toBe('2026-12-01T15:00:00.000Z');
    expect(resolveEventTime('2026-03-08T10:00', NY).iso).toBe('2026-03-08T14:00:00.000Z');
    expect(resolveEventTime('2026-10-11T10:00:00', LA).iso).toBe('2026-10-11T17:00:00.000Z');
  });

  it('an explicit Z or offset is honoured as that instant, re-expressed as local wall time', () => {
    expect(resolveEventTime('2026-10-11T14:00:00Z', NY).local).toBe('2026-10-11T10:00:00');
    expect(resolveEventTime('2026-10-11T10:00:00-04:00', NY).local).toBe('2026-10-11T10:00:00');
    expect(resolveEventTime('2026-10-11T14:00:00.000Z', LA).local).toBe('2026-10-11T07:00:00');
  });

  it('rejects anything that is not an ISO datetime', () => {
    expect(() => resolveEventTime('10am Sunday', NY)).toThrow();
    expect(() => resolveEventTime('', NY)).toThrow();
  });

  it('isNaiveIso / localWallOf / zoneLabel', () => {
    expect(isNaiveIso('2026-10-11T10:00:00')).toBe(true);
    expect(isNaiveIso('2026-10-11T10:00:00Z')).toBe(false);
    expect(isNaiveIso('2026-10-11T10:00:00+01:00')).toBe(false);
    expect(localWallOf(new Date('2026-10-11T04:00:00Z'), NY)).toBe('2026-10-11T00:00:00');
    expect(zoneLabel(NY)).toBe('ET');
    expect(zoneLabel(LA)).toBe('PT');
  });
});

describe('weekday guard on the resolved instant', () => {
  it('an early-morning time keeps its own weekday (naive-as-UTC would roll back a day)', () => {
    const r = resolveEventTime('2026-10-11T01:00:00', NY);
    expect(checkWeekday('book Sunday at 1am', r.iso, NY).match).toBe(true);
  });
});
