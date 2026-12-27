/**
 * Otto's health, reported to the swarm: an
 * AGENT_STATUS_SUMMARY as `rupert_otto` every 15 minutes, the same shape PM and Life send (Life's
 * exchange/emitter.ts `AgentStatusSummaryPayload`). The exchange routes it to Life, which colours
 * Otto's light from its worst component and alarms on Otto's silence against this reporting period.
 *
 * Only what Otto measures itself:
 *   kiosk     — the kiosk's last check-in (deviceState/kiosk.lastHeartbeat, the ~60 s heartbeat callable),
 *               stale past the same 3 min that evaluateSchedules uses to mark it offline.
 *   scheduler — evaluateSchedules' watermark (system/scheduler.lastEvaluatedAt). It runs every minute and
 *               fires reminders and re-locks gates; stale past 5 min means that has stopped.
 *   lens      — one contract read under Otto's token: every chat and skin call starts with it, and there is
 *               no fallback when it fails.
 *   job:*     — how each scheduled function's last run ended (lib/scheduled-jobs.ts).
 * Otto has no calendar sync of its own (Life interprets the calendar into Otto's schedule), so it reports none.
 */
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { jobParts } from '../lib/jobs';
import { COLLECTIONS, SINGLETON_IDS } from '../lib/types';
import { STALE_HEARTBEAT_MS, WATERMARK } from '../services/schedules';
import { probeLens } from '../swarm/lens-call';
import { settings } from '../profile/settings';
import { postCommand, type PostResult } from './client';

export type Status = 'green' | 'yellow' | 'red';
export interface HealthComponent {
  id: string;
  category: 'connection' | 'credential' | 'service';
  status: Status;
  detail: string;
  checkedAt: string;
}

/** The status payload Life ingests, less what the emitter stamps (sequenceNumber, generatedAt). */
export interface OttoStatusSummary {
  sourceAgent: 'rupert_otto';
  periodStart: string;
  periodEnd: string;
  health: Status;
  healthReason?: string;
  components: HealthComponent[];
  autoActionsCount: number;
  pendingItemsCount: number;
  recentEscalationCandidates: number;
  recentQualityFailures: number;
  budgetBurnPct: number;
  /** Who the parents are, for the tool Rupert sends their messages with. */
  parents: { id: string; name: string }[];
}

/** Life's sourceAgent key for Otto (underscore form, like rupert_pm / rupert_pr). The exchange agentId is `rupert-otto`. */
export const OTTO_SOURCE_AGENT = 'rupert_otto' as const;
export const PERIOD_MIN = 15;
export const SCHEDULER_STALE_MS = 5 * 60_000;
export const STATUS_TYPE = 'AGENT_STATUS_SUMMARY';
/** Life is where the exchange routes AGENT_STATUS_SUMMARY. */

