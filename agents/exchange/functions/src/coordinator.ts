import { claimBookingDelivery, updateBookingDelivery, BookingDeliveryInputError } from './booking-delivery';
import { onRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { v4 as uuidv4 } from 'uuid';
import { forwardAnalytics, forwardPython, pythonRequest } from './pm-analytics';
import { authenticateRequest } from './auth';
import { resolveRunMode } from './platform/context';
import { lookupRoute, ROUTES, senderAllowed, type AgentId } from './routes';
import { raiseUnhandled } from './alerts';
import { MAX_REPLY_BYTES } from './types';
import { LENS_SECRETS, stampHop } from './seam';
import { commandExpireAt, expireAfter, RETENTION } from './retention';
import type {
  Command,
  CommandType,
  CommandPayload,
  WorkWeekPayload,
  LeadPayload,
  SystemState,
  GatekeeperConfig,
  Signal,
  AgentRegistration,
} from './types';

// The time covers a client data query or a Python run, which answer in the same request.
export const postCommand = onRequest({ cors: false, timeoutSeconds: 300, secrets: LENS_SECRETS }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // x-rupert-run-mode is required on every command — this is the enforcement point
  // that ensures all commands in the system carry runMode from ingestion.
  const rawRunMode = (req.headers['x-rupert-run-mode'] as string | undefined)?.trim();
  if (!rawRunMode) {
    res.status(400).json({ error: 'Missing x-rupert-run-mode header' });
    return;
  }

  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) {
    res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' });
    return;
  }
  if (!agent.accessScopes.includes('commands:write')) {
    res.status(403).json({ error: 'Agent missing commands:write scope' });
    return;
  }

  const { runMode } = resolveRunMode(req.headers, agent.agentId);

  const { type, idempotencyKey, payload } = req.body as {
    type: CommandType;
    idempotencyKey: string;
    payload: CommandPayload;
  };

  if (!type || !idempotencyKey || !payload) {
    res.status(400).json({ error: 'Missing required fields: type, idempotencyKey, payload' });
    return;
  }

  // Every type must have a route (routes.ts). An unknown or consumer-less type is rejected loudly and
  // alerted instead of being stored as `done` and delivered to no one.
  const lookup = lookupRoute(type);
  if (!lookup.ok) {
    await raiseUnhandled({ kind: lookup.kind, type: String(type), agentId: agent.agentId, reason: lookup.reason, runMode });
    res.status(400).json({ error: lookup.reason, knownTypes: Object.keys(ROUTES).filter(t => ROUTES[t as CommandType]) });
    return;
  }
  // SEALED_READY comes only from the exchange, from a stored item's header (sealed/exchange.ts): an agent posting it
  // could point a recipient at anything.
  if ('exchangeOnly' in lookup.route) {
    await raiseUnhandled({ kind: 'exchange_only_type', type: String(type), agentId: agent.agentId, reason: `${type} is sent only by the exchange`, runMode });
    res.status(403).json({ error: `${type} is sent only by the exchange` });
    return;
  }

  // A type with one sender takes it from no one else (the devSwarm types, 2026-11-14): the receiver trusts `fromAgentId`,
  // which the exchange sets from the authenticated key, so the exchange is where a wrong sender is stopped.
  if (!senderAllowed(lookup.route, agent.agentId)) {
    await raiseUnhandled({ kind: 'wrong_sender', type: String(type), agentId: agent.agentId, reason: `${type} is sent only by ${'to' in lookup.route ? lookup.route.from : '?'}`, runMode });
    res.status(403).json({ error: `${type} is not ${agent.agentId}'s to send` });
    return;
  }

  // PM inquiries must never enter the durable command, retry or dead-letter paths.
  if (type === 'PYTHON_REQUEST') {
    res.set('Cache-Control','no-store');
    const parsed=pythonRequest.safeParse(payload);
    if (!parsed.success || idempotencyKey !== 'python-' + parsed.data.requestId ||
        req.body.correlationId !== parsed.data.requestId) {
      res.status(400).json({error:'Invalid compute request'});
      return;
    }
    res.status(200).json(await forwardPython(parsed.data,idempotencyKey,runMode));
    return;
  }
  if (type === 'BIGQUERY_QUERY') {
    res.set('Cache-Control', 'no-store');
    try {
      res.status(200).json(await forwardAnalytics(payload, idempotencyKey, runMode));
    } catch {
      res.status(502).json({ error: 'PM analytics unavailable' });
    }
    return;
  }

  if (type === 'STATE_OVERRIDE' && agent.trustLevel > 1) { // trustLevel 1 = Owner; higher number = less trusted
    res.status(403).json({ error: 'STATE_OVERRIDE requires trust level 1 (Owner)' });
    return;
  }

  if (type === 'BOOKING_CONFIRMED') {
    let claim;
    try { claim = await claimBookingDelivery(idempotencyKey, payload, runMode); }
    catch (error) { res.status(error instanceof BookingDeliveryInputError ? 400 : 500).json({ error: 'Booking result could not be accepted' }); return; }
    if (claim.status !== 'claimed') {
      res.status(claim.status === 'conflict' ? 409 : 200).json({ commandId: claim.commandId, status: claim.status }); return;
    }
    const outcome = await processCommand(claim.command, agent, undefined, claim.attemptId);
    res.status(200).json({ commandId: claim.command.commandId, ...('dead' in outcome ? { status: 'dead', error: outcome.dead } : { status: 'accepted' }) });
    return;
  }

  const db = getFirestore();

  // Idempotency check — same key + same agent = return existing commandId, no reprocessing
  const existing = await db
    .collection('commands')
    .where('idempotencyKey', '==', idempotencyKey)
    .where('agentId', '==', agent.agentId)
    .limit(1)
    .get();

  if (!existing.empty) {
    res.status(200).json({ commandId: existing.docs[0].id, status: 'duplicate' });
    return;
  }

  const commandId = uuidv4();
  const now = new Date().toISOString();
  const command: Command = {
    commandId,
    idempotencyKey,
    agentId: agent.agentId,
    type,
    payload,
    status:  'pending',
    runMode,
    createdAt: now,
  };

  await db.collection('commands').doc(commandId).set({ ...command, expireAt: commandExpireAt(command) });
  const outcome = await processCommand(command, agent);

  // A delivery that failed is said so (still 200, so senders that only check the status code are unchanged):
  // a request/response sender needs the reason, not "accepted" with no reply (2026-11-08).
  if ('dead' in outcome) {
    res.status(200).json({ commandId, status: 'dead', error: outcome.dead });
    return;
  }
  res.status(200).json({ commandId, status: 'accepted', ...(outcome.reply !== undefined ? { reply: outcome.reply } : {}) });
});

