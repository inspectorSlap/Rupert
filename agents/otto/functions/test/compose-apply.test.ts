import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { SkinPlan } from '../src/swarm/compose-skin';

// The LLM call, the sharp renders, and the companion grab are mocked — this test covers ONLY
// the orchestration (safe-gate + companion stage + write), hermetically (no network/binary).
vi.mock('../src/swarm/compose-skin', () => ({ composeSkin: vi.fn() }));
vi.mock('../src/swarm/render-skin', () => ({ renderHeroDataUrl: vi.fn() }));
vi.mock('../src/swarm/safe-image-fetch', () => ({ fetchImageSafely: vi.fn(), isAllowedImageUrl: vi.fn(() => ({ ok: true })) }));
vi.mock('../src/swarm/vet-companion', () => ({ vetCompanion: vi.fn() }));
vi.mock('../src/swarm/companion-render', () => ({ renderCompanionDataUrl: vi.fn() }));

import { composeSkin } from '../src/swarm/compose-skin';
import { renderHeroDataUrl } from '../src/swarm/render-skin';
import { fetchImageSafely } from '../src/swarm/safe-image-fetch';
import { vetCompanion } from '../src/swarm/vet-companion';
import { renderCompanionDataUrl } from '../src/swarm/companion-render';
import { composeAndApply } from '../src/swarm/compose-apply';

const PLAN: SkinPlan = {
  safe: true,
  name: 'Meta Knight',
  subject: { label: 'Meta Knight', franchise: 'Kirby', facing: 'left', bbox: { x: 0.05, y: 0.06, w: 0.91, h: 0.88 } },
  palette: { bgHex: '#140B2E', primaryHex: '#E8D84A', accentHexes: ['#6B4FC9'], mood: 'dark' },
  placement: { slot: 'hero', flip: true, intensity: 0.55 },
  companion: { character: 'Kirby', note: 'puffball sidekick' },
};

let setSpy: ReturnType<typeof vi.fn>;
let db: Firestore;
beforeEach(() => {
  vi.clearAllMocks();
  setSpy = vi.fn().mockResolvedValue(undefined);
  db = { collection: vi.fn(() => ({ doc: vi.fn(() => ({ set: setSpy })) })) } as unknown as Firestore;
  vi.mocked(composeSkin).mockResolvedValue(PLAN);
  vi.mocked(renderHeroDataUrl).mockResolvedValue('data:image/webp;base64,HERO');
});

describe('composeAndApply', () => {
  it('composes, renders, and writes a hero-only skin when no search provider', async () => {
    const r = await composeAndApply(db, { imageB64: 'AAAA', mediaType: 'image/webp', runMode: 'test' }, { search: null });
    expect(r.applied).toBe(true);
    expect(db.collection).toHaveBeenCalledWith('appConfig');
    const written = setSpy.mock.calls[0][0];
    expect(written).toMatchObject({ id: 'custom', safe: true });
    expect(written.graphics).toHaveLength(1);
    expect(written.graphics[0].src).toBe('data:image/webp;base64,HERO');
    expect(typeof written.composedAt).toBe('number');
  });

  it('refuses an unsafe plan — never renders, never writes, reports why', async () => {
    vi.mocked(composeSkin).mockResolvedValue({ ...PLAN, safe: false });
    const r = await composeAndApply(db, { imageB64: 'AAAA', mediaType: 'image/webp' }, { search: null });
    expect(r.applied).toBe(false);
    expect(r.reason).toMatch(/unsafe/);
    expect(renderHeroDataUrl).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('passes the decoded image bytes to the hero renderer', async () => {
    const b64 = Buffer.from('hello-bytes').toString('base64');
    await composeAndApply(db, { imageB64: b64, mediaType: 'image/png' }, { search: null });
    const passed = vi.mocked(renderHeroDataUrl).mock.calls[0][0];
    expect(Buffer.isBuffer(passed)).toBe(true);
    expect((passed as Buffer).toString()).toBe('hello-bytes');
  });

  it('adds a vetted companion as a second (corner) graphic', async () => {
    vi.mocked(fetchImageSafely).mockResolvedValue({ buffer: Buffer.from('png'), contentType: 'image/png' });
    vi.mocked(vetCompanion).mockResolvedValue({ ok: true, safe: true, matches: true, label: 'Kirby', reason: 'ok' });
    vi.mocked(renderCompanionDataUrl).mockResolvedValue('data:image/webp;base64,KIRBY');
    const search = vi.fn().mockResolvedValue(['https://cdn.example.com/kirby.png']);

    const r = await composeAndApply(db, { imageB64: 'AAAA', mediaType: 'image/webp', runMode: 'test' }, { search });

    const written = setSpy.mock.calls[0][0];
    expect(written.graphics).toHaveLength(2);
    expect(written.graphics[1]).toMatchObject({ slot: 'corner', src: 'data:image/webp;base64,KIRBY', flip: false });
    expect(r.companionReason).toMatch(/added Kirby/);
    expect(search).toHaveBeenCalledWith('Kirby transparent png', 5);
  });

  it('skips the companion (hero still ships) when none passes the vet', async () => {
    vi.mocked(fetchImageSafely).mockResolvedValue({ buffer: Buffer.from('png'), contentType: 'image/png' });
    vi.mocked(vetCompanion).mockResolvedValue({ ok: false, safe: true, matches: false, label: 'Sonic', reason: 'mismatch' });
    const search = vi.fn().mockResolvedValue(['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png']);

    const r = await composeAndApply(db, { imageB64: 'AAAA', mediaType: 'image/webp' }, { search });

    expect(setSpy.mock.calls[0][0].graphics).toHaveLength(1);
    expect(r.companionReason).toMatch(/no candidate passed/);
    expect(renderCompanionDataUrl).not.toHaveBeenCalled();
  });
});
