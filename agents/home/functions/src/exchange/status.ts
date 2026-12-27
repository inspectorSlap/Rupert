// RupertHome's health, reported to the swarm: an AGENT_STATUS_SUMMARY every PERIOD_MIN minutes, the shape PM, PR, Otto and
// Life send. The exchange routes it to Life, which colours the agent by its worst component and alarms on silence.
//
// Only what RupertHome measures itself:
//   weather  the published weather topic: its status, and its age against its own TTL
//   house    when the Pi last fetched home data
//   lens     one contract-version read under our token, what every model call does first; `claude` when he is called directly
//   job:*    how each scheduled function's last run ended (platform/scheduled-jobs.ts)
import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import type { TopicEnvelope } from '../contracts/home-data-v1';
import { COL } from '../firestore/collections';
import { lastContactMs } from '../house/contact';
import { jobParts } from '../platform/jobs';
import { probeLens } from '../platform/lens-call';
import { readPublication } from '../publications/store';
import { postCommand, type PostResult } from './client';

export const STATUS_TYPE = 'AGENT_STATUS_SUMMARY';
/** The underscore form Life keys agents by. */
export const SOURCE_AGENT = 'rupert_home';
export const PERIOD_MIN = 15;
/** The Pi polls every minute and contact is written every five, so this is several missed polls, not one. */
export const HOUSE_QUIET_MS = 15 * 60_000;

const StatusSchema = z.enum(['green', 'yellow', 'red']);
type Status = z.infer<typeof StatusSchema>;
const ComponentSchema = z.strictObject({
  id: z.string(), category: z.enum(['connection', 'credential', 'service']), status: StatusSchema, detail: z.string(), checkedAt: z.iso.datetime(),
});
export type HealthComponent = z.infer<typeof ComponentSchema>;

/** The exchange's AgentStatusSummaryPayload, plus the components Life reads. */
export const AgentStatusSummarySchema = z.strictObject({
  sourceAgent: z.literal(SOURCE_AGENT),
  sequenceNumber: z.int().min(1),
  periodStart: z.iso.datetime(),
  periodEnd: z.iso.datetime(),
  health: StatusSchema,
  healthReason: z.string().optional(),
  components: z.array(ComponentSchema).min(1),
  autoActionsCount: z.int().min(0),
  pendingItemsCount: z.int().min(0),
  recentEscalationCandidates: z.int().min(0),
  recentQualityFailures: z.int().min(0),
  budgetBurnPct: z.number().min(0).max(100),
  generatedAt: z.iso.datetime(),
}).refine((s) => s.health === 'green' || !!s.healthReason, 'a degraded health needs its reason');
export type AgentStatusSummary = z.infer<typeof AgentStatusSummarySchema>;

const ago = (ms: number, nowMs: number): string => {
  const m = Math.max(0, Math.round((nowMs - ms) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

export interface HealthReadings { weather?: TopicEnvelope; houseContactMs: number | null; lens: { ok: boolean; detail: string; direct?: boolean } }

/** Pure. */
export function components(r: HealthReadings, nowMs: number): HealthComponent[] {
  const checkedAt = new Date(nowMs).toISOString();
  const row = (id: string, category: HealthComponent['category'], status: Status, detail: string): HealthComponent => ({ id, category, status, detail, checkedAt });

  const w = r.weather;
  const fetched = w ? Date.parse(w.fetchedAt) : 0;
  const weather = !w ? row('weather', 'service', 'yellow', 'Weather: nothing published yet')
    : nowMs - fetched > w.ttlSeconds * 1000 ? row('weather', 'service', 'red', `Weather: not refreshed since ${ago(fetched, nowMs)}`)
      : w.status === 'unavailable' ? row('weather', 'service', 'red', `Weather: no data (${w.reason})`)
        : row('weather', 'service', 'green', `Weather: refreshed ${ago(fetched, nowMs)}`);

  const house = r.houseContactMs === null ? row('house', 'connection', 'yellow', 'House: has not connected yet')
    : nowMs - r.houseContactMs > HOUSE_QUIET_MS ? row('house', 'connection', 'red', `House: last connected ${ago(r.houseContactMs, nowMs)}`)
      : row('house', 'connection', 'green', `House: connected ${ago(r.houseContactMs, nowMs)}`);

  const lens = r.lens.direct ? row('claude', 'connection', r.lens.ok ? 'green' : 'red', r.lens.ok ? `Claude: ${r.lens.detail}` : `Claude: did not answer (${r.lens.detail})`)
    : r.lens.ok ? row('lens', 'connection', 'green', `Lens: reachable (${r.lens.detail})`)
    : row('lens', 'connection', 'red', `Lens: unreachable (${r.lens.detail})`);
  return [weather, house, lens];
}

const worst = (cs: HealthComponent[]): Status => (['red', 'yellow'] as const).find((s) => cs.some((c) => c.status === s)) ?? 'green';

/** Pure. RupertHome takes no automatic actions and has no budget of its own, so those are zero, not unknown. */
export function statusSummary(cs: HealthComponent[], sequenceNumber: number, nowMs: number): AgentStatusSummary {
  const degraded = cs.filter((c) => c.status !== 'green');
  const at = new Date(nowMs).toISOString();
  return AgentStatusSummarySchema.parse({
    sourceAgent: SOURCE_AGENT, sequenceNumber, periodStart: new Date(nowMs - PERIOD_MIN * 60_000).toISOString(), periodEnd: at,
    health: worst(cs), ...(degraded.length ? { healthReason: degraded.map((c) => (c.id.startsWith('job:') ? `${c.id.slice(4)}: ${c.detail}` : c.detail)).join(' | ') } : {}), components: cs,
    autoActionsCount: 0, pendingItemsCount: 0, recentEscalationCandidates: 0, recentQualityFailures: 0, budgetBurnPct: 0, generatedAt: at,
  });
}

/** Per-source and forward-only: Life detects gaps on it. */
async function nextSequenceNumber(db: Firestore): Promise<number> {
  const ref = db.collection(COL.emitterState).doc('status');
  return db.runTransaction(async (tx) => {
    const n = (((await tx.get(ref)).get('sequence') as number | undefined) ?? 0) + 1;
    tx.set(ref, { sequence: n });
    return n;
  });
}

export interface StatusDeps { db: Firestore; probe?: typeof probeLens; post?: typeof postCommand; now?: () => number }

export async function emitStatus({ db, probe = probeLens, post = postCommand, now = Date.now }: StatusDeps): Promise<PostResult> {
  const [weather, houseContactMs, lens, jobs] = await Promise.all([readPublication(db, 'weather'), lastContactMs(db), probe(), jobParts()]);
  const nowMs = now();
  const summary = statusSummary([...components({ weather, houseContactMs, lens }, nowMs), ...jobs], await nextSequenceNumber(db), nowMs);
  const posted = await post(STATUS_TYPE, `home-status-${summary.sequenceNumber}`, summary);
  logger.info('status: sent', { sequenceNumber: summary.sequenceNumber, health: summary.health, commandId: posted.commandId });
  return posted;
}
