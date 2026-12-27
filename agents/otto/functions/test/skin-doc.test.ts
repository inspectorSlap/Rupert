import { describe, it, expect } from 'vitest';
import { bboxToRect, buildSkinDoc } from '../src/swarm/skin-doc';
import { SKIN_VAR_KEYS } from '../src/swarm/skin-palette';
import type { SkinPlan } from '../src/swarm/compose-skin';

const PLAN: SkinPlan = {
  safe: true,
  name: 'Meta Knight Midnight Wings',
  subject: { label: 'Meta Knight', franchise: 'Kirby', facing: 'left', bbox: { x: 0.05, y: 0.06, w: 0.91, h: 0.88 } },
  palette: { bgHex: '#140B2E', primaryHex: '#E8D84A', accentHexes: ['#6B4FC9', '#8E3FB5'], mood: 'dark' },
  placement: { slot: 'hero', flip: true, intensity: 0.55 },
  companion: { character: 'Kirby', note: 'puffball sidekick' },
};

const DATA_URL = 'data:image/webp;base64,AAAA';

describe('buildSkinDoc', () => {
  it('produces the kiosk Skin shape with full day+night palettes and a single hero graphic', () => {
    const doc = buildSkinDoc(PLAN, DATA_URL, { now: 1000 });
    expect(doc.id).toBe('custom');
    expect(doc.safe).toBe(true);
    expect(doc.composedAt).toBe(1000);
    expect(Object.keys(doc.day).sort()).toEqual([...SKIN_VAR_KEYS].sort());
    expect(Object.keys(doc.night).sort()).toEqual([...SKIN_VAR_KEYS].sort());
    expect(doc.graphics).toHaveLength(1);
    expect(doc.graphics[0]).toMatchObject({ slot: 'hero', src: DATA_URL });
  });

  it('bakes the flip (stores flip:false so the kiosk never mirrors the already-mirrored pixels)', () => {
    const doc = buildSkinDoc(PLAN, DATA_URL, { now: 1 });
    expect(doc.graphics[0].flip).toBe(false);
  });

  it('floors + boosts hero intensity so the subject reads (0.5 was too faint)', () => {
    const faint = buildSkinDoc({ ...PLAN, placement: { ...PLAN.placement, intensity: 0.4 } }, DATA_URL, { now: 1 });
    expect(faint.graphics[0].intensity).toBeGreaterThanOrEqual(0.5);
    expect(faint.graphics[0].intensity).toBeLessThanOrEqual(0.82);
    // hero gets a +0.12 nudge over the plan value, clamped.
    const mid = buildSkinDoc({ ...PLAN, placement: { ...PLAN.placement, intensity: 0.55 } }, DATA_URL, { now: 1 });
    expect(mid.graphics[0].intensity).toBeCloseTo(0.67, 2);
  });

  it('derives name + blurb and truncates long ones', () => {
    const doc = buildSkinDoc(PLAN, DATA_URL, { now: 1 });
    expect(doc.name).toBe('Meta Knight Midnight Wings');
    expect(doc.blurb).toBe('with Kirby');
    const noComp = buildSkinDoc({ ...PLAN, companion: null }, DATA_URL, { now: 1 });
    expect(noComp.blurb).toBe('Kirby'); // falls back to franchise
    const longName = 'x'.repeat(60);
    expect(buildSkinDoc({ ...PLAN, name: longName }, DATA_URL, { now: 1 }).name).toHaveLength(40);
  });
});

describe('bboxToRect', () => {
  it('converts fractional bbox to a pixel rect', () => {
    expect(bboxToRect({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, 1000, 500)).toEqual({ left: 100, top: 100, width: 500, height: 200 });
  });

  it('clamps an over-wide / out-of-range bbox to stay inside the image', () => {
    const r = bboxToRect({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 100, 100);
    expect(r.left).toBe(90);
    expect(r.top).toBe(90);
    expect(r.left + r.width).toBeLessThanOrEqual(100);
    expect(r.top + r.height).toBeLessThanOrEqual(100);
    expect(r.width).toBeGreaterThanOrEqual(1);
    expect(r.height).toBeGreaterThanOrEqual(1);
  });

  it('never returns a zero-size crop even for a degenerate bbox', () => {
    const r = bboxToRect({ x: 0, y: 0, w: 0, h: 0 }, 800, 600);
    expect(r.width).toBeGreaterThanOrEqual(1);
    expect(r.height).toBeGreaterThanOrEqual(1);
  });
});
