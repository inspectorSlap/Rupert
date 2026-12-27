import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { emitAgentStatusSummary } from './emitter';
import { emitPublicStatus } from './public-status';
import { hasExchange } from './url';

import { COL } from '../firestore/collections';
import { lifeComponents, lifeExtras, rollup } from '../swarm/health-components';
import { isJob, partName, runAlarms, runJobAlarms } from '../swarm/health-alarm';
import { jobParts } from '../platform/jobs';
import { checkLensHeartbeat, readLensHealth } from '../swarm/lens-heartbeat';
export async function buildAndEmitLifeStatus(): Promise<void> {
  const periodEnd   = new Date();
  const periodStart = new Date(periodEnd.getTime() - 15 * 60_000);

  let lensAlerts = 0;
  let lensDown   = false;
  try {
    await checkLensHeartbeat();
    const lh = (await readLensHealth()) ?? {};
    lensAlerts = Array.isArray(lh['alerts']) ? lh['alerts'].length : 0;
    lensDown   = lh['heartbeatOk'] === false;
  } catch (e: any) { logger.warn('life-status: lensHealth read failed', { err: e?.message }); }

  let pending = 0;
  try {
    const snap = await db.collection(COL.tick_queue).orderBy('createdAt', 'desc').limit(50).get();
    pending = snap.docs.filter(d => d.data()['processed'] === false).length;
  } catch (e: any) { logger.warn('life-status: tick_queue read failed', { err: e?.message }); }

  const [parts, extras, jobs] = await Promise.all([lifeComponents(), lifeExtras(),
    jobParts().catch((e: any) => { logger.error('life-status: scheduled jobs not read', { err: e?.message }); return []; })]);
  const components = [...parts, ...jobs];
  const { health, degraded } = rollup(components);
  const healthReason = degraded.length ? degraded.map(c => `${isJob(c) ? `${partName(c.id)}: ` : ''}${c.detail}`).join(' | ') : undefined;
  await runAlarms('rupert_life', parts);
  await runJobAlarms('rupert_life', jobs);
  void lensDown;

  try {
    await emitAgentStatusSummary({
      sourceAgent:                'rupert_life',
      periodStart:                periodStart.toISOString(),
      periodEnd:                  periodEnd.toISOString(),
      health,
      ...(healthReason ? { healthReason } : {}),
      components,
      exchange:                   extras.exchange ?? undefined,
      lens:                       extras.lens ?? undefined,
      autoActionsCount:           0,
      pendingItemsCount:          pending,
      recentEscalationCandidates: 0,
      recentQualityFailures:      lensAlerts,
      budgetBurnPct:              0,
    });
    logger.info('life-status: emitted', { health, pending, lensAlerts });
  } catch (e: any) {
    logger.error('life-status: emit failed', { err: e?.message });
  }

  if (hasExchange) await emitPublicStatus({ lifeHealth: health, exchange: extras.exchange });
}
