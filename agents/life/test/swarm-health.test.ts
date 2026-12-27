// Outages reach the operator, down and recovered, and one blip never does. A part pages only when it is confirmed red, and
// an agent's silence is judged against its own reporting period.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
vi.mock('../src/comms/deliver', () => ({ deliver: vi.fn() }));
import { lensComponents, feedComponent, briefComponent, rollup, CRITICAL_FEEDS } from '../src/swarm/health-components';
import { alarmStep, reportingComponent, staleIncidentIds, CONFIRM_RED } from '../src/swarm/health-alarm';

const NOW = Date.parse('2026-10-16T20:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

describe('components', () => {
  it('a feed: failed → red, empty → yellow, stalled past ITS OWN cadence → red', () => {
    const f = (o: any) => feedComponent({ adapterId: 'ultrahuman', status: 'ok', error: null, at: minsAgo(1), everyMin: 2, ...o }, NOW);
    expect(f({}).status).toBe('green');
    expect(f({ status: 'error', error: 'HTTP 500' }).detail).toMatch(/last poll failed — HTTP 500/);
    expect(f({ status: 'empty' }).status).toBe('yellow');
    expect(f({ at: minsAgo(30) })).toMatchObject({ status: 'red' });                        // 2-min feed silent 30m
    expect(f({ adapterId: 'openweather', at: minsAgo(80), everyMin: 60 }).status).toBe('green');   // hourly feed: 80m is fine
  });
  it('a non-critical feed never pages (caps at yellow)', () => {
    expect(CRITICAL_FEEDS.has('github')).toBe(false);
    expect(feedComponent({ adapterId: 'github', status: 'error', error: 'rate limited', at: minsAgo(1), everyMin: 60 }, NOW).status).toBe('yellow');
  });
  it('the morning brief: a failed wake or push is red; failed steps are yellow', () => {
    const b = (o: any) => briefComponent({ date: '2026-10-16', deliverOk: true, deliverReason: null, failedPhases: [], wakeStatus: 'done', wakeError: null, ...o }, NOW);
    expect(b({}).status).toBe('green');
    expect(b({ wakeStatus: 'failed', wakeError: 'boom' }).status).toBe('red');
    expect(b({ deliverOk: false, deliverReason: 'push not accepted' }).detail).toMatch(/push failed — push not accepted/);
    expect(b({ failedPhases: ['investigate'] }).status).toBe('yellow');
  });
  it('rollup = the worst component', () => {
    const lens = (heartbeatOk: boolean) => lensComponents({ heartbeatOk }, NOW);
    expect(rollup(lens(true)).health).toBe('green');
    expect(rollup([...lens(true), ...lens(false)]).health).toBe('red');
  });
});

describe('the outage alarm: down + recovered, never a blip', () => {
  it(`pages only after ${CONFIRM_RED} consecutive red checks`, () => {
    const a = alarmStep(null, true, false);
    expect(a.action).toBe('none');
    const b = alarmStep(a.next, true, false);
    expect(b.action).toBe('alert');
    expect(b.next.state).toBe('down');
  });
  it('a still-down component does not page again', () => expect(alarmStep({ state: 'down', consecutiveRed: 5, incidentId: 'i' }, true, false).action).toBe('none'));
  it('pages recovery once when green again', () => {
    const r = alarmStep({ state: 'down', consecutiveRed: 5, incidentId: 'i' }, false, true);
    expect(r.action).toBe('recovered');
    expect(r.next.state).toBe('ok');
  });
  it('a single red blip followed by green never pages', () => {
    const a = alarmStep(null, true, false);
    expect(alarmStep(a.next, false, true).action).toBe('none');
  });
});

describe('agent silence', () => {
  it('judged against the agent\'s own reporting period (min 30 min)', () => {
    expect(reportingComponent('rupert_pm', minsAgo(50), 60, NOW).status).toBe('green');     // an hourly agent: 50m is fine
    expect(reportingComponent('rupert_pm', minsAgo(130), 60, NOW).status).toBe('red');
    expect(reportingComponent('rupert_life', minsAgo(35), 15, NOW).status).toBe('red');
    expect(reportingComponent('rupert_pm', minsAgo(130), 60, NOW).detail).toMatch(/PM has stopped reporting/);
  });
});

describe('wiring', () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');
  it('outages push (swarm-health source = always)', () => expect(read('../src/comms/deliver.ts')).toMatch(/'swarm-health':\s+\{ category: 'system',\s+defaultPush: 'always' \}/));
  it('Life emits its components and alarms on them', () => {
    const s = read('../src/exchange/life-status.ts');
    expect(s).toMatch(/const \[parts, extras, jobs\] = await Promise\.all\(\[lifeComponents\(\), lifeExtras\(\),/);
    expect(s).toMatch(/await runAlarms\('rupert_life', parts\);\s+await runJobAlarms\('rupert_life', jobs\)/);
  });
  it('a status report closes a "stopped reporting" outage at once', () => expect(read('../src/ingest/agent-status.ts')).toMatch(/await runAlarms\(sourceAgent, \[reportingComponent\(/));
  it('the web app has the Swarm health page', () => {
    expect(read('../hosting/index.html')).toMatch(/id="s-swarm"/);
    expect(read('../hosting/app.js')).toMatch(/swarm:\s+loadSwarmTab/);
  });
});

describe('stale incidents', () => {
  const comps = [{ id: 'phone_steps', status: 'green' as const }, { id: 'lens', status: 'red' as const }];
  it('closes an open incident whose component is green again', () => {
    expect(staleIncidentIds([{ id: 'Lh5', component: 'phone_steps' }], comps)).toEqual(['Lh5']);
  });
  it('leaves an incident open while its component is still red or yellow, or not reported', () => {
    expect(staleIncidentIds([{ id: 'a', component: 'lens' }, { id: 'b', component: 'gone' }], comps)).toEqual([]);
  });
  it('the recovery step clears incidentId, so the close must use the id from BEFORE the step', () => {
    const r = alarmStep({ state: 'down', consecutiveRed: 3, incidentId: 'inc-1' }, false, true);
    expect(r.action).toBe('recovered');
    expect(r.next.incidentId).toBeNull();   // runAlarms carries prev.incidentId out of the transaction for this reason
  });
});
