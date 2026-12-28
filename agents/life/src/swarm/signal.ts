import { zonesForPm } from '../platform/whereabouts';
import * as logger from 'firebase-functions/logger';
import { deliver } from '../comms/deliver';
import { relayedFrom } from '../comms/made-by';
import { db } from '../firestore/admin';
import { handleSchedulingOptions, handleBookingConfirmed } from './scheduling-client';
import { handleAgentAlert, handleAgentStatusSummary } from '../exchange/subscriber';
import { onSealedReady } from '../sealed/client';
import { onOperatorAlert } from './operator-alert';

import { COL } from '../firestore/collections';
interface LeadPayload {
  leadId: string;
  sourceUrl: string;
  contactName?: string;
  contactEmail?: string;
  relevanceScore: number;
  urgencyWeight: number;
  chatLink: string;
  summary: string;
}

export interface SwarmSignalBody {
  signalId?:  string;
  commandId?: string;
  type:       string;
  fromAgentId?: string;
  snrScore?:  number;
  payload:    Record<string, any>;
}

export async function handleSwarmSignal(
  body: SwarmSignalBody,

  webhookSecret: string | readonly string[] | undefined,
  incomingSecret: string | undefined,
): Promise<{ ok: boolean; error?: string; reply?: unknown }> {
  const accepted = (typeof webhookSecret === 'string' ? [webhookSecret] : webhookSecret ?? []).map((s) => s.trim()).filter(Boolean);
  if (!incomingSecret || !accepted.includes(incomingSecret.trim())) {
    logger.warn('swarmSignal: unauthorized request — secret mismatch');
    return { ok: false, error: 'Unauthorized' };
  }
  return dispatchSwarmSignal(body);
}

const FROM_RUPERTDEV = new Set(['rupert-dev']);

export function devswarmSenderRefusal(type: string, fromAgentId: string | undefined): string | null {
  if (!type.startsWith('DEVSWARM_')) return null;
  if (!fromAgentId) return `${type} came with no sender; only RupertDev sends it`;
  return FROM_RUPERTDEV.has(fromAgentId) ? null : `${type} is RupertDev's to send`;
}

async function dispatchSwarmSignal(body: SwarmSignalBody): Promise<{ ok: boolean; error?: string; reply?: unknown }> {
  const refused = devswarmSenderRefusal(String(body.type ?? ''), body.fromAgentId);
  if (refused) { logger.warn('swarmSignal: refused', { type: body.type, from: body.fromAgentId ?? null }); return { ok: false, error: refused }; }
  if (body.type === 'SEALED_READY') return onSealedReady(body.payload, body.fromAgentId);
  if (body.type?.startsWith('DEVSWARM_')) {
    if (privateSubscriber) return privateSubscriber(body);
    return { ok: false, error: 'Unhandled type: ' + body.type };
  }
  if (body.type === 'OPERATOR_ALERT') return onOperatorAlert(body.payload);

  if (body.type === 'LEAD_NOTIFY') {
    const { signalId, snrScore, payload } = body;
    const lead = payload as LeadPayload;

    if (!lead?.chatLink) {
      logger.warn('swarmSignal: missing chatLink in payload', { signalId });
      return { ok: false, error: 'Missing chatLink' };
    }

    const contact = lead.contactName ?? lead.contactEmail ?? 'Unknown';
    const score   = Math.round((snrScore ?? 0) * 100);

    await deliver({
      madeBy: relayedFrom('PM'),
      source: 'leads',
      title: '🔔 Lead alert',
      body: `[${score}% SNR] ${contact}: ${lead.summary} → ${lead.chatLink}`,
    });

    logger.info('swarmSignal: lead notification sent', { signalId, contact, snrScore });
    return { ok: true };
  }

  if (body.type === 'SCHEDULING_OPTIONS') {
    await handleSchedulingOptions(body.payload as any);
    return { ok: true };
  }

  if (body.type === 'BOOKING_CONFIRMED') {
    if (body.fromAgentId !== 'rupert-pm') return { ok: false, error: 'BOOKING_CONFIRMED is accepted only from rupert-pm' };
    await handleBookingConfirmed(body.payload as any);
    return { ok: true };
  }

  if (body.type === 'CLARIFICATION_NEEDED') {
    logger.warn('swarmSignal: clarification needed', body.payload);
    return { ok: true };
  }

  if (body.type === 'TICKET_CREATED') {
    const { requestId, taskId, taskUrl, title } = body.payload as {
      requestId: string; taskId: string; taskUrl: string; title: string;
    };
    await db.collection(COL.pendingTickets).doc(requestId).set(
      { status: 'created', taskId, taskUrl, resolvedAt: new Date().toISOString() },
      { merge: true }
    );
    logger.info('swarmSignal: ticket created — result stored for chat pickup', { requestId, taskUrl, title });
    return { ok: true };
  }

  if (body.type === 'AGENT_ALERT') {
    await handleAgentAlert(body.payload);
    return { ok: true };
  }

  if (body.type === 'AGENT_STATUS_SUMMARY') {
    await handleAgentStatusSummary(body.payload);
    // PM works on the operator's clock too. His report is answered with the time zones they have been in, and no place.
    return body.fromAgentId === 'rupert-pm' ? { ok: true, reply: { stays: await zonesForPm() } } : { ok: true };
  }

  logger.error('swarmSignal: unhandled type', { type: body.type, commandId: body.commandId, signalId: body.signalId });
  return { ok: false, error: `Unhandled type: ${String(body.type)}` };
}
export type PrivateSubscriber = (body: SwarmSignalBody) => Promise<{ok: boolean; error?: string}>;
let privateSubscriber: PrivateSubscriber | undefined;
export function bindPrivateSubscriber(handler: PrivateSubscriber): void { privateSubscriber = handler; }
