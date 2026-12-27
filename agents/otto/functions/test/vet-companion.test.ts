import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SkinPlan } from '../src/swarm/compose-skin';

vi.mock('../src/swarm/compose-skin', () => ({ composeSkin: vi.fn() }));
import { composeSkin } from '../src/swarm/compose-skin';
import { vetCompanion, labelMatches } from '../src/swarm/vet-companion';

const planWith = (over: { label?: string; franchise?: string | null; safe?: boolean }): SkinPlan => ({
  safe: over.safe ?? true,
  name: 'x',
  subject: { label: over.label ?? 'Kirby', franchise: over.franchise ?? 'Kirby', facing: 'front', bbox: { x: 0, y: 0, w: 1, h: 1 } },
  palette: { bgHex: '#111111', primaryHex: '#eeeeee', accentHexes: [], mood: 'dark' },
  placement: { slot: 'corner', flip: false, intensity: 0.6 },
  companion: null,
});

beforeEach(() => vi.clearAllMocks());

describe('labelMatches', () => {
  it('matches on label or franchise, loosely', () => {
    expect(labelMatches({ label: 'Kirby', franchise: 'Kirby' }, 'Kirby')).toBe(true);
    expect(labelMatches({ label: 'Pink puffball', franchise: 'Kirby' }, 'kirby')).toBe(true);
    expect(labelMatches({ label: 'Mario', franchise: 'Super Mario' }, 'Kirby')).toBe(false);
    expect(labelMatches({ label: 'Kirby', franchise: null }, '')).toBe(false);
  });
});

describe('vetCompanion', () => {
  it('ok when the LLM says safe AND it is the expected character', async () => {
    vi.mocked(composeSkin).mockResolvedValue(planWith({ label: 'Kirby', franchise: 'Kirby', safe: true }));
    const v = await vetCompanion('AAAA', 'image/png', 'Kirby');
    expect(v).toMatchObject({ ok: true, safe: true, matches: true });
  });

  it('rejects when flagged unsafe', async () => {
    vi.mocked(composeSkin).mockResolvedValue(planWith({ safe: false }));
    const v = await vetCompanion('AAAA', 'image/png', 'Kirby');
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/kid-safe/);
  });

  it('rejects a mismatched character', async () => {
    vi.mocked(composeSkin).mockResolvedValue(planWith({ label: 'Sonic', franchise: 'Sonic the Hedgehog', safe: true }));
    const v = await vetCompanion('AAAA', 'image/png', 'Kirby');
    expect(v).toMatchObject({ ok: false, matches: false });
    expect(v.reason).toMatch(/not "Kirby"/);
  });
});
