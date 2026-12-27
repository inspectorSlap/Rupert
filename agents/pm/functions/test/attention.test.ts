import { describe, it, expect } from 'vitest';
import { parseVerdict, NeedleVerdictSchema } from '../src/attention/verdict';
import { importanceDetector } from '../src/attention/detectors/importance';
import { followthroughDetector, latestRowPerThread } from '../src/attention/detectors/followthrough';
import type { AttentionCandidate, ClassRow } from '../src/attention/types';

const textBlock = (obj: unknown) => [{ type: 'text', text: JSON.stringify(obj) }];

const baseCandidate = (over: Partial<AttentionCandidate> = {}): AttentionCandidate => ({
  id: 'x', dedupKey: 'd:1', selectionReason: 'because', defaultNeedleType: 'big-email',
  resolution: { state: 'n/a' }, system: 's', user: 'u', ...over,
});

const row = (threadId: string, atMs: number, over: Partial<ClassRow> = {}): ClassRow => ({
  id: `${threadId}-${atMs}`, threadId, messageId: `m-${atMs}`, subject: 's', fromEmail: 'c@client.com',
  fromName: 'C', brand: 'acme', action: 'monitor', urgencyTier: null, reasoning: '', taskId: null, taskUrl: null, atMs, ...over,
});

describe('parseVerdict', () => {
  it('parses a well-formed verdict from a text block', () => {
    const v = parseVerdict(textBlock({ isNeedle: true, needleType: 'big-email', category: 'new-business', severity: 'high', confidence: 0.82, evidence: 'new RFP from Acme' }));
    expect(v.isNeedle).toBe(true);
    expect(v.needleType).toBe('big-email');
    expect(v.confidence).toBeCloseTo(0.82);
  });

  it('parses a not-a-needle verdict', () => {
    const v = parseVerdict(textBlock({ isNeedle: false, confidence: 0.1, evidence: 'routine FYI' }));
    expect(v.isNeedle).toBe(false);
    expect(v.needleType).toBeUndefined();
  });

  it('accepts a verdict that leaves confidence out', () => {
    expect(parseVerdict(textBlock({ isNeedle: false, evidence: 'routine sync' })).confidence).toBe(0.5);
  });

  it('throws on a confidence out of range', () => {
    expect(() => parseVerdict(textBlock({ isNeedle: true, confidence: 1.5, evidence: 'x' }))).toThrow();
  });

  it('throws when evidence is missing', () => {
    expect(() => parseVerdict(textBlock({ isNeedle: true, confidence: 0.5 }))).toThrow();
  });

  it('rejects an unknown needleType', () => {
    expect(NeedleVerdictSchema.safeParse({ isNeedle: true, needleType: 'something-else', confidence: 0.5, evidence: 'x' }).success).toBe(false);
  });
});

describe('importanceDetector.verdictToFinding', () => {
  it('maps a meeting verdict to a finding (resolution n/a, fields carried)', () => {
    const c = baseCandidate({ defaultNeedleType: 'important-meeting', eventId: 'evt1', subject: 'Pitch: Acme', when: '2026-11-18T15:00:00Z', dedupKey: 'importance:evt:evt1' });
    const f = importanceDetector.verdictToFinding(c, { isNeedle: true, needleType: 'important-meeting', severity: 'high', confidence: 0.9, evidence: 'external pitch to Acme execs' }, 'corr-1', '2026-11-17');
    expect(f.needleType).toBe('important-meeting');
    expect(f.resolutionState).toBe('n/a');
    expect(f.severity).toBe('high');
    expect(f.eventId).toBe('evt1');
    expect(f.correlationId).toBe('corr-1');
    expect(f.dedupKey).toBe('importance:evt:evt1');
    expect(f.windowDate).toBe('2026-11-17');
  });

  it('falls back to the candidate default needleType and medium severity', () => {
    const c = baseCandidate({ defaultNeedleType: 'big-email' });
    const f = importanceDetector.verdictToFinding(c, { isNeedle: true, confidence: 0.6, evidence: 'crash report' }, 'c', 'd');
    expect(f.needleType).toBe('big-email');
    expect(f.severity).toBe('medium');
  });
});

describe('followthroughDetector.verdictToFinding', () => {
  it('carries resolutionState + expected from the candidate (the tier-aware record)', () => {
    const c = baseCandidate({
      defaultNeedleType: 'buried-request', threadId: 't1', subject: 'Re: logo change',
      dedupKey: 'followthrough:thread:t1',
      resolution: { state: 'unresolved', expected: 'a linked ClickUp task', detail: 'no linked ClickUp task; no dev-team forward (v1)' },
    });
    const f = followthroughDetector.verdictToFinding(c, { isNeedle: true, needleType: 'commitment-dropped', severity: 'high', confidence: 0.77, evidence: "we'll take care of this and get it to the dev team" }, 'corr-9', '2026-11-17');
    expect(f.needleType).toBe('commitment-dropped');
    expect(f.resolutionState).toBe('unresolved');
    expect(f.expected).toBe('a linked ClickUp task');
    expect(f.resolutionDetail).toContain('no linked ClickUp task');
    expect(f.evidence).toContain('dev team');
    expect(f.threadId).toBe('t1');
  });
});

describe('latestRowPerThread', () => {
  it('keeps the newest row per thread and drops rows with no threadId', () => {
    const m = latestRowPerThread([
      row('t1', 100, { subject: 'old' }),
      row('t1', 300, { subject: 'new' }),
      row('t2', 200),
      row('', 999),
    ]);
    expect(m.size).toBe(2);
    expect(m.get('t1')?.subject).toBe('new');
    expect(m.get('t2')?.atMs).toBe(200);
    expect(m.has('')).toBe(false);
  });
});