/** Process a command: the target's reply (for a request/response type), or why it died. */
async function processCommand(command: Command, agent: AgentRegistration | null, exchangeTarget?: AgentId, bookingAttemptId?: string): Promise<{ reply?: unknown } | { dead: string }> {
  const db = getFirestore();
  const ref = db.collection('commands').doc(command.commandId);

  const update = (patch: Record<string, unknown>) => bookingAttemptId
    ? updateBookingDelivery(command.commandId, bookingAttemptId, patch)
    : ref.update(patch);
  await update({ status: 'processing' });

  try {
    const lookup = lookupRoute(command.type);
    if (!lookup.ok) throw new Error(lookup.reason);   // postCommand rejects these first; belt and braces
    const route = 'exchangeOnly' in lookup.route ? (exchangeTarget ? { to: exchangeTarget } : null) : lookup.route;
    if (!route) throw new Error(`${command.type} is sent only by the exchange`);
    let reply: unknown;
    if ('to' in route) {
      // The hop is recorded here, the one place every message passes (seam.ts): `caller-out` alongside the
      // delivery, `receiver-in` once the target answered. A dead delivery leaves no `receiver-in`.
      const hop = { from: command.agentId, to: route.to, type: command.type, commandId: command.commandId, runMode: command.runMode };
      const out = stampHop({ ...hop, role: 'caller-out' });
      try {
        reply = await notifyTargetAgent(route.to, command.commandId, command.type, command.payload, command.runMode, command.agentId);
      } finally {
        await out;
      }
      await stampHop({ ...hop, role: 'receiver-in' });
    } else if (route.local === 'workWeek') {
      await handleWorkWeekUpdate(command);
    } else if (route.local === 'lead') {
      await handleLeadNotify(command, agent!);
    } else {
      await handleStateOverride(command);
    }
    const doneAt = new Date().toISOString();
    await update({ status: 'done', processedAt: doneAt, expireAt: commandExpireAt({ ...command, status: 'done', processedAt: doneAt }), ...(reply !== undefined ? { reply: capReply(reply) } : {}) });
    return { reply };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const deadAt = new Date().toISOString();
    await update({ status: 'dead', errorReason: reason, processedAt: deadAt, expireAt: commandExpireAt({ ...command, status: 'dead', processedAt: deadAt }) });
    await db.collection('deadLetters').add({
      commandId: command.commandId,
      agentId: command.agentId,
      type: command.type,
      reason,
      payload: command.payload,
      createdAt: deadAt,
      expireAt: expireAfter(Date.parse(deadAt), RETENTION.deadLetter),
    });
    await raiseUnhandled({ kind: 'dead_command', type: command.type, agentId: command.agentId, reason, runMode: command.runMode, commandId: command.commandId });
    return { dead: reason };
  }
}

