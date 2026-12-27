import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { briefDateOf } from '../src/miner/questions';

describe('questions', () => {
  it('reads the brief date from the card ref', () => {
    expect(briefDateOf('morningBrief/2026-10-13')).toBe('2026-10-13');
    expect(briefDateOf('feed/abc')).toBeNull();
    expect(briefDateOf(undefined)).toBeNull();
  });
  it('gather reads open questions from the card record (meta.questions), where answeredAt is stamped', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/miner/gather.ts'), 'utf8');
    expect(src).toMatch(/d\.get\('meta\.questions'\)/);
    expect(src).not.toMatch(/v3\.write\.data\.questions/);
  });
  it('processCardReply marks the tapped question answered', () => {
    expect(fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8')).toMatch(/if \(card\.questionId\) await markQuestionAnswered\(card\.ref, card\.questionId, message\)/);
  });
});
