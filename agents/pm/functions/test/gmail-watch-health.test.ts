import { describe, it, expect, vi } from 'vitest';

const effects = vi.hoisted(() => ({ setup: vi.fn(), alert: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/db', () => ({ getWatchState: vi.fn(async () => null) }));
vi.mock('../src/gmail/watch', () => ({ setupGmailWatch: effects.setup }));
vi.mock('../src/gchat/notify', () => ({ sendSystemAlert: effects.alert }));
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: () => ({}) }), runTransaction: (fn: (tx: unknown) => unknown) =>
    fn({ get: async () => ({ exists: false }), set: vi.fn() }) },
  admin: { firestore: { FieldValue: { serverTimestamp: () => ({}) } } },
}));

import { monitorGmailWatch, watchRearmDecision, REARM_LEAD_MS } from '../src/gmail/watch-health';

const now = Date.parse('2026-09-24T12:00:00.000Z');
const iso = (msFromNow: number) => new Date(now + msFromNow).toISOString();
const H = 3.6e6;

describe('watchRearmDecision', () => {
  it('comfortably valid (6 days out) → ok', () => {
    const d = watchRearmDecision({ expiration: iso(144 * H) }, now);
    expect(d.action).toBe('ok');
    expect(d.msToExpiry).toBe(144 * H);
  });

  it('within the re-arm lead (24h out, lead 48h) → rearm', () => {
    expect(watchRearmDecision({ expiration: iso(24 * H) }, now).action).toBe('rearm');
  });

  it('already expired → rearm (negative msToExpiry)', () => {
    const d = watchRearmDecision({ expiration: iso(-2 * H) }, now);
    expect(d.action).toBe('rearm');
    expect(d.msToExpiry).toBeLessThan(0);
  });

  it('exactly at the lead boundary → rearm (<=)', () => {
    expect(watchRearmDecision({ expiration: iso(REARM_LEAD_MS) }, now).action).toBe('rearm');
  });

  it('just past the lead boundary → ok', () => {
    expect(watchRearmDecision({ expiration: iso(REARM_LEAD_MS + 1) }, now).action).toBe('ok');
  });

  it('null state → missing', () => {
    expect(watchRearmDecision(null, now)).toEqual({ action: 'missing', msToExpiry: null });
  });

  it('no expiration on record → missing', () => {
    expect(watchRearmDecision({ expiration: '' }, now).action).toBe('missing');
  });

  it('unparseable expiration → missing (never trusts a bad value)', () => {
    expect(watchRearmDecision({ expiration: 'not-a-date' }, now).action).toBe('missing');
  });
});

it('directs a failed watch re-arm to the Firebase operator ID-token recovery runbook', async () => {
  effects.setup.mockRejectedValueOnce(new Error('fixture failure'));
  await monitorGmailWatch(now);
  expect(effects.alert).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('AUTO RE-ARM FAILED'),
    expect.stringMatching(/Firebase operator ID-token runbook.*pm_operator_request setupWatch.*docs\.pm\.example\/recovery/s),
    'critical',
  );
});
