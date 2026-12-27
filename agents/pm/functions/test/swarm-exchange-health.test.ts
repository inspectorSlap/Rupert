import { describe, it, expect } from 'vitest';
import { swarmExchangeStatus, EXCHANGE_FAILURE_WINDOW_MS } from '../src/platform/health';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const post = (minsAgo: number, ok: boolean, extra: Record<string, unknown> = {}) =>
  ({ at: { toDate: () => new Date(NOW - minsAgo * 60_000) }, ok, status: ok ? 200 : 400, attempts: 1, ...extra });

describe('swarmExchangeStatus', () => {
  it('yellow before any post is recorded', () => {
    expect(swarmExchangeStatus(undefined, NOW).status).toBe('yellow');
  });

  it('green when the last post and every type are accepted', () => {
    const r = swarmExchangeStatus({ lastExchangePost: post(5, true), exchangePostsByType: { WORK_WEEK_UPDATE: post(5, true), AGENT_STATUS_SUMMARY: post(9, true) } }, NOW);
    expect(r.status).toBe('green');
    expect(r.detail).toContain('5m ago');
  });

  it('RED when one type is bouncing even though the latest post (another type) succeeded', () => {
    const r = swarmExchangeStatus({
      lastExchangePost: post(1, true),
      exchangePostsByType: { WORK_WEEK_UPDATE: post(1, true), TICKET_CREATED: post(30, false, { error: "unknown command type 'TICKET_CREATED'" }) },
    }, NOW);
    expect(r.status).toBe('red');
    expect(r.detail).toContain('TICKET_CREATED');
    expect(r.detail).toContain('HTTP 400');
  });

  it('lists every failing type', () => {
    const r = swarmExchangeStatus({ exchangePostsByType: { A: post(1, false), B: post(2, false) } }, NOW);
    expect(r.detail).toContain('+1 more: B');
  });

  it('a type failure older than the window no longer holds it red', () => {
    const old = EXCHANGE_FAILURE_WINDOW_MS / 60_000 + 5;
    expect(swarmExchangeStatus({ lastExchangePost: post(2, true), exchangePostsByType: { X: post(old, false) } }, NOW).status).toBe('green');
  });

  it('red when the last post failed (pre-per-type state)', () => {
    expect(swarmExchangeStatus({ lastExchangePost: post(3, false, { status: null, error: 'fetch failed' }) }, NOW))
      .toMatchObject({ status: 'red', detail: expect.stringContaining('no response: fetch failed') });
  });
});
