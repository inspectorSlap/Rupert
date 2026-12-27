import { describe, it, expect } from 'vitest';
import { catchUpDecision, withinRecency } from '../src/clickup/catchup';
import { completionDraftDue, resolveDraftTriggers } from '../src/clickup/webhook';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

describe('withinRecency — the backstop that bounds how far back a reconcile reaches', () => {
  it('no recency gate (operator recovery) → always in window, even with no close ts', () => {
    expect(withinRecency(null, NOW, null)).toBe(true);
    expect(withinRecency(NOW - 999 * DAY, NOW, null)).toBe(true);
  });
  it('a gated reconcile with no close timestamp is NOT recoverable', () => {
    expect(withinRecency(null, NOW, 7)).toBe(false);
  });
  it('inside the window → true, outside → false (boundary at exactly N days = in)', () => {
    expect(withinRecency(NOW - 6 * DAY, NOW, 7)).toBe(true);
    expect(withinRecency(NOW - 7 * DAY, NOW, 7)).toBe(true);
    expect(withinRecency(NOW - 8 * DAY, NOW, 7)).toBe(false);
  });
});

describe('catchUpDecision — fire iff a trigger-status, recent, linked task has NO draft', () => {
  const base = {
    status: 'deployed',
    triggerStatuses: ['deployed'],
    hasMessageId: true,
    hasDraft: false,
    closedAtMs: NOW - DAY,
    nowMs: NOW,
    recencyDays: 7 as number | null,
  };

  it('the recovery case: deployed DIRECT, linked, recent, no draft → fire', () => {
    const d = catchUpDecision(base);
    expect(d.fire).toBe(true);
    expect(d.reason).toBe('missed-draft');
  });

  it('status not in the trigger set → skip (the common case; no Firestore needed)', () => {
    expect(catchUpDecision({ ...base, status: 'in progress' })).toEqual({ fire: false, reason: 'not-a-trigger-status' });
  });

  it('status match is case-insensitive (ClickUp returns "Deployed")', () => {
    expect(catchUpDecision({ ...base, status: 'Deployed' }).fire).toBe(true);
  });

  it('already has a draft → skip (idempotent — this is the no-double-fire guard)', () => {
    expect(catchUpDecision({ ...base, hasDraft: true })).toEqual({ fire: false, reason: 'draft-exists' });
  });

  it('no linked email → skip (nothing to reply to)', () => {
    expect(catchUpDecision({ ...base, hasMessageId: false })).toEqual({ fire: false, reason: 'no-linked-email' });
  });

  it('too old → skip (do not resurrect ancient tickets on a scheduled run)', () => {
    expect(catchUpDecision({ ...base, closedAtMs: NOW - 30 * DAY })).toEqual({ fire: false, reason: 'stale-or-no-close-ts' });
  });

  it('operator recovery (recencyDays=null): an old linked task with no draft STILL fires', () => {
    expect(catchUpDecision({ ...base, closedAtMs: NOW - 30 * DAY, recencyDays: null }).fire).toBe(true);
  });

  it('skip order: a non-trigger status is reported before the linked/draft checks', () => {
    expect(catchUpDecision({ ...base, status: 'open', hasMessageId: false, hasDraft: true }).reason)
      .toBe('not-a-trigger-status');
  });
});

describe('resolveDraftTriggers — the poller must use the webhook\'s exact rules', () => {
  const cfg = {
    draftTriggerStatuses: ['in review', 'complete'],
    perBrandDraftTriggers: { tideline: ['validate', 'deployed'] },
  };
  const listsMap = { L1: { clickupListId: 'list-tideline', brandId: 'tideline' } };

  it('DIRECT tag forces deployed-only, regardless of brand (object tag shape)', () => {
    const r = resolveDraftTriggers([{ name: 'direct' }], 'list-tideline', cfg, listsMap);
    expect(r.isDirectRelease).toBe(true);
    expect(r.triggerStatuses).toEqual(['deployed']);
  });

  it('DIRECT detection also accepts the plain-string tag shape', () => {
    expect(resolveDraftTriggers(['content-update', 'direct'] as string[], 'list-tideline', cfg, listsMap).isDirectRelease).toBe(true);
  });

  it('non-DIRECT on a brand list → that brand\'s trigger set', () => {
    const r = resolveDraftTriggers([{ name: 'content-update' }], 'list-tideline', cfg, listsMap);
    expect(r.isDirectRelease).toBe(false);
    expect(r.triggerStatuses).toEqual(['validate', 'deployed']);
  });

  it('non-DIRECT, unknown list → the global default trigger set', () => {
    const r = resolveDraftTriggers([{ name: 'content-update' }], 'list-unknown', cfg, listsMap);
    expect(r.triggerStatuses).toEqual(['in review', 'complete']);
  });
});

describe('completionDraftDue: a ticket closed by Robin\'s own reply drafts no "done" email', () => {
  const triggers = ['in review', 'complete'];
  const mark = { messageId: 'm1', atMs: NOW };
  const due = (over: object) => completionDraftDue({ newStatus: 'complete', previousStatus: 'to do', triggerStatuses: triggers, nowMs: NOW + 60_000, ...over });

  it('entering a trigger status queues a draft', () => {
    expect(due({})).toEqual({ due: true, reopened: false });
  });
  it('already in a trigger status queues nothing', () => {
    expect(due({ previousStatus: 'in review' }).due).toBe(false);
  });
  it('a reply by the operator closed it, the status change that follows drafts nothing', () => {
    expect(due({ closedByReply: mark })).toEqual({ due: false, reopened: false });
  });
  it('an update that arrives before the close lands does not spend the mark', () => {
    expect(due({ newStatus: 'to do', closedByReply: mark }).reopened).toBe(false);
  });
  it('seen outside a trigger status after the close settled: reopened, so its next completion drafts', () => {
    expect(due({ newStatus: 'in progress', previousStatus: 'complete', closedByReply: mark, nowMs: NOW + 11 * 60_000 })).toEqual({ due: false, reopened: true });
  });
});
