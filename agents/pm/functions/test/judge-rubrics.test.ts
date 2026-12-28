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
    ['gchat', PM_GCHAT_QUALITY_RUBRIC, '2823c496076dde487cfb2a6f5c0fdcc1e15a49b1a1cc60b2cd604c6bae979689'],
    ['dashboard', PM_DASHBOARD_QUALITY_RUBRIC, 'd6e7609e9ca9968b6d80c1b97ada51b8e861aa334ab1dd1eadd1a1c53983524c'],
    ['draft', DRAFT_VOICE_QUALITY_RUBRIC, '99ffbdda5a222fa4a830ce2833654301d51cd73750b213e6339938e9b7c6899a'],
    ['spam', SPAM_FILTER_QUALITY_RUBRIC, 'cd87aaf7be68b118d40eba97852d9f3874fe6eb3fa12f878754e67345c6f7a99'],
    ['tool-not-invoked claim', TOOL_NOT_INVOKED_CLAIM_INSTRUCTIONS, 'a526ad0be832183ee73099167d4c99aadc3408b0a344ed6fb7ffd48ff8f9263d'],
    ['scheduling facets', JSON.stringify(SCHEDULING_FACETS), '250f8eb74890918c7d06aa2541277123d1c8239da6883275055da4107e086db9'],
  ])('%s is unchanged', (_name, text, expected) => {
    expect(sha(text)).toBe(expected);
  });

  it('keeps the prompt_versions heads', () => {
    expect(DRAFT_VOICE_QUALITY_RUBRIC_HASH).toBe('99ffbdda5a222fa4');
    expect(PM_CLASSIFIER_QUALITY_RUBRIC_HASH).toBe('f7b3598b3e201801');
  });
});
