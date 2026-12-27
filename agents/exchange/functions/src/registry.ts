import { onRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { authenticateRequest, hashApiKey, SWARM_ADMIN_KEY } from './auth';
import type { AgentRegistration, RegisterAgentRequest } from './types';

export const heartbeat = onRequest({ cors: false }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const agent = await authenticateRequest(req.headers['x-swarm-api-key'] as string);
  if (!agent) {
    res.status(401).json({ error: 'Invalid or missing x-swarm-api-key' });
    return;
  }

  await getFirestore()
    .collection('agents')
    .doc(agent.agentId)
    .update({ lastHeartbeat: new Date().toISOString() });

  res.status(200).json({ ok: true, agentId: agent.agentId });
});

// Admin-only: register a new agent or update an existing one.
// Requires x-admin-key header matching SWARM_ADMIN_KEY secret.
export const registerAgent = onRequest(
  { cors: false, secrets: [SWARM_ADMIN_KEY] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const adminKey = req.headers['x-admin-key'] as string;
    if (!adminKey || adminKey.trim() !== SWARM_ADMIN_KEY.value().trim()) {
      res.status(401).json({ error: 'Invalid or missing x-admin-key' });
      return;
    }

    const body = req.body as RegisterAgentRequest & { apiKey: string };
    const { agentId, name, trustLevel, accessScopes, apiKey, webhookUrl, webhookSecret } = body as typeof body & { webhookSecret?: string };

    if (!agentId || !name || !trustLevel || !accessScopes || !apiKey) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    const registration: AgentRegistration = {
      agentId,
      name,
      trustLevel,
      accessScopes,
      apiKeyHash: hashApiKey(apiKey),
      lastHeartbeat: new Date().toISOString(),
      ...(webhookUrl && { webhookUrl }),
      // Sent to the agent's webhook as x-webhook-secret (2026-11-08: new agents register with it here).
      ...(webhookSecret && { webhookSecret }),
    };

    await getFirestore().collection('agents').doc(agentId).set(registration, { merge: true });

    res.status(200).json({ ok: true, agentId });
  }
);

// Admin-only: update the gatekeeper SNR threshold without a deploy.
export const setGatekeeperConfig = onRequest(
  { cors: false, secrets: [SWARM_ADMIN_KEY] },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const adminKey = req.headers['x-admin-key'] as string;
    if (!adminKey || adminKey.trim() !== SWARM_ADMIN_KEY.value().trim()) {
      res.status(401).json({ error: 'Invalid or missing x-admin-key' });
      return;
    }

    const { interruptThreshold, enabled } = req.body as {
      interruptThreshold?: number;
      enabled?: boolean;
    };

    if (interruptThreshold !== undefined && (interruptThreshold < 0 || interruptThreshold > 1)) {
      res.status(400).json({ error: 'interruptThreshold must be between 0 and 1' });
      return;
    }

    const update: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (interruptThreshold !== undefined) update['interruptThreshold'] = interruptThreshold;
    if (enabled !== undefined) update['enabled'] = enabled;

    await getFirestore().doc('config/gatekeeper').set(update, { merge: true });

    res.status(200).json({ ok: true, ...update });
  }
);
