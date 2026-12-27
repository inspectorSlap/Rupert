import { describe, it, expect, vi, beforeEach } from 'vitest';

const lens = vi.hoisted(() => ({ lensCall: vi.fn() }));
vi.mock('../src/platform/lens-call', () => ({ lensCall: lens.lensCall }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));

import { fallbackCard, writeCard, type WriterInput } from '../src/miner/writer';

const INPUT = {
  gathered: {
    date: '2026-11-07', asOf: '2026-11-07T12:00:00Z', sleep: null, hrv: null, heart: null, recovery: null, steps: { yesterday: null, today: null }, body: null,
    scripts: [], notability: [], weather: null, calendar: { today: [], tomorrow: [] }, work: null, workload: null, claudePlan: null, location: null, profile: null,
    lifeEvents: [], recentQuestions: [], analysis: [], solar: null, feeds: [], overnight: { items: [{ message: 'overnight note' }], clearIds: [] }, errors: [],
  },
  leads: [{ id: 'threshold:sleep-score-low', kind: 'threshold', summary: 'Sleep score 55' }, { id: 'data-gap', kind: 'data-gap', summary: 'gap' }],
  investigations: [], overCap: [], partial: ["the ring's night is still provisional"], failures: [],
} as unknown as WriterInput;
const CARD = { type: 'tool_use', name: 'write_card', input: { opening_line: 'Morning', body_markdown: 'Body' } };
const OK = { ok: true, content: [CARD], usage: { input_tokens: 1, output_tokens: 1 }, correlationId: 'c' };

beforeEach(() => { lens.lensCall.mockReset(); });

describe('writeCard when the lens fails', () => {
  it('writes the card if the second attempt answers', async () => {
    lens.lensCall.mockRejectedValueOnce(new Error('lens down')).mockResolvedValueOnce(OK);
    const r = await writeCard(INPUT);
    expect(r.card.source).toBe('writer');
    expect(lens.lensCall).toHaveBeenCalledTimes(2);
  });

  it('never throws: two failures give the fallback card, with the reason and the facts', async () => {
    lens.lensCall.mockImplementation(async () => { throw new Error('lens call not ok: {"type":"vendor"}'); });
    const { card } = await writeCard(INPUT);
    expect(card.source).toBe('fallback');
    expect(card.openingLine).toContain('lens call not ok');
    expect(card.body).toContain('Sleep score 55');
    expect(card.body).toContain('overnight note');
    expect(card.failures.join(' ')).toContain('writer: lens call not ok');
  });

  it('falls back when the model answers without a card', async () => {
    lens.lensCall.mockResolvedValue({ ok: true, content: [{ type: 'text', text: 'no call' }], usage: {}, correlationId: 'c' });
    expect((await writeCard(INPUT)).card.source).toBe('fallback');
  });

  it('retries on a distinct correlation id, so each attempt is its own event', async () => {
    lens.lensCall.mockResolvedValue({ ok: true, content: [], usage: {}, correlationId: 'c' });
    await writeCard(INPUT);
    const [a, b] = lens.lensCall.mock.calls.map((c) => c[1].correlationId);
    expect(b).toBe(`${a}-r1`);
  });
});

describe('fallbackCard', () => {
  it('states what the read could not rely on, and leaves the data gap lead out', () => {
    const c = fallbackCard(INPUT, 'writer down');
    expect(c.body).toContain('**Partial read:**');
    expect(c.body).not.toContain('- gap');
  });
});
