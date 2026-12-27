import { describe, it, expect } from 'vitest';
import { _forcedToolInput, buildSpamClassifyUserInput } from '../src/filter/spam-filter';

const toolUse = (name: string, input: unknown) => ({ type: 'tool_use', name, input });

describe('_forcedToolInput', () => {
  it('returns the input of the matching forced tool_use block', () => {
    const content = [toolUse('report_spam_classification', { category: 'spam', reasoning: 'junk' })];
    expect(_forcedToolInput(content, 'report_spam_classification')).toEqual({ category: 'spam', reasoning: 'junk' });
  });

  it('finds the block among mixed content (text + tool_use)', () => {
    const content = [{ type: 'text', text: 'thinking...' }, toolUse('report_spam_classification', { category: 'legitimate', reasoning: 'client' })];
    expect(_forcedToolInput(content, 'report_spam_classification')?.category).toBe('legitimate');
  });

  it('returns null when the response has NO tool_use block (forced-tool refusal)', () => {
    const content = [{ type: 'text', text: '{"category":"spam"}' }];
    expect(_forcedToolInput(content, 'report_spam_classification')).toBeNull();
  });

  it('returns null when a tool_use block has a DIFFERENT name', () => {
    const content = [toolUse('some_other_tool', { category: 'spam' })];
    expect(_forcedToolInput(content, 'report_spam_classification')).toBeNull();
  });

  it('returns null on empty content (the silent-default path)', () => {
    expect(_forcedToolInput([], 'report_spam_classification')).toBeNull();
  });

  it('returns null (never throws) on malformed content', () => {
    expect(_forcedToolInput(undefined, 'report_spam_classification')).toBeNull();
    expect(_forcedToolInput(null, 'report_spam_classification')).toBeNull();
    expect(_forcedToolInput('not-an-array', 'report_spam_classification')).toBeNull();
    expect(_forcedToolInput([null, undefined, 42], 'report_spam_classification')).toBeNull();
  });

  it('null input on the block surfaces as null (validation then treats as unsure)', () => {
    const content = [{ type: 'tool_use', name: 'report_spam_classification', input: null }];
    expect(_forcedToolInput(content, 'report_spam_classification')).toBeNull();
  });
});

const emailFixture = (over: Record<string, unknown> = {}) => ({
  subject:  'Autumn catalogue proofs',
  from:     'Lena Ortiz <lena.ortiz@fern.example>',
  toEmails: ['print@cedar.example', 'orders@juniper.example'],
  ccEmails: ['robin.ellis@northstar.example', 'accounts@cedar.example'],
  body:     'The proofs are ready to look at. Robin can choose the cover.',
  snippet:  '',
  ...over,
});

describe('buildSpamClassifyUserInput — recipient completeness (the false-FP fix)', () => {
  it('includes Cc so Robin (Cc-only recipient) is visible to the producer AND judge', () => {
    const out = buildSpamClassifyUserInput(emailFixture() as any);
    expect(out).toMatch(/^Cc: .*robin\.ellis@northstar\.example/m);
    expect(out).toContain('robin.ellis@northstar.example');
  });

  it('still includes Subject, From and To', () => {
    const out = buildSpamClassifyUserInput(emailFixture() as any);
    expect(out).toContain('Subject: Autumn catalogue proofs');
    expect(out).toContain('From: Lena Ortiz <lena.ortiz@fern.example>');
    expect(out).toMatch(/^To: print@cedar\.example, orders@juniper\.example/m);
  });

  it('omits the Cc line entirely when there are no Cc recipients (no stray "Cc:")', () => {
    const out = buildSpamClassifyUserInput(emailFixture({ ccEmails: [] }) as any);
    expect(out).not.toMatch(/^Cc:/m);
    expect(out).toMatch(/^To: /m);
  });

  it('falls back to snippet when body is empty, and truncates to 600 chars', () => {
    const long = 'x'.repeat(900);
    const out = buildSpamClassifyUserInput(emailFixture({ body: '', snippet: long }) as any);
    expect(out).toContain('Body (first 600 chars): ' + 'x'.repeat(600));
    expect(out).not.toContain('x'.repeat(601));
  });
});
