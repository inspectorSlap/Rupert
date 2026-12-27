import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { alertDedupId, type UnhandledKind } from './routes';
import { expireAfter, RETENTION } from './retention';

/**
 * Unhandled exchange events page operator (2026-10-18).
 *
 * Anything the exchange can't deliver — an unknown or unrouted command type, a command that went
 * dead (target webhook missing or erroring), a lead push no owner agent accepted — used to end as a
 * console line or a `deadLetters` row nobody read. raiseUnhandled records it in `exchangeAlerts` and
 * forwards it to Life as an AGENT_ALERT (severity high), which Life pushes to the phone.
 *
 *  - De-duped: one alert per (kind, type, agent) per UTC hour; repeats bump `count` and don't re-page.
 *  - Non-production runModes are recorded but don't page.
 *  - Never throws. If Life itself is what's failing, the alert can't reach it either; the record
 *    stays here (`delivered:false`) and Life's own bridge check (its status round trip) pages that case.
 */
export interface UnhandledEvent {
  kind:       UnhandledKind;
  type:       string;
  agentId:    string;
  reason:     string;
  runMode?:   string;
  commandId?: string;
}

const KIND_LABEL: Record<UnhandledKind, string> = {
  unknown_type:     'rejected an unknown command type',
  unrouted_type:    'rejected a command type with no consumer',
  dead_command:     'could not deliver a command',
  lead_undelivered: 'could not deliver a lead push',
  exchange_only_type:    'refused an agent posting an exchange-only type',
  wrong_sender:          'refused a type from an agent that is not its sender',
  sealed_refused:        'refused a sealed item',
  sealed_expired_unread: 'saw a sealed item expire unread',
  key_overdue:           'found an agent key overdue for rotation',
  credential_due:        'found a credential that needs replacing',
};

/** The alert text. Pure (exported for tests). */
export function alertSummary(e: UnhandledEvent): string {
  if (e.kind === 'credential_due') return `Credentials, ${e.agentId}: ${e.reason}`.slice(0, 200);
  return `Exchange ${KIND_LABEL[e.kind]}: ${e.type} from ${e.agentId} — ${e.reason}`.slice(0, 200);
}

/** The Exchange's own word to Life: its alerts, and its status (jobs.ts). */
export async function postToLife(type: 'AGENT_ALERT' | 'AGENT_STATUS_SUMMARY', commandId: string, payload: unknown): Promise<void> {
  const life = (await getFirestore().collection('agents').doc('rupert-life').get()).data() as { webhookUrl?: string; webhookSecret?: string } | undefined;
  if (!life?.webhookUrl) throw new Error('rupert-life has no webhookUrl');
  const res = await fetch(life.webhookUrl, {
    method:  'POST',
    headers: {
      'Content-Type':      'application/json',
      'x-rupert-run-mode': 'production',
      ...(life.webhookSecret && { 'x-webhook-secret': life.webhookSecret }),
    },
    body: JSON.stringify({ commandId, type, payload }),
  });
  if (!res.ok) throw new Error(`Life webhook HTTP ${res.status}`);
}

export async function raiseUnhandled(e: UnhandledEvent, now = new Date()): Promise<void> {
  const db = getFirestore();
  const id = alertDedupId(e.kind, e.type, e.agentId, now);
  const ref = db.collection('exchangeAlerts').doc(id);
  try {
    try {
      await ref.create({ ...e, count: 1, firstAt: now.toISOString(), lastAt: now.toISOString(), delivered: false, expireAt: expireAfter(now.getTime(), RETENTION.alert) });
    } catch {
      // Already raised this hour: count it, don't page again.
      await ref.set({ count: FieldValue.increment(1), lastAt: now.toISOString(), lastReason: e.reason, expireAt: expireAfter(now.getTime(), RETENTION.alert) }, { merge: true });
      return;
    }
    console.error('exchange: unhandled event', e);
    if ((e.runMode ?? 'production') !== 'production') return;

    const seq = await db.runTransaction(async tx => {
      const c = db.doc('meta/alertSeq');
      const n = (((await tx.get(c)).get('value') as number | undefined) ?? -1) + 1;
      tx.set(c, { value: n });
      return n;
    });
    await postToLife('AGENT_ALERT', `exchange-alert-${id}`, {
      sourceAgent:    'swarm_exchange',
      sequenceNumber: seq,
      alertCategory:  'unhandled_event',
      severity:       'high',
      summary:        alertSummary(e),
      sourceContext:  { entityId: e.commandId ?? e.type, entityType: 'exchange_command' },
      generatedAt:    now.toISOString(),
    });
    await ref.set({ delivered: true }, { merge: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('exchange: unhandled-event alert not delivered', { id, err: msg });
    await ref.set({ deliveryError: msg.slice(0, 300) }, { merge: true }).catch(() => {});
  }
}
