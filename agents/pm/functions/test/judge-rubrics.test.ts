import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import {
  DRAFT_VOICE_QUALITY_RUBRIC, PM_CLASSIFIER_QUALITY_RUBRIC, PM_DASHBOARD_QUALITY_RUBRIC, PM_GCHAT_QUALITY_RUBRIC,
  SCHEDULING_FACETS, SPAM_FILTER_QUALITY_RUBRIC, TOOL_NOT_INVOKED_CLAIM_INSTRUCTIONS,
} from '../src/judges/rubrics';
import { DRAFT_VOICE_QUALITY_RUBRIC_HASH, PM_CLASSIFIER_QUALITY_RUBRIC_HASH } from '../src/judges/registry';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('frozen rubric text', () => {
  it.each([
    ['classifier', PM_CLASSIFIER_QUALITY_RUBRIC, 'f7b3598b3e201801b26b4ffc0a9001cbbe7cc1f1e0eab44475d81e1cc85fde3f'],
    ['gchat', PM_GCHAT_QUALITY_RUBRIC, '8278c64ef3066afed7c3b5f2152f4ac6e21c7808d563683f9769aae1a4347a54'],
    ['dashboard', PM_DASHBOARD_QUALITY_RUBRIC, 'b5f6834cc711d3a5753b01f025e04715a8f7500bc6e1f1bf7a3b0db010b6cbfc'],
    ['draft', DRAFT_VOICE_QUALITY_RUBRIC, '5aa1564dc4fccc3f7adbdcf1963d149d37f1eedbf6c389ec36986d3bef46d5bd'],
    ['spam', SPAM_FILTER_QUALITY_RUBRIC, 'cd87aaf7be68b118d40eba97852d9f3874fe6eb3fa12f878754e67345c6f7a99'],
    ['tool-not-invoked claim', TOOL_NOT_INVOKED_CLAIM_INSTRUCTIONS, 'a526ad0be832183ee73099167d4c99aadc3408b0a344ed6fb7ffd48ff8f9263d'],
    ['scheduling facets', JSON.stringify(SCHEDULING_FACETS), '250f8eb74890918c7d06aa2541277123d1c8239da6883275055da4107e086db9'],
  ])('%s is unchanged', (_name, text, expected) => {
    expect(sha(text)).toBe(expected);
  });

  it('keeps the prompt_versions heads', () => {
    expect(DRAFT_VOICE_QUALITY_RUBRIC_HASH).toBe('5aa1564dc4fccc3f');
    expect(PM_CLASSIFIER_QUALITY_RUBRIC_HASH).toBe('f7b3598b3e201801');
  });
});
