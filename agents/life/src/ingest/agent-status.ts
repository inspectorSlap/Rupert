import { db } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';

import { COL } from '../firestore/collections';
import { RAW, RAW_SUB } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import { hasExchange } from '../exchange/url';
import { runAlarms, runJobAlarms, reportingComponent } from '../swarm/health-alarm';

export async function handleAgentAlertSignal(payload: Record<string, any>): Promise<void> {
  const { sourceAgent, sequenceNumber } = payload;
  if (!sourceAgent || sequenceNumber == null) {
    logger.warn('accumulator: AGENT_ALERT missing required fields', { payload });
    return;
  }

  const alertId = `${sourceAgent}-alert-${sequenceNumber}-${Date.now()}`;

  await db.collection(COL.agent_alerts).doc(alertId).set({
    ...payload,
    alertId,
    receivedAt: new Date().toISOString(),
    acknowledged: false,
  });

  await updateAgentMeta(sourceAgent, sequenceNumber, 'alert');

  logger.info('accumulator: AGENT_ALERT persisted', { alertId, sourceAgent, sequenceNumber });
}

export async function handleAgentStatusSummarySignal(payload: Record<string, any>): Promise<void> {
  const { sourceAgent, sequenceNumber } = payload;
  if (!sourceAgent || sequenceNumber == null) {
    logger.warn('accumulator: AGENT_STATUS_SUMMARY missing required fields', { payload });
    return;
  }

  const snapshotId = `${sourceAgent}-status-${sequenceNumber}-${Date.now()}`;

  await db.collection(RAW.agent_status).doc(sourceAgent)
    .collection(RAW_SUB.snapshots).doc(snapshotId).set({
      ...payload,
      snapshotId,
      receivedAt: new Date().toISOString(),
    });

  await updateAgentMeta(sourceAgent, sequenceNumber, 'status');
  if (hasExchange && sourceAgent === 'rupert_life' && payload.generatedAt) {
    await db.collection(COL.exchangeChecks).doc(String(sequenceNumber))
      .set({ deliveredAt: new Date().toISOString(), roundTripMs: Date.now() - Date.parse(payload.generatedAt) }, { merge: true }).catch(() => {});
  }
  await runAlarms(sourceAgent, [reportingComponent(sourceAgent, new Date().toISOString(), null, Date.now())]).catch(() => {});

  // Life's own were checked before its report went out, so they are told even when the Exchange is down.
  if (sourceAgent !== 'rupert_life' && Array.isArray(payload.components)) await runJobAlarms(sourceAgent, payload.components);

  logger.info('accumulator: AGENT_STATUS_SUMMARY persisted', { snapshotId, sourceAgent, sequenceNumber });

  const prev = await db.collection(COL.signalOutputs).doc('workload').get();
  // Agents that reported through an Exchange that is gone would read as silent for ever.
  const others = hasExchange ? (prev.get('current.value.agents') as Record<string, unknown>) ?? {} : {};
  const agents = { ...others, [sourceAgent]: { ...payload, snapshotId } };
  await publishSignalOutput('workload', 'current', { agents }, {
    from: [`${RAW.agent_status}/${sourceAgent}/${RAW_SUB.snapshots}/${snapshotId}`], sources: Object.keys(agents),
  }).catch((err: any) => logger.error('workload signal publish failed', { err: err?.message }));
}

async function updateAgentMeta(
  sourceAgent: string,
  sequenceNumber: number,
  signalType: 'alert' | 'status'
): Promise<void> {
  const metaRef = db.collection(RAW.agent_status).doc(sourceAgent).collection(RAW_SUB._meta).doc('state');

  await db.runTransaction(async (tx) => {
    const metaSnap = await tx.get(metaRef);
    const meta = metaSnap.exists ? metaSnap.data()! : { lastAlertSeq: -1, lastStatusSeq: -1 };

    const seqKey = signalType === 'alert' ? 'lastAlertSeq' : 'lastStatusSeq';
    const lastSeq = (meta[seqKey] ?? -1) as number;

    const expectedSeq = lastSeq + 1;
    const gap = sequenceNumber - expectedSeq;

    const updates: Record<string, any> = {
      [seqKey]: Math.max(lastSeq, sequenceNumber),
      lastReceivedAt: new Date().toISOString(),
      [`last${signalType === 'alert' ? 'Alert' : 'Status'}At`]: new Date().toISOString(),
    };

    if (gap > 5) {
      updates.gapDetected = true;
      updates.gapDetails = { expectedSeq, receivedSeq: sequenceNumber, gapSize: gap, detectedAt: new Date().toISOString() };
      logger.warn('accumulator: sequence gap detected', { sourceAgent, expectedSeq, receivedSeq: sequenceNumber, gap });
    } else if (gap > 0 && lastSeq !== -1) {
      logger.info('accumulator: small sequence gap', { sourceAgent, expectedSeq, receivedSeq: sequenceNumber, gap });
    }

    if (metaSnap.exists) {
      tx.update(metaRef, updates);
    } else {
      tx.set(metaRef, updates);
    }
  });
}

export async function checkAgentSilence(knownAgents: string[]): Promise<void> {
  const workload = await db.collection(COL.signalOutputs).doc('workload').get().catch(() => null);
  for (const agentId of knownAgents) {
    try {
      const meta = (await db.collection(RAW.agent_status).doc(agentId).collection(RAW_SUB._meta).doc('state').get()).data() ?? {};
      // The Exchange's alerts leave a time here too, so before its first report it isn't silent.
      if (agentId === 'swarm_exchange' && !meta.lastStatusAt) continue;
      const snap = (workload?.get(`current.value.agents.${agentId}`) ?? {}) as { periodStart?: string; periodEnd?: string };
      const periodMin = snap.periodStart && snap.periodEnd ? Math.round((Date.parse(snap.periodEnd) - Date.parse(snap.periodStart)) / 60_000) : null;
      await runAlarms(agentId, [reportingComponent(agentId, meta.lastReceivedAt ?? null, periodMin, Date.now())]);
    } catch (e: any) {
      logger.warn('agent silence check failed', { agentId, err: e?.message });
    }
  }
}
