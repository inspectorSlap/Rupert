import { onRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { SWARM_ADMIN_KEY } from './auth';

// Admin-only: register or update the RupertPM webhook so SCHEDULING_* commands can be delivered.
// Requires x-admin-key header matching SWARM_ADMIN_KEY secret.
export const registerPmWebhook = onRequest(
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

    const { webhookUrl, webhookSecret } = req.body as {
      webhookUrl: string;
      webhookSecret: string;
    };

    if (!webhookUrl || !webhookSecret) {
      res.status(400).json({ error: 'webhookUrl and webhookSecret required' });
      return;
    }

    await getFirestore().collection('agents').doc('rupert-pm').update({ webhookUrl, webhookSecret });
    res.json({ ok: true });
  }
);
