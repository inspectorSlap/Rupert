import * as logger from 'firebase-functions/logger';
import { emitAgentAlert } from '../exchange/emitter';

export async function escalationAlert(
  signalType:      'DIGEST_CRITICAL' | 'DIGEST_OVERDUE',
  digestDate:      string,
  actionCount:     number,
  importanceScore: number,
): Promise<void> {
  const severity: 'critical' | 'high' =
    signalType === 'DIGEST_CRITICAL' ? 'critical' : 'high';

  const summary =
    signalType === 'DIGEST_CRITICAL'
      ? `Rupert digest from ${digestDate} unreviewed >48h — ${actionCount} auto-action${actionCount !== 1 ? 's' : ''} unacknowledged`
      : `Rupert digest from ${digestDate} unreviewed by evening — ${actionCount} auto-action${actionCount !== 1 ? 's' : ''} pending`;

  try {
    await emitAgentAlert({
      sourceAgent:   'rupert_pm',
      alertCategory: 'urgent_escalation',
      severity,
      summary:       summary.slice(0, 200),
      sourceContext: {
        entityId:   digestDate,
        entityType: 'daily_digest',
      },
    });

    logger.info('escalation-detector: AGENT_ALERT emitted', {
      signalType, digestDate, actionCount, importanceScore, severity,
    });
  } catch (err: any) {
    logger.warn('escalation-detector: failed to emit AGENT_ALERT', {
      signalType, digestDate, err: err?.message,
    });
  }
}

export async function budgetAlert(burnPct: number): Promise<void> {
  const severity: 'critical' | 'high' = burnPct >= 95 ? 'critical' : 'high';

  const summary = `Rupert PM budget burn at ${burnPct.toFixed(1)}%${burnPct >= 95 ? ' — critical threshold exceeded' : ' — approaching limit'}`;

  try {
    await emitAgentAlert({
      sourceAgent:   'rupert_pm',
      alertCategory: 'budget_warning',
      severity,
      summary:       summary.slice(0, 200),
      sourceContext: {
        entityType: 'budget',
      },
    });

    logger.info('escalation-detector: budget AGENT_ALERT emitted', { burnPct, severity });
  } catch (err: any) {
    logger.warn('escalation-detector: failed to emit budget AGENT_ALERT', {
      burnPct, err: err?.message,
    });
  }
}
