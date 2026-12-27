import { describe, expect, it } from 'vitest';
import { screenCovered, screensaverMode } from '../src/lib/daytime';

describe('the screensaver', () => {
  it('hides the page until it is touched', () => {
    expect(screenCovered('away', false)).toBe(true);
    expect(screenCovered('sleep', false)).toBe(true);
  });

  it('hides nothing once awake, so a riddle opens in school hours too', () => {
    expect(screenCovered('away', true)).toBe(false);
    expect(screenCovered('sleep', true)).toBe(false);
    expect(screenCovered(null, false)).toBe(false);
  });
});

describe('the school screensaver', () => {
  const windows = { wake: '07:30', dusk: '17:00', bedtime: '21:30', schoolStart: '09:00', schoolEnd: '15:00' };
  const friday = (h: number, m = 0) => new Date(2026, 11, 25, h, m);

  it('shows during school hours on a school day', () => {
    const cfg = { ...windows, schoolOut: '15:00' };
    expect([friday(8, 59), friday(9), friday(14, 59), friday(15)].map((t) => screensaverMode(t, cfg))).toEqual([null, 'away', 'away', null]);
  });

  it('ends early on a half day', () => {
    expect(screensaverMode(friday(13), { ...windows, schoolOut: '12:45' })).toBe(null);
  });

  it('stays away on a weekday without school, and still sleeps at night', () => {
    const cfg = { ...windows, schoolOut: null };
    expect([friday(10), friday(22)].map((t) => screensaverMode(t, cfg))).toEqual([null, 'sleep']);
  });
});
