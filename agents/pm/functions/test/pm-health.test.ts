import { describe, it, expect, afterEach } from 'vitest';
import { rollup, presence, alarmTransition, evalClickUpWebhookList, rollupWebhookTeams, type PmHealthComponent } from '../src/platform/health';

const comp = (status: 'green' | 'yellow' | 'red'): PmHealthComponent => ({
  id: `c-${status}`, category: 'connection', status, detail: '', checkedAt: '2026-10-14T00:00:00Z', ownAlarm: true,
});

describe('rollup — overall = worst component', () => {
  it('all green → green', () => {
    expect(rollup([comp('green'), comp('green')])).toBe('green');
  });
  it('any yellow (no red) → yellow', () => {
    expect(rollup([comp('green'), comp('yellow'), comp('green')])).toBe('yellow');
  });
  it('any red dominates, even amid yellow/green', () => {
    expect(rollup([comp('green'), comp('yellow'), comp('red')])).toBe('red');
  });
  it('empty → green (nothing failing)', () => {
    expect(rollup([])).toBe('green');
  });
});

describe('presence — required-secret check', () => {
  const SET = '__PM_HEALTH_TEST_SECRET__';
  afterEach(() => { delete process.env[SET]; delete process.env[`${SET}_B`]; });

  it('green when all vars present', () => {
    process.env[SET] = 'x';
    const c = presence('k', [SET], true);
    expect(c.status).toBe('green');
    expect(c.ownAlarm).toBe(true);
    expect(c.category).toBe('credential');
  });

  it('critical + missing → red (names the missing var)', () => {
    const c = presence('k', [SET], true);
    expect(c.status).toBe('red');
    expect(c.detail).toContain(SET);
  });

  it('non-critical + missing → yellow (not an alarm-worthy red)', () => {
    const c = presence('k', [SET], false);
    expect(c.status).toBe('yellow');
  });

  it('a blank/whitespace value counts as missing', () => {
    process.env[SET] = '   ';
    expect(presence('k', [SET], true).status).toBe('red');
  });
});

describe('alarmTransition — debounce (the single-504 false page)', () => {
  const T = 1_000_000_000_000;
  const req = 2;

  it('a SINGLE red does NOT page (the transient blip) — watches, stays healthy', () => {
    const d = alarmTransition({}, true, T, req);
    expect(d.action).toBe('none');
    expect(d.consecutiveRed).toBe(1);
    expect(d.state).toBe('healthy');
    expect(d.setDegradedSince).toBe(false);
  });

  it('a one-off red then green never pages and never fires recovery', () => {
    const red1 = alarmTransition({}, true, T, req);
    const green = alarmTransition({ state: red1.state, consecutiveRed: red1.consecutiveRed }, false, T + 15 * 60_000, req);
    expect(green.action).toBe('none');
    expect(green.consecutiveRed).toBe(0);
  });

  it('TWO consecutive reds page (confirmed outage) and flip to degraded', () => {
    const red1 = alarmTransition({}, true, T, req);
    const red2 = alarmTransition({ state: red1.state, consecutiveRed: red1.consecutiveRed }, true, T + 15 * 60_000, req);
    expect(red2.action).toBe('alert');
    expect(red2.consecutiveRed).toBe(2);
    expect(red2.state).toBe('degraded');
    expect(red2.setDegradedSince).toBe(true);
  });

  it('while degraded: throttled within the window, re-alerts after it', () => {
    const prev = { state: 'degraded' as const, consecutiveRed: 2, lastAlertedAtMs: T };
    expect(alarmTransition(prev, true, T + 10 * 60_000, req).action).toBe('none');
    expect(alarmTransition(prev, true, T + 61 * 60_000, req).action).toBe('alert');
  });

  it('green after a real outage fires recovery exactly once', () => {
    const rec = alarmTransition({ state: 'degraded', consecutiveRed: 2 }, false, T, req);
    expect(rec.action).toBe('recovered');
    expect(rec.state).toBe('healthy');
    expect(rec.consecutiveRed).toBe(0);
  });
});

describe('evalClickUpWebhookList — detect the recurring webhook DROP (the original DIRECT outage)', () => {
  const URL = 'https://clickup-x.pm.example';

  it('RED when our webhook is not in the list (registration dropped)', () => {
    expect(evalClickUpWebhookList([], URL).status).toBe('red');
    expect(evalClickUpWebhookList([{ endpoint: 'https://someone-else.example', health: { status: 'active' } }], URL).status).toBe('red');
    expect(evalClickUpWebhookList(null, URL).status).toBe('red');
    expect(evalClickUpWebhookList([], URL).detail).toContain('NOT registered');
  });

  it('RED when present but health is failing/suspended (not active)', () => {
    expect(evalClickUpWebhookList([{ endpoint: URL, health: { status: 'failing', fail_count: 7 } }], URL).status).toBe('red');
    expect(evalClickUpWebhookList([{ endpoint: URL, health: { status: 'suspended' } }], URL).status).toBe('red');
    expect(evalClickUpWebhookList([{ endpoint: URL }], URL).status).toBe('red');
    expect(evalClickUpWebhookList([{ endpoint: URL, health: { status: 'failing', fail_count: 7 } }], URL).detail).toContain('fail_count=7');
  });

  it('GREEN only when our webhook is present AND active', () => {
    const r = evalClickUpWebhookList([{ endpoint: URL, health: { status: 'active', fail_count: 0 } }], URL);
    expect(r.status).toBe('green');
    expect(r.detail).toContain('active');
  });
});

describe('rollupWebhookTeams — watch EVERY workspace (the 2026-09 teams[0]-only blind spot)', () => {
  it('all workspaces healthy → green', () => {
    const r = rollupWebhookTeams([
      { name: 'Northstar Studio', status: 'green', detail: 'active' },
      { name: 'Booking Desk', status: 'green', detail: 'active' },
    ]);
    expect(r.status).toBe('green');
  });

  it('ONE workspace suspended → red, and names WHICH one (the Northstar suspension a teams[0] check missed)', () => {
    const r = rollupWebhookTeams([
      { name: 'Northstar Studio', status: 'red', detail: 'webhook health=suspended fail_count=102' },
      { name: 'Booking Desk', status: 'green', detail: 'active' },
    ]);
    expect(r.status).toBe('red');
    expect(r.detail).toContain('Northstar Studio');
    expect(r.detail).toContain('suspended');
    expect(r.detail).not.toContain('Booking Desk');
  });

  it('no workspaces checked → red (never silently green)', () => {
    expect(rollupWebhookTeams([]).status).toBe('red');
  });
});
