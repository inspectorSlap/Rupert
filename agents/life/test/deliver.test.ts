import { describe, it, expect } from 'vitest';
import { pushDecision, DELIVERY_SOURCES, cardDocId, type DeliverySourceId } from '../src/comms/deliver';

const dec = (source: DeliverySourceId, p: { severity?: 'critical' | 'warning' | 'info'; fired?: boolean; priority?: number } = {}) =>
  pushDecision({ source, ...p }).push;

describe('pushDecision — push is orthogonal to the (always-written) feed entry', () => {
  describe("'floor' source (weather/solar/health/lens) — the outage fix", () => {
    it('a fired WARNING pushes — even feed-only/low priority (the weather+solar fix)', () => {
      expect(dec('solar-signal', { severity: 'warning', fired: true, priority: 5 })).toBe(true);
      expect(dec('weather-signal', { severity: 'warning', fired: true, priority: 3 })).toBe(true);
      expect(pushDecision({ source: 'solar-signal', severity: 'warning', fired: true, priority: 5 }).reason).toMatch(/floor/i);
    });
    it('a CRITICAL always pushes', () => {
      expect(dec('weather-signal', { severity: 'critical', fired: true })).toBe(true);
      expect(dec('weather-signal', { severity: 'critical', fired: false })).toBe(true);
    });
    it('a NOT-fired warning is feed-only (not pushed) — brief tier satisfies its floor', () => {
      expect(dec('health-signal', { severity: 'warning', fired: false })).toBe(false);
    });
    it('info is feed-only', () => {
      expect(dec('health-signal', { severity: 'info', fired: false })).toBe(false);
      expect(dec('weather-signal', {})).toBe(false);
    });
    it('the producer may ESCALATE a non-fired/info item via priority≤2', () => {
      expect(dec('health-signal', { severity: 'info', priority: 1 })).toBe(true);
      expect(dec('health-signal', { severity: 'info', priority: 2 })).toBe(true);
      expect(dec('health-signal', { severity: 'info', priority: 3 })).toBe(false);
    });
  });

  describe("'always' source (otto/scheduling/reminders/brief)", () => {
    it('always pushes regardless of severity', () => {
      expect(dec('otto', {})).toBe(true);
      expect(dec('scheduling', { severity: 'info' })).toBe(true);
      expect(dec('reminders', {})).toBe(true);
      expect(dec('morning-brief', {})).toBe(true);
    });
  });

  describe("'never' source (location/news) — feed-only, but critical still escapes", () => {
    it('never pushes a fired warning (a location stop stays in the feed)', () => {
      expect(dec('location-signal', { severity: 'warning', fired: true })).toBe(false);
      expect(dec('news', { severity: 'warning', fired: true, priority: 1 })).toBe(false);
    });
    it('a CRITICAL overrides source:never (hard safety floor)', () => {
      expect(dec('location-signal', { severity: 'critical' })).toBe(true);
    });
  });

  describe('suppressPush — the HARD feed-only override (sleep-ceiling / deduped re-announcement)', () => {
    it('suppresses a push the floor would otherwise force (a fired warning) — the entry still lands in the feed', () => {
      expect(pushDecision({ source: 'brain-tick', severity: 'warning', fired: true, priority: 3 }).push).toBe(true);
      const v = pushDecision({ source: 'brain-tick', severity: 'warning', fired: true, priority: 3, suppressPush: true });
      expect(v.push).toBe(false);
      expect(v.reason).toMatch(/feed-only|suppress/i);
    });
    it('outranks even a CRITICAL — sleep never pages the operator, by design', () => {
      expect(pushDecision({ source: 'brain-tick', severity: 'critical', fired: true, suppressPush: true }).push).toBe(false);
    });
    it('outranks an always-source and a producer escalation', () => {
      expect(pushDecision({ source: 'otto', suppressPush: true }).push).toBe(false);
      expect(pushDecision({ source: 'health-signal', severity: 'info', priority: 1, suppressPush: true }).push).toBe(false);
    });
  });
});

describe('DELIVERY_SOURCES — simple enumeration (no loose creators)', () => {
  it('every source has a category + a valid push policy', () => {
    const policies = new Set(['always', 'floor', 'never']);
    for (const [id, spec] of Object.entries(DELIVERY_SOURCES)) {
      expect(spec.category, `${id}.category`).toBeTruthy();
      expect(policies.has(spec.defaultPush), `${id}.defaultPush=${spec.defaultPush}`).toBe(true);
    }
  });
  it('covers the creators the audit found loose (otto, lens, scheduling, reminders, weekly-body, signals, brief, news)', () => {
    for (const id of ['otto', 'lens-health', 'leads', 'scheduling', 'reminders', 'weekly-body',
      'weather-signal', 'solar-signal', 'health-signal', 'location-signal', 'morning-brief', 'brain-tick', 'news'] as const) {
      expect(DELIVERY_SOURCES[id], `missing source: ${id}`).toBeTruthy();
    }
  });
});

describe('one card per key (2026-11-16)', () => {
  it('a key always maps to the same feed doc, and two keys never share one', () => {
    expect(cardDocId('audit:audit-x')).toBe(cardDocId('audit:audit-x'));
    expect(cardDocId('audit:audit-x')).not.toBe(cardDocId('audit:audit-y'));
    expect(cardDocId('audit:a/b c')).toMatch(/^k-[0-9a-f]{32}$/);
  });
});
