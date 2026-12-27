import './fixtures/profile';
import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
import { checkState, summarizeExchange, exchangeComponent, COLD_MS } from '../src/swarm/exchange-health';
import { lensIngestComponent } from '../src/swarm/health-components';

const NOW = Date.parse('2026-10-16T22:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const ok = (seq: number, minAgo: number, extra: any = {}) => ({ seq, at: at(minAgo), ok: true, attempts: 1, status: 200, latencyMs: 400, error: null, deliveredAt: at(minAgo - 0.1), roundTripMs: 2000, ...extra });

describe('one check', () => {
  it('accepted and back round = up', () => expect(checkState(ok(1, 30), NOW)).toBe('up'));
  it('rejected = down', () => expect(checkState({ ...ok(1, 30), ok: false, deliveredAt: null }, NOW)).toBe('down'));
  it('accepted but not back yet: pending within grace, down after', () => {
    expect(checkState({ ...ok(1, 3), deliveredAt: null }, NOW)).toBe('pending');
    expect(checkState({ ...ok(1, 30), deliveredAt: null }, NOW)).toBe('down');
  });
});

describe('summary', () => {
  const checks = [ok(1, 120), ok(2, 105, { latencyMs: COLD_MS + 1000 }), { ...ok(3, 90), ok: false, status: 400, error: 'HTTP 400: Missing x-rupert-run-mode header', deliveredAt: null }, ok(4, 75), ok(5, 60, { attempts: 2 })];
  const s = summarizeExchange(checks as any, NOW);
  it('uptime over settled checks', () => expect(s.uptime24h).toBe(80));
  it('cold boots = slow first attempt or a retry', () => expect(s.coldBoots24h).toBe(2));
  it('the last failure says why', () => expect(s.lastFailure?.why).toMatch(/Missing x-rupert-run-mode/));
  it('median round trip', () => expect(s.medianRoundTripMs).toBe(2000));
});

describe('component', () => {
  it('two settled downs in a row = red (the bridge is down)', () => {
    const s = summarizeExchange([ok(1, 60), { ...ok(2, 45), ok: false, deliveredAt: null }, { ...ok(3, 30), ok: false, deliveredAt: null }] as any, NOW);
    expect(exchangeComponent(s, NOW).status).toBe('red');
  });
  it('one down = yellow; healthy = green with uptime + cold boots', () => {
    expect(exchangeComponent(summarizeExchange([ok(1, 45), { ...ok(2, 30), ok: false, deliveredAt: null }] as any, NOW), NOW).status).toBe('yellow');
    const g = exchangeComponent(summarizeExchange([ok(1, 45), ok(2, 30)] as any, NOW), NOW);
    expect(g.status).toBe('green');
    expect(g.detail).toMatch(/100% up \(24h\)/);
  });
  it('no checks yet = yellow, never a page', () => expect(exchangeComponent(summarizeExchange([], NOW), NOW).status).toBe('yellow'));
});

describe('lens ingest', () => {
  it('all persisted = green; dark events = yellow; under 90% = red', () => {
    expect(lensIngestComponent({ overallCompleteness: 1, totalDark: 0, totalPersisted: 64 }, NOW).status).toBe('green');
    expect(lensIngestComponent({ overallCompleteness: 0.97, totalDark: 2, totalPersisted: 64 }, NOW).status).toBe('yellow');
    expect(lensIngestComponent({ overallCompleteness: 0.8, totalDark: 16, totalPersisted: 64 }, NOW).status).toBe('red');
  });
});