/**
 * Tell a sealed item's recipient it's waiting (sealed/exchange.ts). An ordinary command, stored and delivered on the
 * ordinary path, so the hop is recorded on the lens and a dead delivery is dead-lettered and alerted like any other.
 * Built only from the stored header: no free-form field, and the target is the item's `to`.
 */
export async function deliverSealedReady(
  h: { sealedId: string; kind: string; from: string; to: string; version: number; expiresAt: string },
  runMode: Command['runMode'],
): Promise<{ dead?: string }> {
  const command: Command = {
    commandId: uuidv4(),
    idempotencyKey: `sealed-ready-${h.sealedId}-v${h.version}`,
    agentId: h.from,
    type: 'SEALED_READY',
    payload: { sealedId: h.sealedId, kind: h.kind, from: h.from, version: h.version, expiresAt: h.expiresAt },
    status: 'pending',
    runMode,
    createdAt: new Date().toISOString(),
  };
  await getFirestore().collection('commands').doc(command.commandId).set({ ...command, expireAt: commandExpireAt(command) });
  const outcome = await processCommand(command, null, h.to as AgentId);
  return 'dead' in outcome ? { dead: outcome.dead } : {};
}

async function handleWorkWeekUpdate(command: Command): Promise<void> {
  const db = getFirestore();
  const payload = command.payload as WorkWeekPayload;

  await db.runTransaction(async (tx) => {
    const stateRef = db.doc('state/current');
    const snap = await tx.get(stateRef);
    const current = snap.exists ? (snap.data() as SystemState) : { version: 0 };

    tx.set(
      stateRef,
      {
        workWeek: {
          ...payload,
          updatedAt: new Date().toISOString(),
          agentId: command.agentId,
        },
        version: (current.version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  });
}

async function handleLeadNotify(command: Command, _agent: AgentRegistration): Promise<void> {
  const db = getFirestore();
  const payload = command.payload as LeadPayload;
  const snrScore = payload.urgencyWeight * payload.relevanceScore;

  const configSnap = await db.doc('config/gatekeeper').get();
  const config: GatekeeperConfig = configSnap.exists
    ? (configSnap.data() as GatekeeperConfig)
    : { interruptThreshold: 0.35, enabled: true, updatedAt: new Date().toISOString() };

  const passed = config.enabled ? snrScore > config.interruptThreshold : true;
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

  const signalRef = db.collection('signals').doc();
  const signal: Signal = {
    signalId: signalRef.id,
    sourceCommandId: command.commandId,
    agentId: command.agentId,
    type: command.type,
    snrScore,
    thresholdAtTime: config.interruptThreshold,
    passed,
    payload,
    createdAt: new Date().toISOString(),
    expiresAt,
    notified: false,
  };

  await signalRef.set({ ...signal, expireAt: expireAfter(Date.parse(expiresAt), RETENTION.signalAfterExpiry) });

  if (passed) {
    await notifyOwnerAgents(signal, command.runMode ?? 'production');
  }
}

async function handleStateOverride(command: Command): Promise<void> {
  const db = getFirestore();

  await db.runTransaction(async (tx) => {
    const stateRef = db.doc('state/current');
    const snap = await tx.get(stateRef);
    const current = snap.exists ? (snap.data() as SystemState) : { version: 0 };

    tx.set(
      stateRef,
      {
        ...(command.payload as Record<string, unknown>),
        version: (current.version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  });
}

async function notifyTargetAgent(
  targetAgentId: string,
  commandId:     string,
  type:          CommandType,
  payload:       CommandPayload,
  runMode:       Command['runMode'],
  /** Who sent it: the receiver names the hop on the lens (`<from>→<to>.<type>`) and can check the sender. */
  fromAgentId?:  string,
): Promise<unknown> {
  const db = getFirestore();
  const agentSnap = await db.collection('agents').doc(targetAgentId).get();
  // A missing agent or webhook used to log and return, so the command was marked `done` though
  // nothing received it. Throwing makes it dead → deadLetters + an unhandled-event alert.
  if (!agentSnap.exists) throw new Error(`target agent ${targetAgentId} not registered`);
  const agent = agentSnap.data() as { webhookUrl?: string; webhookSecret?: string };
  if (!agent.webhookUrl) throw new Error(`target agent ${targetAgentId} has no webhookUrl`);
  console.log(`notifyTargetAgent: calling ${targetAgentId} at ${agent.webhookUrl}`);
  const res = await fetch(agent.webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type':        'application/json',
      'x-rupert-run-mode':   runMode,
      ...(agent.webhookSecret && { 'x-webhook-secret': agent.webhookSecret }),
    },
    body: JSON.stringify({ commandId, type, payload, ...(fromAgentId ? { fromAgentId } : {}) }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${body}`);
  }
  console.log(`notifyTargetAgent: ${targetAgentId} responded ${res.status}`);
  return replyOf(await res.text().catch(() => ''));
}

async function notifyOwnerAgents(signal: Signal, runMode: Command['runMode'] = 'production'): Promise<void> {
  const db = getFirestore();
  const ownerSnap = await db.collection('agents').where('trustLevel', '==', 1).get();

  const owners = ownerSnap.docs
    .map((d) => d.data() as { agentId: string; webhookUrl?: string; webhookSecret?: string })
    .filter((a) => a.webhookUrl);
  const results = await Promise.allSettled(
    owners.map(async (agent) => {
        // Each owner delivery is a hop, recorded like a routed command's (seam.ts).
        const hop = { from: signal.agentId, to: agent.agentId, type: signal.type, commandId: signal.sourceCommandId, runMode };
        const out = stampHop({ ...hop, role: 'caller-out' });
        const res = await fetch(agent.webhookUrl as string, {
          method: 'POST',
          headers: {
            'Content-Type':      'application/json',
            'x-rupert-run-mode': runMode,
            ...(agent.webhookSecret && { 'x-webhook-secret': agent.webhookSecret }),
          },
          body: JSON.stringify({
            signalId: signal.signalId,
            type: signal.type,
            snrScore: signal.snrScore,
            payload: signal.payload,
          }),
        });
        await out;
        if (!res.ok) throw new Error(`Webhook ${agent.webhookUrl} returned ${res.status}`);
        await stampHop({ ...hop, role: 'receiver-in' });
      })
  );

  const allNotified = owners.length > 0 && results.every((r) => r.status === 'fulfilled');
  if (allNotified) {
    await db.collection('signals').doc(signal.signalId).update({ notified: true });
  }

  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.error(`notifyOwnerAgents[${i}] failed:`, r.reason);
    }
  });

  // A lead that passed the gatekeeper but reached no owner agent is exactly the push operator never got.
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length || owners.length === 0) {
    const reason = owners.length === 0 ? 'no owner agent with a webhook' : String(failed[0].reason?.message ?? failed[0].reason).slice(0, 200);
    await raiseUnhandled({ kind: 'lead_undelivered', type: signal.type, agentId: signal.agentId, reason, runMode, commandId: signal.sourceCommandId });
  }
}

export const getState = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) {
    res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' });
    return;
  }
  if (!agent.accessScopes.includes('state:read')) {
    res.status(403).json({ error: 'Agent missing state:read scope' });
    return;
  }

  const db = getFirestore();
  const snap = await db.doc('state/current').get();
  const state: SystemState = snap.exists
    ? (snap.data() as SystemState)
    : { version: 0, updatedAt: new Date().toISOString() };

  // Annotate work week freshness so consumers can detect stale data
  if (state.workWeek?.updatedAt) {
    const ageMs = Date.now() - new Date(state.workWeek.updatedAt).getTime();
    (state.workWeek as SystemState['workWeek'] & { dataFreshMinutes: number }).dataFreshMinutes =
      Math.round(ageMs / 60_000);
  }

  res.status(200).json({ state });
});

/**
 * A request/response target answers `200 { ok: true, reply }`.
 * The reply goes back to the sender in the postCommand response. Anything else (an empty body, plain text, a
 * body without `reply`) is no reply: the one-way types keep working unchanged. Pure.
 */
export function replyOf(body: string): unknown {
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body) as { ok?: unknown; reply?: unknown };
    return parsed && typeof parsed === 'object' && 'reply' in parsed ? parsed.reply : undefined;
  } catch {
    return undefined;
  }
}

/** What's stored on the command doc: the reply, or a note when it's over MAX_REPLY_BYTES. Pure. */
export function capReply(reply: unknown): unknown {
  const size = Buffer.byteLength(JSON.stringify(reply ?? null), 'utf8');
  return size <= MAX_REPLY_BYTES ? reply : { truncated: true, bytes: size };
}
