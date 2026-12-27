import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import sharp from 'sharp';
import type { LensResponse } from '../src/swarm/lens-call';

vi.mock('../src/swarm/lens-call', async (actual) => ({ ...(await actual<typeof import('../src/swarm/lens-call')>()), lensCall: vi.fn() }));
import { lensCall } from '../src/swarm/lens-call';
import { composeSkin, COMPOSE_SKIN_TOOL, type SkinPlan } from '../src/swarm/compose-skin';

const PLAN: SkinPlan = {
  safe: true,
  name: 'Meta Knight',
  subject: { label: 'Meta Knight', franchise: 'Kirby', facing: 'left', bbox: { x: 0.2, y: 0.1, w: 0.6, h: 0.8 } },
  palette: { bgHex: '#0b0820', primaryHex: '#ecc24d', accentHexes: ['#8a7bff', '#ff5a6e'], mood: 'dark' },
  placement: { slot: 'hero', flip: true, intensity: 0.6 },
  companion: { character: 'Kirby', note: 'puffball sidekick' },
};

const reply = (content: LensResponse['content']): LensResponse => ({
  content, model: 'claude-sonnet-5-5', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 }, surfaceId: 'otto.skin-compose-v1', correlationId: 'c', keyUsed: 'personal',
});

let inputPng: string;
beforeAll(async () => {
  inputPng = (await sharp({ create: { width: 20, height: 10, channels: 3, background: '#335577' } })
    .png().toBuffer()).toString('base64');
});
beforeEach(() => { vi.mocked(lensCall).mockReset(); });

describe('composeSkin', () => {
  it('sends the exact otto-skin contract and parses the plan (reading past a leading text block)', async () => {
    vi.mocked(lensCall).mockResolvedValue(reply([{ type: 'text', text: 'let me look…' }, { type: 'tool_use', id: 't', name: 'compose_skin', input: PLAN }]));
    const plan = await composeSkin(inputPng, 'image/png');
    expect(plan).toEqual(PLAN);

    const [surfaceId, req] = vi.mocked(lensCall).mock.calls[0];
    expect(surfaceId).toBe('otto.skin-compose-v1');
    expect(req.correlationId).toMatch(/^otto-skin-/);
    expect(req.intent).toBe('otto-skin');
    expect(req.model).toBe('claude-sonnet-5-5');
    expect(req.substrate).toEqual({ 'cohort.agent': 'otto' });
    expect(req.toolChoice).toEqual({ type: 'tool', name: 'compose_skin' });
    expect(req.tools?.[0].name).toBe('compose_skin');
    expect(req.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/webp', data: expect.any(String) } });
  });

  it('throws when the reply has no compose_skin tool call', async () => {
    vi.mocked(lensCall).mockResolvedValue(reply([{ type: 'text', text: 'nope' }]));
    await expect(composeSkin(inputPng, 'image/png')).rejects.toThrow(/no compose_skin/);
  });

  it('lets a lens failure through: there is no fallback', async () => {
    vi.mocked(lensCall).mockRejectedValue(new Error('lens call not ok'));
    await expect(composeSkin(inputPng, 'image/png')).rejects.toThrow('lens call not ok');
  });

  it('the tool schema requires every top-level field (lensCall nudges on a missing one)', () => {
    const req = (COMPOSE_SKIN_TOOL.input_schema as { required: string[] }).required;
    expect(req).toEqual(['safe', 'name', 'subject', 'palette', 'placement', 'companion']);
  });
});
