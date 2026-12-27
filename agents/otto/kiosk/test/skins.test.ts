import { describe, it, expect } from 'vitest';
import { SKINS, SKIN_VARS, getSkin, swatchOf, type Mood } from '../src/lib/skins';

const MOODS: Mood[] = ['day', 'night'];

describe('skins registry', () => {
  it('has unique ids and Classic first', () => {
    const ids = SKINS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SKINS[0].id).toBe('classic');
  });

  it('Classic overrides nothing in either mode (falls back to the mood theme)', () => {
    expect(Object.keys(getSkin('classic').day)).toHaveLength(0);
    expect(Object.keys(getSkin('classic').night)).toHaveLength(0);
  });

  it('every real skin defines the full token set for BOTH day and night', () => {
    for (const skin of SKINS.filter((s) => s.id !== 'classic')) {
      for (const mood of MOODS) {
        for (const v of SKIN_VARS) {
          expect(skin[mood][v], `${skin.id}.${mood} is missing ${v}`).toBeTruthy();
        }
      }
    }
  });

  it('a swatch always resolves its colors in both modes (Classic uses the defaults)', () => {
    for (const skin of SKINS) {
      for (const mood of MOODS) {
        const sw = swatchOf(skin, mood);
        for (const c of Object.values(sw)) expect(c).toBeTruthy();
      }
    }
  });

  it('day and night actually differ for a real skin', () => {
    const galaxy = getSkin('galaxy');
    expect(galaxy.day['--bg']).not.toBe(galaxy.night['--bg']);
  });

  it('getSkin falls back to Classic for an unknown id', () => {
    expect(getSkin('nope').id).toBe('classic');
  });
});
