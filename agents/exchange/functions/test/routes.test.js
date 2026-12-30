// Exchange dispatch + unhandled-event alerting (2026-10-18). Runs against the compiled lib:
//   npm test   (= tsc && node --test test/)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ROUTES, lookupRoute, alertDedupId } = require('../lib/routes');
const { alertSummary } = require('../lib/alerts');

test('every routed type resolves to a local handler or an agent webhook', () => {
  for (const [type, route] of Object.entries(ROUTES)) {
    const r = lookupRoute(type);
    if (route === null) { assert.equal(r.ok, false); assert.equal(r.kind, 'unrouted_type'); continue; }
    assert.equal(r.ok, true, type);
    assert.ok('to' in r.route || 'local' in r.route || 'exchangeOnly' in r.route, type);
  }
});

test("PM's retired DIGEST_* signals would be rejected as unknown, not swallowed", () => {
  for (const t of ['DIGEST_PENDING', 'DIGEST_OVERDUE', 'DIGEST_CRITICAL']) {
    const r = lookupRoute(t);
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'unknown_type');
    assert.match(r.reason, new RegExp(t));
  }
});

test('declared-but-unconsumed types are rejected, not accepted as done', () => {
  assert.equal(lookupRoute('VOICE_PROPOSAL').kind, 'unrouted_type');
});

test('the SE is the only channel between agents (2026-11-08): each new type goes to its one consumer', () => {
  const want = {
    VOICE_UPDATED: 'rupert-pm',
    DEVSWARM_OPS: 'rupert-dev',
    DEVSWARM_STATUS: 'rupert-life',
    DEVSWARM_DRIVE_EVENT: 'rupert-life',
    DEVSWARM_OUTCOME: 'rupert-dev',
    DEVSWARM_LESSON_PROPOSED: 'rupert-life',
    DEVSWARM_LESSON_DECISION: 'rupert-dev',
    DEVSWARM_AUDIT_REQUEST: 'rupert-dev',
    DEVSWARM_AUDIT_FINDING: 'rupert-life',
    CLICKUP_QUERY: 'rupert-pm',
    WORK_ALERTS_QUERY: 'rupert-pm',
    OPERATOR_ALERT: 'rupert-life',
    OTTO_ADMIN: 'rupert-otto',
    HOME_QUERY: 'rupert-home',
  };
  for (const [type, to] of Object.entries(want)) {
    const r = lookupRoute(type);
    assert.equal(r.ok, true, type);
    assert.equal(r.route.to, to, type);
  }
});

test('every devSwarm type has exactly one sender, and no one else may send it (2026-11-14)', () => {
  const { senderAllowed } = require('../lib/routes');
  const fromLife = ['DEVSWARM_OPS', 'DEVSWARM_OUTCOME', 'DEVSWARM_LESSON_DECISION', 'DEVSWARM_AUDIT_REQUEST', 'DEVSWARM_PLAN_REQUEST', 'DEVSWARM_PLAN_DECISION', 'DEVSWARM_LENS_REQUEST', 'DEVSWARM_FLOW_TO_DIRECTOR'];
  const fromDev = ['DEVSWARM_STATUS', 'DEVSWARM_DRIVE_EVENT', 'DEVSWARM_LESSON_PROPOSED', 'DEVSWARM_AUDIT_FINDING', 'DEVSWARM_PLAN_UPDATE', 'DEVSWARM_LENS_REPORT', 'DEVSWARM_FLOW_FROM_DIRECTOR'];
  const devswarmTypes = Object.keys(ROUTES).filter((t) => t.startsWith('DEVSWARM_'));
  assert.deepEqual([...fromLife, ...fromDev].sort(), devswarmTypes.sort());
  for (const t of fromLife) {
    const r = lookupRoute(t).route;
    assert.deepEqual(r, { to: 'rupert-dev', from: 'rupert-life' }, t);
    assert.equal(senderAllowed(r, 'rupert-life'), true, t);
    for (const other of ['rupert-dev', 'rupert-pm', 'rupert-otto', 'rupert-pr']) assert.equal(senderAllowed(r, other), false, `${t} from ${other}`);
  }
  for (const t of fromDev) {
    const r = lookupRoute(t).route;
    assert.deepEqual(r, { to: 'rupert-life', from: 'rupert-dev' }, t);
    assert.equal(senderAllowed(r, 'rupert-life'), false, t);
  }
  assert.equal(senderAllowed(lookupRoute('TICKET_CREATE').route, 'rupert-life'), true); // Life owns PM's mutation commands
});

