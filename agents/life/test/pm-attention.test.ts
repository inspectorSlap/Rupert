import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { attentionGrounding, etWhen, formatAttention, MAX_PER_KIND, parseAttention, readAttention } from '../src/miner/pm-attention';

const item = (over: Record<string, unknown> = {}) => ({
  findingId: 'f1', needleType: 'commitment-dropped', severity: 'high', confidence: 0.9, subject: 'Q4 report revisions', senderEmail: 'client@acme.example.test',
  evidence: 'You said "I\'ll send the revised deck by Monday" on Nov 12; nothing since.', resolutionState: 'unresolved', detectedAt: '2026-11-18T10:00:00Z', ...over,
});
const REPORT = {
  computedAt: '2026-11-18T10:15:00Z', windowDate: '2026-11-18', lookaheadDays: 7, error: null,
  droppedBalls: [item({ findingId: 'low', severity: 'low', subject: 'Minor ask' }), item()],
  upcomingMeetings: [item({ findingId: 'm1', needleType: 'important-meeting', severity: 'medium', subject: 'Acme QBR', when: '2026-11-19T15:00:00Z', evidence: 'Renewal decision', resolutionState: 'n/a' })],
  bigEmails: [], counts: { meetings: 1, bigEmails: 0, droppedBalls: 2 },
};

describe("PM's attention feed: read as sent", () => {
  it('keeps well-formed items, most severe first, and drops malformed ones', () => {
    const a = readAttention({ ...REPORT, bigEmails: [{ junk: 1 }, item({ severity: 'urgent' }), item({ evidence: '' })] })!;
    expect(a.droppedBalls.map(i => i.findingId)).toEqual(['f1', 'low']);
    expect(a.bigEmails).toEqual([]);
    expect(a.upcomingMeetings[0]).toMatchObject({ subject: 'Acme QBR', when: '2026-11-19T15:00:00Z' });
  });

  it('a missing or malformed report is null (no data), never an empty "nothing needs you"', () => {
    expect(readAttention(null)).toBeNull();
    expect(readAttention({ windowDate: '2026-11-18' })).toBeNull();
    expect(readAttention({ ...REPORT, windowDate: 'today' })).toBeNull();
  });

  it('caps each kind', () => {
    const many = Array.from({ length: 20 }, (_, n) => item({ findingId: `f${n}` }));
    expect(readAttention({ ...REPORT, droppedBalls: many })!.droppedBalls).toHaveLength(MAX_PER_KIND);
  });
});

describe('the brief uses it only for its own day', () => {
  it("a report computed for another day is no data for this brief", () => {
    expect(parseAttention(REPORT, '2026-11-18')).not.toBeNull();
    expect(parseAttention(REPORT, '2026-11-19')).toBeNull();
  });

  it('the writer block leads with dropped balls, by subject and sender, with each meeting in ET', () => {
    const t = formatAttention(parseAttention(REPORT, '2026-11-18'));
    expect(t.indexOf('DROPPED BALLS')).toBeLessThan(t.indexOf('IMPORTANT MEETINGS'));
    expect(t).toContain('- [high] "Q4 report revisions" from client@acme.example.test: You said');
    expect(t).toContain('"Acme QBR" from client@acme.example.test (Thu, Nov 19 10:00 AM): Renewal decision');
    expect(t).toContain('BIG EMAILS:\n- none');
  });

  it("no data says so and tells the writer to stay silent on it; PM's sweep error is said", () => {
    expect(formatAttention(null)).toMatch(/NO DATA for today.*Don't say nothing needs him/);
    expect(formatAttention(parseAttention({ ...REPORT, error: 'gmail quota' }, '2026-11-18'))).toContain("PM's sweep reported an error: gmail quota");
  });

  it('the grounding line names each item for judge sight', () => {
    expect(attentionGrounding(parseAttention(REPORT, '2026-11-18'))).toContain('dropped: [high] Q4 report revisions; [low] Minor ask');
    expect(attentionGrounding(null)).toBe('no data for today');
  });

  it('an all-day date stays on its own day', () => {
    expect(etWhen('2026-11-20')).toBe('Fri, Nov 20');
  });
});
