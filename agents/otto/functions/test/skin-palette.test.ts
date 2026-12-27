import { describe, it, expect } from 'vitest';
import { buildPalette, SKIN_VAR_KEYS, type PlanPalette } from '../src/swarm/skin-palette';

/** The sonnet-5-5 plan palette for Meta Knight (from the verified probe). */
const MK: PlanPalette = {
  bgHex: '#140B2E',
  primaryHex: '#E8D84A', // gold
  accentHexes: ['#6B4FC9', '#8E3FB5', '#B9A3E8'],
  mood: 'dark',
};

/** Lightness 0–1 of a #rrggbb (HSL L). */
function lightnessOf(hex: string): number {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
}
/** Hue 0–360 of a #rrggbb. */
function hueOf(hex: string): number {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

describe('buildPalette', () => {
  it('emits exactly the kiosk SKIN_VARS token set for both day and night', () => {
    const { day, night } = buildPalette(MK);
    const expected = [...SKIN_VAR_KEYS].sort();
    expect(Object.keys(day).sort()).toEqual(expected);
    expect(Object.keys(night).sort()).toEqual(expected);
  });

  it('night is a deep dark palette; day is a soft light one (both breathe the base theme)', () => {
    const { day, night } = buildPalette(MK);
    // Night: dark surfaces, near-white ink.
    expect(lightnessOf(night['--bg'])).toBeLessThan(0.15);
    expect(lightnessOf(night['--panel'])).toBeLessThan(0.3);
    expect(lightnessOf(night['--ink'])).toBeGreaterThan(0.8);
    // Day: light surfaces, dark ink.
    expect(lightnessOf(day['--bg'])).toBeGreaterThan(0.9);
    expect(day['--panel']).toBe('#ffffff');
    expect(lightnessOf(day['--ink'])).toBeLessThan(0.3);
  });

  it('--cyan carries the iconic primary hue, bright on dark and readable on light', () => {
    const { day, night } = buildPalette(MK);
    const goldHue = hueOf('#E8D84A'); // ~52°
    expect(Math.abs(hueOf(night['--cyan']) - goldHue)).toBeLessThan(12);
    expect(Math.abs(hueOf(day['--cyan']) - goldHue)).toBeLessThan(12);
    expect(lightnessOf(night['--cyan'])).toBeGreaterThan(0.5); // pops on dark
    expect(lightnessOf(day['--cyan'])).toBeLessThan(0.5); // reads on white
  });

  it('keeps --lime green and --amber amber (functional roles survive any palette)', () => {
    const { night } = buildPalette(MK);
    expect(hueOf(night['--lime'])).toBeGreaterThan(90);
    expect(hueOf(night['--lime'])).toBeLessThan(165);
    expect(hueOf(night['--amber'])).toBeGreaterThan(25);
    expect(hueOf(night['--amber'])).toBeLessThan(55);
  });

  it('every value is a valid #hex or rgba() string', () => {
    const { day, night } = buildPalette(MK);
    const ok = (v: string): boolean => /^#[0-9a-f]{6}$/.test(v) || /^rgba\(\d+, \d+, \d+, [0-9.]+\)$/.test(v) || v.startsWith('0 0 ');
    for (const v of [...Object.values(day), ...Object.values(night)]) expect(ok(v), v).toBe(true);
  });

  it('does not throw on a junk palette — invalid hexes fall back', () => {
    const junk: PlanPalette = { bgHex: 'not-a-color', primaryHex: '#zzz', accentHexes: [], mood: 'light' };
    const { day, night } = buildPalette(junk);
    expect(Object.keys(night).sort()).toEqual([...SKIN_VAR_KEYS].sort());
    expect(lightnessOf(day['--bg'])).toBeGreaterThan(0.9);
  });
});