test('only Life may ask Home', () => {
  const { senderAllowed } = require('../lib/routes');
  const route = lookupRoute('HOME_QUERY').route;
  assert.deepEqual(route, { to: 'rupert-home', from: 'rupert-life' });
  for (const agent of ['rupert-pm', 'rupert-pr', 'rupert-otto', 'rupert-dev', 'rupert-home', '', undefined]) assert.equal(senderAllowed(route, agent), false, String(agent));
  assert.equal(senderAllowed(route, 'rupert-life'), true);
});

test('prototype keys are not routes', () => {
  assert.equal(lookupRoute('constructor').ok, false);
  assert.equal(lookupRoute('__proto__').ok, false);
  assert.equal(lookupRoute(undefined).ok, false);
});

test('the routes PM and Life depend on', () => {
  assert.deepEqual(lookupRoute('AGENT_ALERT').route, { to: 'rupert-life' });
  assert.deepEqual(lookupRoute('AGENT_STATUS_SUMMARY').route, { to: 'rupert-life' });
  assert.deepEqual(lookupRoute('TICKET_CREATE').route, { to: 'rupert-pm', from: 'rupert-life' });
  assert.deepEqual(lookupRoute('LEAD_NOTIFY').route, { local: 'lead' });
});

test('alerts de-dupe per kind/type/agent per UTC hour', () => {
  const a = alertDedupId('unknown_type', 'DIGEST_PENDING', 'rupert-pm', new Date('2026-10-18T12:05:00Z'));
  const b = alertDedupId('unknown_type', 'DIGEST_PENDING', 'rupert-pm', new Date('2026-10-18T12:55:00Z'));
  const c = alertDedupId('unknown_type', 'DIGEST_PENDING', 'rupert-pm', new Date('2026-10-18T13:00:00Z'));
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a, 'unknown_type__DIGEST_PENDING__rupert-pm__2026101812');
  assert.match(alertDedupId('dead_command', 'a/b c', 'x', new Date()), /^[A-Za-z0-9_.-]+$/);
});

test('alert summary names the kind, type, sender and reason within 200 chars', () => {
  const s = alertSummary({ kind: 'lead_undelivered', type: 'LEAD_NOTIFY', agentId: 'rupert-pr', reason: 'Webhook returned 500' });
  assert.match(s, /lead push/);
  assert.match(s, /LEAD_NOTIFY from rupert-pr/);
  assert.match(s, /500/);
  assert.ok(alertSummary({ kind: 'dead_command', type: 'T', agentId: 'a', reason: 'x'.repeat(500) }).length <= 200);
});

// PM-01: both the mutation commands and their replies have an authenticated owner.
test('Life and PM scheduling routes reject every other sender', () => {
  const { senderAllowed } = require('../lib/routes');
  const groups = [
    ['rupert-life', 'rupert-pm', ['SCHEDULING_REQUEST', 'BOOKING_CONFIRM', 'TICKET_CREATE', 'CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED']],
    ['rupert-pm', 'rupert-life', ['SCHEDULING_OPTIONS', 'BOOKING_CONFIRMED', 'CLARIFICATION_NEEDED', 'TICKET_CREATED']],
  ];
  for (const [from, to, types] of groups) {
    for (const type of types) {
      const route = lookupRoute(type).route;
      assert.deepEqual(route, { to, from });
      for (const agent of ['rupert-life', 'rupert-pm', 'rupert-pr', 'rupert-otto', 'rupert-dev', '', undefined]) {
        assert.equal(senderAllowed(route, agent), agent === from, `${type} from ${agent}`);
      }
    }
  }
});
