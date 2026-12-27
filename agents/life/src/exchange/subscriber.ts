import * as logger from 'firebase-functions/logger';
import { handleAgentAlertSignal, handleAgentStatusSummarySignal } from '../ingest/agent-status';
import { deliver, type DeliveryEntry } from '../comms/deliver';
import { relayedFrom } from '../comms/made-by';

const ALERT_SENDER: Record<string, string> = { swarm_exchange: 'Swarm exchange', rupert_pm: 'RupertPM', rupert_life: 'Rupert Life' };

export function agentAlertPush(payload: Record<string, any>): DeliveryEntry | null {
  const severity = payload?.severity;
  if (severity !== 'high' && severity !== 'critical') return null;
  const who = ALERT_SENDER[payload.sourceAgent] ?? String(payload.sourceAgent ?? 'unknown agent');
  const icon = severity === 'critical' ? '🔴' : '🟠';
  return {
    source:    'swarm-alert',
    madeBy:    relayedFrom(who),
    severity:  severity === 'critical' ? 'critical' : 'warning',
    title:     `${icon} ${who}: ${String(payload.alertCategory ?? 'alert').replace(/_/g, ' ')}`,
    body:      String(payload.summary ?? '').slice(0, 300),
    dedupKey:  `agent-alert:${payload.sourceAgent}:${payload.sequenceNumber}`,
    grounding: {
      sourceAgent:   String(payload.sourceAgent ?? ''),
      alertCategory: String(payload.alertCategory ?? ''),
      ...(payload.sourceContext?.entityId   ? { entityId:   String(payload.sourceContext.entityId) }   : {}),
      ...(payload.sourceContext?.entityType ? { entityType: String(payload.sourceContext.entityType) } : {}),
    },
  };
}

export async function handleAgentAlert(payload: Record<string, any>): Promise<void> {
  await handleAgentAlertSignal(payload);
  const push = agentAlertPush(payload);
  if (push) {
    await deliver(push).catch(e => logger.error('agent alert: push failed', { sourceAgent: payload?.sourceAgent, err: e?.message }));
  }
}

export async function handleAgentStatusSummary(payload: Record<string, any>): Promise<void> {
  await handleAgentStatusSummarySignal(payload);
}
