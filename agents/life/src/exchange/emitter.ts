import { settings } from '../profile/settings';
import { exchangeApiKey } from './key';
import { hasExchange } from './url';
import { handleAgentStatusSummary } from './subscriber';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';

import { COL } from '../firestore/collections';
const EXCHANGE_URL = settings.exchangeUrl + '/postCommand';

export interface AgentStatusSummaryPayload {
  sourceAgent:                 string;
  sequenceNumber:              number;
  periodStart:                 string;
  periodEnd:                   string;
  health:                      'green' | 'yellow' | 'red';
  healthReason?:               string;

  components?:                 { id: string; category: string; status: 'green' | 'yellow' | 'red'; detail: string; checkedAt: string }[];

  exchange?:                   object;
  lens?:                       object;
  autoActionsCount:            number;
  pendingItemsCount:           number;
  recentEscalationCandidates:  number;
  recentQualityFailures:       number;
  budgetBurnPct:               number;
  generatedAt:                 string;
}

async function nextSequenceNumber(field = 'agentStatusSummarySeq'): Promise<number> {
  const ref = db.collection(COL.swarm).doc('emitterState');
  let seq = 0;
  await db.runTransaction(async (txn) => {
    const snap = await txn.get(ref);
    const current = (snap.data()?.[field] as number | undefined) ?? 0;
    seq = current + 1;
    txn.set(ref, { [field]: seq }, { merge: true });
  });
  return seq;
}

const BACKOFF_DELAYS_MS = [0, 1_000, 4_000, 16_000, 64_000];
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function recordExchangeCheck(seq: number | null, r: { ok: boolean; attempts: number; status: number | null; latencyMs: number | null; error: string | null }): Promise<void> {
  if (seq == null) return;
  await db.collection(COL.exchangeChecks).doc(String(seq)).set({ seq, kind: 'life-status-post', at: new Date().toISOString(), ...r }, { merge: true })
    .catch((e: any) => logger.warn('exchange check record failed (non-fatal)', { err: e?.message }));
}

async function postWithRetry(body: Record<string, unknown>, idempotencyKey: string, seq: number | null = null): Promise<boolean> {
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) {
    logger.warn('RUPERT_LIFE_SWARM_KEY not set — skipping exchange emit', { idempotencyKey });
    return false;
  }
  let firstLatency: number | null = null, lastStatus: number | null = null, lastError: string | null = null;
  for (let attempt = 0; attempt < BACKOFF_DELAYS_MS.length; attempt++) {
    if (BACKOFF_DELAYS_MS[attempt] > 0) await sleep(BACKOFF_DELAYS_MS[attempt]);
    const t0 = Date.now();
    try {
      const res = await fetch(EXCHANGE_URL, {
        method:  'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-swarm-api-key':   apiKey,
          'x-rupert-run-mode': 'production',
        },
        body: JSON.stringify({ idempotencyKey, ...body }),
      });
      if (firstLatency == null) firstLatency = Date.now() - t0;
      lastStatus = res.status;
      if (res.ok) {
        logger.info('life exchange emit succeeded', { idempotencyKey, attempt: attempt + 1 });
        await recordExchangeCheck(seq, { ok: true, attempts: attempt + 1, status: res.status, latencyMs: firstLatency, error: null });
        return true;
      }
      const text = await res.text().catch(() => '');
      lastError = `HTTP ${res.status}: ${text.slice(0, 160)}`;
      logger.warn('life exchange emit attempt failed', {
        idempotencyKey, attempt: attempt + 1, status: res.status, text: text.slice(0, 200),
      });
    } catch (err: any) {
      if (firstLatency == null) firstLatency = Date.now() - t0;
      lastError = String(err?.message ?? err).slice(0, 200);
      logger.warn('life exchange emit attempt threw', { idempotencyKey, attempt: attempt + 1, err: err?.message });
    }
  }
  logger.error('life exchange emit failed after all retries', { idempotencyKey });
  await recordExchangeCheck(seq, { ok: false, attempts: BACKOFF_DELAYS_MS.length, status: lastStatus, latencyMs: firstLatency, error: lastError });
  return false;
}

export async function emitAgentStatusSummary(
  payload: Omit<AgentStatusSummaryPayload, 'sequenceNumber' | 'generatedAt'>,
): Promise<void> {
  const sequenceNumber = await nextSequenceNumber();
  const generatedAt    = new Date().toISOString();
  const fullPayload: AgentStatusSummaryPayload = { ...payload, sequenceNumber, generatedAt };
  // The report goes out and comes back through the Exchange. Without one Life files his own, for his health page.
  if (!hasExchange) { await handleAgentStatusSummary(JSON.parse(JSON.stringify(fullPayload))); return; }
  await postWithRetry({ type: 'AGENT_STATUS_SUMMARY', payload: fullPayload }, `agent-status-${sequenceNumber}`, sequenceNumber);
}

export async function emitStateOverride(name: string, payload: Record<string, unknown>): Promise<boolean> {
  if (!hasExchange) return false;
  const seq = await nextSequenceNumber(`stateOverrideSeq_${name}`);
  return postWithRetry({ type: 'STATE_OVERRIDE', payload }, `${name}-${seq}`);
}
