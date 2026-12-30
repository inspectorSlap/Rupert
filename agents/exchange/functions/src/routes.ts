import type { CommandType } from './types';

/**
 * Where every command type goes — the exchange's dispatch table (2026-10-18).
 *
 * `Record<CommandType, …>` makes it exhaustive: adding a CommandType without deciding its route is a
 * compile error, so a type can no longer be accepted, marked `done` and delivered to no one (the
 * fall-through that swallowed VOICE_PROPOSAL / VOICE_UPDATED, and would have swallowed PM's
 * DIGEST_* signals had they reached postCommand).
 *
 *   { local }  handled inside the exchange (state + gatekeeper)
 *   { to }     forwarded to that agent's registered webhook
 *   null       declared but no consumer yet → rejected + alerted, never silently accepted
 */
export type AgentId = 'rupert-pm' | 'rupert-life' | 'rupert-dev' | 'rupert-otto' | 'rupert-pr' | 'rupert-home';
//   { exchangeOnly }  sent only by the exchange itself, to a target it takes from stored data (SEALED_READY)
//   { to, from }      forwarded, and only `from` may send it (any other sender is refused, 403)
export type Route = { local: 'workWeek' | 'lead' | 'stateOverride' } | { to: AgentId; from?: AgentId } | { exchangeOnly: true } | null;

export const ROUTES: Record<CommandType, Route> = {
  WORK_WEEK_UPDATE:     { local: 'workWeek' },
  LEAD_NOTIFY:          { local: 'lead' },
  STATE_OVERRIDE:       { local: 'stateOverride' },
  SCHEDULING_REQUEST:   { to: 'rupert-pm', from: 'rupert-life' },
  SCHEDULING_OPTIONS:   { to: 'rupert-life', from: 'rupert-pm' },
  BOOKING_CONFIRM:      { to: 'rupert-pm', from: 'rupert-life' },
  BOOKING_CONFIRMED:    { to: 'rupert-life', from: 'rupert-pm' },
  CLARIFICATION_NEEDED: { to: 'rupert-life', from: 'rupert-pm' },
  TICKET_CREATE:        { to: 'rupert-pm', from: 'rupert-life' },
  TICKET_CREATED:       { to: 'rupert-life', from: 'rupert-pm' },
  AGENT_ALERT:          { to: 'rupert-life' },
  AGENT_STATUS_SUMMARY: { to: 'rupert-life' },
  VOICE_PROPOSAL:       null,   // Stage 3 HIL voice training — no Life handler yet
  VOICE_UPDATED:        { to: 'rupert-pm', from: 'rupert-life' },   // PM reloads the voice/narrative from the skills bucket
  // The SE is the only channel between agents (2026-11-08):
  DEVSWARM_OPS:         { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_STATUS:      { to: 'rupert-life', from: 'rupert-dev' },
  DEVSWARM_DRIVE_EVENT: { to: 'rupert-life', from: 'rupert-dev' },
  // Lessons: what went wrong goes to RupertDev,
  // his proposed lesson comes back, and the operator's decision goes to RupertDev.
  DEVSWARM_OUTCOME:         { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_LESSON_PROPOSED: { to: 'rupert-life', from: 'rupert-dev' },
  DEVSWARM_LESSON_DECISION: { to: 'rupert-dev', from: 'rupert-life' },
  // QA's first-use audit (2026-11-12): after a RupertDev change is first used in production, Life asks QA to audit
  // it, and QA's findings come back to Life, where Rupert proposes the repair to operator.
  DEVSWARM_AUDIT_REQUEST:   { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_AUDIT_FINDING:   { to: 'rupert-life', from: 'rupert-dev' },
  // Rupert hands the Director a bug: the request,
  // the Director's updates back, and operator's approval of the sealed plan. Every devSwarm type has one sender.
  DEVSWARM_PLAN_REQUEST:    { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_PLAN_UPDATE:     { to: 'rupert-life', from: 'rupert-dev' },
  DEVSWARM_PLAN_DECISION:   { to: 'rupert-dev', from: 'rupert-life' },
  // QA interrogates the lens (2026-11-21): the operator's question goes to QA, QA's reading and proposed runs come back, and
  // only the operator's decision on a run (from his card, never a model) goes to QA, which runs nothing else.
  DEVSWARM_LENS_REQUEST:    { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_LENS_REPORT:     { to: 'rupert-life', from: 'rupert-dev' },
  // The rebuilt devSwarm flow (devSwarm flow/src/contract/messages.ts, 2026-12-10): one versioned contract, pinned by
  // hash in both repos, each way.
  DEVSWARM_FLOW_TO_DIRECTOR:   { to: 'rupert-dev', from: 'rupert-life' },
  DEVSWARM_FLOW_FROM_DIRECTOR: { to: 'rupert-life', from: 'rupert-dev' },
  PYTHON_REQUEST:       { to: 'rupert-life', from: 'rupert-pm' },
  BIGQUERY_QUERY:       { to: 'rupert-pm', from: 'rupert-life' },
  CLICKUP_QUERY:        { to: 'rupert-pm', from: 'rupert-life' },
  WORK_ALERTS_QUERY:    { to: 'rupert-pm', from: 'rupert-life' },
  OPERATOR_ALERT:       { to: 'rupert-life' },
  OTTO_ADMIN:           { to: 'rupert-otto' },
  HOME_QUERY:           { to: 'rupert-home', from: 'rupert-life' },
  // The Secure Swarm Exchange: the exchange tells a sealed
  // item's recipient it's waiting. The target is the stored item's `to`, never anything in a request.
  SEALED_READY:         { exchangeOnly: true },
};

export type RouteLookup =
  | { ok: true; type: CommandType; route: Exclude<Route, null> }
  | { ok: false; kind: 'unknown_type' | 'unrouted_type'; reason: string };

/** Resolve a posted `type`. Pure. */
export function lookupRoute(type: unknown): RouteLookup {
  const t = String(type);
  if (!Object.prototype.hasOwnProperty.call(ROUTES, t)) {
    return { ok: false, kind: 'unknown_type', reason: `unknown command type '${t}'` };
  }
  const route = ROUTES[t as CommandType];
  if (!route) return { ok: false, kind: 'unrouted_type', reason: `command type '${t}' has no consumer yet` };
  return { ok: true, type: t as CommandType, route };
}

export type UnhandledKind = 'unknown_type' | 'unrouted_type' | 'dead_command' | 'lead_undelivered' | 'exchange_only_type' | 'wrong_sender' | 'sealed_refused' | 'sealed_expired_unread' | 'key_overdue' | 'credential_due';

/** May `agentId` send a type on `route`? A route that names its sender takes it from no one else. Pure. */
export function senderAllowed(route: Exclude<Route, null>, agentId: string): boolean {
  return !('to' in route) || !route.from || route.from === agentId;
}

/** One alert per (kind, type, agent) per UTC hour — the de-dupe key. Pure. */
export function alertDedupId(kind: UnhandledKind, type: string, agentId: string, at: Date): string {
  const hour = at.toISOString().slice(0, 13).replace(/[-T:]/g, '');
  return `${kind}__${type}__${agentId}__${hour}`.replace(/[^A-Za-z0-9_.-]/g, '_');
}
