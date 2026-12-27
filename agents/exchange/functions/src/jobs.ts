import { getFirestore } from 'firebase-admin/firestore';
import { postToLife } from './alerts';
import { scheduledJobs, type JobPart } from './platform/scheduled-jobs';
import type { AgentStatusSummaryPayload } from './types';

/** `sealedSweep` runs hourly, so a report goes at least this often. Life calls the Exchange quiet when they stop. */
const PERIOD_MIN = 60;

/** The Exchange's status, in the shape every agent sends. Its scheduled jobs are all it reports: Life measures its delivery. */
export function jobReport(parts: JobPart[], sequenceNumber: number, nowMs: number): AgentStatusSummaryPayload & { components: JobPart[] } {
  const bad = parts.filter((p) => p.status !== 'green');
  return {
    sourceAgent: 'swarm_exchange', sequenceNumber,
    periodStart: new Date(nowMs - PERIOD_MIN * 60_000).toISOString(), periodEnd: new Date(nowMs).toISOString(),
    health: bad.some((p) => p.status === 'red') ? 'red' : bad.length ? 'yellow' : 'green',
    ...(bad.length ? { healthReason: bad.map((p) => `${p.id}: ${p.detail}`).join(' | ') } : {}),
    components: parts,
    autoActionsCount: 0, pendingItemsCount: 0, recentEscalationCandidates: 0, recentQualityFailures: 0, budgetBurnPct: 0,
    generatedAt: new Date(nowMs).toISOString(),
  };
}

/** After every scheduled run. It goes straight to Life's webhook, as the Exchange's alerts do. */
async function report(): Promise<void> {
  const db = getFirestore();
  const parts = await jobParts();
  const sequenceNumber = await db.runTransaction(async (tx) => {
    const ref = db.doc('meta/statusSeq');
    const n = (((await tx.get(ref)).get('value') as number | undefined) ?? 0) + 1;
    tx.set(ref, { value: n });
    return n;
  });
  await postToLife('AGENT_STATUS_SUMMARY', `exchange-status-${sequenceNumber}`, jobReport(parts, sequenceNumber, Date.now()));
}

export const { scheduledJob, jobParts } = scheduledJobs({ db: getFirestore, doc: (name) => getFirestore().collection('scheduledJobs').doc(name), afterRun: report });
