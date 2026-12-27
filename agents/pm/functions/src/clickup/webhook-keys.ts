import { verifyClickUpSignature } from './webhook';

interface SigningKey {
  workspaceId?: string;
  webhookId?: string;
  secret: string;
}

type Verification =
  | { state: 'unconfigured' | 'mismatch' }
  | { state: 'matched'; workspaceId?: string; webhookId?: string };

function readSigningKeys(value: string | undefined): SigningKey[] {
  const trimmed = value?.trim();
  if (!value || !trimmed) return [];
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return [{ secret: value }];

  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return []; }
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > 32) return [];

  const keys: SigningKey[] = [];
  const usedSecrets = new Set<string>();
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || !entry || Array.isArray(entry)) return [];
    const { workspaceId, webhookId, secret } = entry as Record<string, unknown>;
    if (typeof workspaceId !== 'string' || !/^\d{1,32}$/.test(workspaceId) ||
        typeof webhookId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(webhookId) ||
        typeof secret !== 'string' || !secret.trim() || usedSecrets.has(secret)) return [];
    usedSecrets.add(secret);
    keys.push({ workspaceId, webhookId, secret });
  }
  return keys;
}

export function verifyClickUpWebhookKeyRing(rawBody: Buffer, signature: unknown, binding: string | undefined): Verification {
  const keys = readSigningKeys(binding);
  if (!keys.length) return { state: 'unconfigured' };
  const matches = keys.filter(key => verifyClickUpSignature(rawBody, signature, key.secret));
  const match = matches[0];
  if (!match) return { state: 'mismatch' };
  return { state: 'matched', workspaceId: match.workspaceId, webhookId: match.webhookId };
}
