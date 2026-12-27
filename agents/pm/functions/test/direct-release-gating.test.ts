import { describe, it, expect } from 'vitest';
import { hasDirectReleaseTag, DIRECT_RELEASE_TAG, DIRECT_RELEASE_TRIGGER_STATUSES } from '../src/clickup/direct-release';

describe('DIRECT gating detection', () => {
  const check = (label: string, cond: boolean) => it(label, () => expect(cond).toBe(true));

  check('ClickUp tags [{name:"direct"}] → true', hasDirectReleaseTag([{ name: 'direct' }]));
  check('ClickUp tags [{name:"DIRECT"}] → true (case-insensitive)', hasDirectReleaseTag([{ name: 'DIRECT' }]));
  check('ClickUp tags [{name:" Direct "}] → true (trimmed)', hasDirectReleaseTag([{ name: ' Direct ' }]));
  check('ClickUp tags [content-update, direct] → true (among others)', hasDirectReleaseTag([{ name: 'content-update' }, { name: 'direct' }]));
  check('ClickUp tags [content-update] → false', !hasDirectReleaseTag([{ name: 'content-update' }]));

  check('string tags ["direct"] → true', hasDirectReleaseTag(['direct']));
  check('string tags ["DIRECT Update"] → false (not canonical)', !hasDirectReleaseTag(['DIRECT Update']));
  check('string tags ["store-locator"] → false (only canonical `direct`)', !hasDirectReleaseTag(['store-locator']));
  check('string tags ["design","direct"] → true', hasDirectReleaseTag(['design', 'direct']));

  check('undefined → false', !hasDirectReleaseTag(undefined));
  check('empty [] → false', !hasDirectReleaseTag([]));
  check('null entries ignored → false', !hasDirectReleaseTag([null, undefined] as any));

  check('DIRECT_RELEASE_TAG is canonical lowercase "direct"', DIRECT_RELEASE_TAG === 'direct');
  check('DIRECT trigger set is deployed-only', DIRECT_RELEASE_TRIGGER_STATUSES.length === 1 && DIRECT_RELEASE_TRIGGER_STATUSES[0] === 'deployed');
  check('DIRECT trigger set excludes validate (no staging draft)', !DIRECT_RELEASE_TRIGGER_STATUSES.includes('validate' as any));
});