const ago = (iso: string, nowMs: number): string => {
  const m = Math.round((nowMs - Date.parse(iso)) / 60_000);
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** Otto's components. Pure. */
export function ottoComponents(x: {
  kioskHeartbeatAt: string | null;
  schedulerAt: string | null;
  lens: { ok: boolean; detail: string; direct?: boolean };
}, nowMs: number): HealthComponent[] {
  const checkedAt = new Date(nowMs).toISOString();

  const kiosk: HealthComponent = !x.kioskHeartbeatAt
    ? { id: 'kiosk', category: 'service', status: 'yellow', detail: 'Kiosk: no check-in on record', checkedAt }
    : nowMs - Date.parse(x.kioskHeartbeatAt) > STALE_HEARTBEAT_MS
      ? { id: 'kiosk', category: 'service', status: 'red', detail: `Kiosk: offline — last check-in ${ago(x.kioskHeartbeatAt, nowMs)}`, checkedAt }
      : { id: 'kiosk', category: 'service', status: 'green', detail: `Kiosk: online (checked in ${ago(x.kioskHeartbeatAt, nowMs)})`, checkedAt };

  const scheduler: HealthComponent = !x.schedulerAt
    ? { id: 'scheduler', category: 'service', status: 'yellow', detail: 'Scheduler: no run on record', checkedAt }
    : nowMs - Date.parse(x.schedulerAt) > SCHEDULER_STALE_MS
      ? { id: 'scheduler', category: 'service', status: 'red', detail: `Scheduler: stopped — last run ${ago(x.schedulerAt, nowMs)}; reminders and gate re-locks are not firing`, checkedAt }
      : { id: 'scheduler', category: 'service', status: 'green', detail: `Scheduler: ran ${ago(x.schedulerAt, nowMs)}`, checkedAt };

  const lens: HealthComponent = x.lens.direct
    ? { id: 'claude', category: 'connection', status: x.lens.ok ? 'green' : 'red', detail: x.lens.ok ? `Claude: ${x.lens.detail}` : `Claude: did not answer (${x.lens.detail}). Otto's chat and skin calls fail`, checkedAt }
    : x.lens.ok
    ? { id: 'lens', category: 'connection', status: 'green', detail: `Lens: reachable (${x.lens.detail})`, checkedAt }
    : { id: 'lens', category: 'connection', status: 'red', detail: `Lens: unreachable (${x.lens.detail}) — Otto's chat and skin calls fail`, checkedAt };

  return [kiosk, scheduler, lens];
}

export function worst(cs: HealthComponent[]): Status {
  return cs.some((c) => c.status === 'red') ? 'red' : cs.some((c) => c.status === 'yellow') ? 'yellow' : 'green';
}

/** The summary for one period. Pure. Otto has no auto-actions, escalations, judged quality or budget to report. */
export function statusSummary(components: HealthComponent[], nowMs: number): OttoStatusSummary {
  const degraded = components.filter((c) => c.status !== 'green');
  return {
    sourceAgent: OTTO_SOURCE_AGENT,
    periodStart: new Date(nowMs - PERIOD_MIN * 60_000).toISOString(),
    periodEnd: new Date(nowMs).toISOString(),
    health: worst(components),
    ...(degraded.length ? { healthReason: degraded.map((c) => (c.id.startsWith('job:') ? `${c.id.slice(4)}: ${c.detail}` : c.detail)).join(' | ') } : {}),
    components,
    autoActionsCount: 0,
    pendingItemsCount: 0,
    recentEscalationCandidates: 0,
    recentQualityFailures: 0,
    budgetBurnPct: 0,
    parents: settings.parents.map(({ id, name }) => ({ id, name })),
  };
}

const isoOf = (v: unknown): string | null => (v instanceof Timestamp ? v.toDate().toISOString() : null);

/** The next status sequence number (system/emitterState; `system` is server-only in the rules). */
async function nextSequenceNumber(db: Firestore): Promise<number> {
  const ref = db.collection(WATERMARK.collection).doc('emitterState');
  return db.runTransaction(async (tx) => {
    const n = (((await tx.get(ref)).get('agentStatusSummarySeq') as number | undefined) ?? 0) + 1;
    tx.set(ref, { agentStatusSummarySeq: n }, { merge: true });
    return n;
  });
}

export interface EmitDeps {
  db: Firestore;
  probe: () => Promise<{ ok: boolean; detail: string }>;
  post: (type: string, idempotencyKey: string, payload: Record<string, unknown>) => Promise<PostResult>;
}

/** Gather and post as rupert_otto. The exchange records the hop on the lens itself. */
export async function emitOttoStatus(deps: EmitDeps, nowMs = Date.now()): Promise<PostResult> {
  const { db } = deps;
  const [device, scheduler, lens, jobs] = await Promise.all([
    db.collection(COLLECTIONS.deviceState).doc(SINGLETON_IDS.deviceState).get(),
    db.collection(WATERMARK.collection).doc(WATERMARK.doc).get(),
    deps.probe(),
    jobParts(nowMs),
  ]);
  const components = [...ottoComponents({
    kioskHeartbeatAt: isoOf(device.get('lastHeartbeat')),
    schedulerAt: isoOf(scheduler.get('lastEvaluatedAt')),
    lens,
  }, nowMs), ...jobs];
  const sequenceNumber = await nextSequenceNumber(db);
  const payload = { ...statusSummary(components, nowMs), sequenceNumber, generatedAt: new Date(nowMs).toISOString() };
  const posted = await deps.post(STATUS_TYPE, `otto-status-${sequenceNumber}`, payload);
  logger.info('otto-status: emitted', { sequenceNumber, health: payload.health, commandId: posted.commandId });
  return posted;
}

export const liveEmitDeps = (db: Firestore): EmitDeps => ({
  db,
  probe: () => probeLens(),
  post: (type, key, payload) => postCommand(type, key, payload),
});
