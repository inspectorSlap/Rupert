import { learnZones } from '../platform/whereabouts';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { _recordExchangeHealth } from '../swarm/exchange-client';
import { exchangeApiKey } from './key';
import { EXCHANGE_URL, hasExchange } from './url';
import type { WorkDayReport } from '../swarm/work-day';
import type { AttentionReport } from '../attention/schema';

const POST_COMMAND_URL = `${EXCHANGE_URL}/postCommand`;

export interface AgentAlertPayload {
  sourceAgent:    string;
  sequenceNumber: number;
  alertCategory:  'urgent_escalation' | 'quality_failure_critical' | 'drift_detected' | 'budget_warning' | 'auto_action_pattern_concern' | 'other';
  severity:       'high' | 'critical';
  summary:        string;
  detailsUrl?:    string;
  sourceContext: {
    correlationId?: string;
    entityId?:      string;
    entityType?:    string;
  };
  generatedAt:    string;
  expiresAt?:     string;
}

export interface AgentStatusSummaryPayload {
  sourceAgent:                 string;
  sequenceNumber:              number;
  periodStart:                 string;
  periodEnd:                   string;
  health:                      'green' | 'yellow' | 'red';
  healthReason?:               string;
  components?: Array<{
    id:        string;
    category:  'connection' | 'credential' | 'service';
    status:    'green' | 'yellow' | 'red';
    detail:    string;
    checkedAt: string;
  }>;
  recentAutoActions?: Array<{ type: string; summary: string; ticketLink: string | null; at: string | null }>;
  workDay?: WorkDayReport | null;
  attention?: AttentionReport | null;
  autoActionsCount:            number;
  pendingItemsCount:           number;
  recentEscalationCandidates:  number;
  recentQualityFailures:       number;
  evalStatus?: {
    surfacesInDailyWindow:     number;
    mostRecentBaselineDriftPp: number;
    lastEvalRunAt:             string;
  };
  budgetBurnPct:               number;
  generatedAt:                 string;
}

type SeqField = 'agentAlertSeq' | 'agentStatusSummarySeq';

async function nextSequenceNumber(field: SeqField): Promise<number> {
  const ref = db.doc('swarm/emitterState');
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

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function postWithRetry(
  body: Record<string, unknown>,
  idempotencyKey: string,
  answered?: (reply: unknown) => Promise<void>,
): Promise<boolean> {
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) {
    logger.warn('SWARM_API_KEY not set — skipping exchange emit', { idempotencyKey });
    return false;
  }

  let lastStatus: number | null = null;
  let lastError  = '';
  for (let attempt = 0; attempt < BACKOFF_DELAYS_MS.length; attempt++) {
    if (BACKOFF_DELAYS_MS[attempt] > 0) {
      await sleep(BACKOFF_DELAYS_MS[attempt]);
    }

    try {
      const res = await fetch(POST_COMMAND_URL, {
        method:  'POST',
        headers: {
          'Content-Type':         'application/json',
          'x-swarm-api-key':      apiKey,
          'x-rupert-run-mode':    'production',
        },
        body: JSON.stringify({ idempotencyKey, ...body }),
      });

      if (res.ok) {
        logger.info('Exchange emit succeeded', { idempotencyKey, attempt: attempt + 1 });
        await _recordExchangeHealth({ ok: true, status: res.status, attempts: attempt + 1 }, String(body.type));
        if (answered) await res.json().then((said: any) => answered(said?.reply)).catch((err: any) => logger.warn('Exchange reply was not used', { idempotencyKey, err: err?.message }));
        return true;
      }

      const text = await res.text().catch(() => '');
      lastStatus = res.status;
      lastError  = text;
      logger.warn('Exchange emit attempt failed', {
        idempotencyKey, attempt: attempt + 1, status: res.status, text: text.slice(0, 200),
      });
    } catch (err: any) {
      lastStatus = null;
      lastError  = String(err?.message ?? err);
      logger.warn('Exchange emit attempt threw', {
        idempotencyKey, attempt: attempt + 1, err: err?.message,
      });
    }
  }

  logger.error('Exchange emit failed after all retries — queuing to pendingSignals', { idempotencyKey });
  await _recordExchangeHealth({ ok: false, status: lastStatus, error: lastError, attempts: BACKOFF_DELAYS_MS.length }, String(body.type));
  try {
    await db.collection('swarm/pendingSignals/queue').add({
      idempotencyKey,
      body,
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (qErr: any) {
    logger.error('Failed to queue pending signal', { idempotencyKey, err: qErr?.message });
  }

  return false;
}

async function writeReplayLog(
  idempotencyKey: string,
  type:           string,
  payload:        Record<string, unknown>,
  success:        boolean,
): Promise<void> {
  const now = new Date();

  try {
    await db.collection('swarm/replayLog/entries').add({
      idempotencyKey,
      type,
      payload,
      success,
      generatedAt: admin.firestore.Timestamp.fromDate(now),
    });

    const cutoff = admin.firestore.Timestamp.fromDate(new Date(now.getTime() - 24 * 60 * 60_000));
    const staleSnap = await db.collection('swarm/replayLog/entries')
      .where('generatedAt', '<', cutoff)
      .limit(50)
      .get();

    if (!staleSnap.empty) {
      const batch = db.batch();
      staleSnap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err: any) {
    logger.warn('replayLog write/purge failed', { idempotencyKey, err: err?.message });
  }
}

export async function emitAgentAlert(
  payload: Omit<AgentAlertPayload, 'sequenceNumber' | 'generatedAt'>,
): Promise<void> {
  if (!hasExchange) {
    const { sendSystemAlert } = await import('../gchat/notify');
    await sendSystemAlert(payload.alertCategory.replace(/_/g, ' '), payload.summary, payload.severity === 'critical' ? 'critical' : 'warning');
    return;
  }
  const sequenceNumber = await nextSequenceNumber('agentAlertSeq');
  const generatedAt    = new Date().toISOString();
  const fullPayload: AgentAlertPayload = { ...payload, sequenceNumber, generatedAt };
  const idempotencyKey = `agent-alert-${sequenceNumber}`;

  const success = await postWithRetry(
    { type: 'AGENT_ALERT', payload: fullPayload },
    idempotencyKey,
  );

  await writeReplayLog(idempotencyKey, 'AGENT_ALERT', fullPayload as unknown as Record<string, unknown>, success);
}

export async function emitAgentStatusSummary(
  payload: Omit<AgentStatusSummaryPayload, 'sequenceNumber' | 'generatedAt'>,
): Promise<void> {
  if (!hasExchange) return;
  const sequenceNumber = await nextSequenceNumber('agentStatusSummarySeq');
  const generatedAt    = new Date().toISOString();
  const fullPayload: AgentStatusSummaryPayload = { ...payload, sequenceNumber, generatedAt };
  const idempotencyKey = `agent-status-${sequenceNumber}`;

  const success = await postWithRetry(
    { type: 'AGENT_STATUS_SUMMARY', payload: fullPayload },
    idempotencyKey,
    learnZones,
  );

  await writeReplayLog(idempotencyKey, 'AGENT_STATUS_SUMMARY', fullPayload as unknown as Record<string, unknown>, success);
}
