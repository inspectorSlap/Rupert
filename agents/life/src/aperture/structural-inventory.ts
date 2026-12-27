import * as logger from 'firebase-functions/logger';
import { createHash } from 'node:crypto';
import { db } from '../firestore/admin';
import { INTENT_SURFACE_MAP } from './intent-map';

import { COL } from '../firestore/collections';
const STATE_DOC        = 'structuralInventory';
const AGENT_ID         = 'rupert-swarm';
const CONSUMER_ID      = 'rupert-life-dispatch-map';

export interface InventoryResult {
  changed:     boolean;
  contentHash: string;
  capturedAt:  string;
  entryCount:  number;
  remote: { attempted: boolean; ok?: boolean; statusCode?: number; created?: boolean; error?: string };
}

/** Sorted so the hash is stable against object key ordering. */
function buildDispatchMap(): Array<{ intent: string; surfaceId: string }> {
  return Object.keys(INTENT_SURFACE_MAP).sort()
    .map(intent => ({ intent, surfaceId: INTENT_SURFACE_MAP[intent]! }));
}

export async function publishStructuralInventory(triggerLabel: string): Promise<InventoryResult> {
  const dispatchMap  = buildDispatchMap();
  const contentHash  = createHash('sha256')
    .update(dispatchMap.map(e => `${e.intent}=>${e.surfaceId}`).join('\n'), 'utf8')
    .digest('hex');

  const docRef = db.collection(COL.apertureState).doc(STATE_DOC);
  const snap   = await docRef.get();
  const prior  = snap.exists ? snap.data() : null;

  const unchanged  = prior?.['contentHash'] === contentHash && typeof prior?.['capturedAt'] === 'string';
  const capturedAt = unchanged ? String(prior!['capturedAt']) : new Date().toISOString();

  if (!unchanged) {
    await docRef.set({
      contentHash,
      capturedAt,
      entryCount:    dispatchMap.length,
      lastChangedBy: triggerLabel,
    }, { merge: true });
    logger.info('structural-inventory: dispatch map changed — capturedAt advanced', {
      triggerLabel, entryCount: dispatchMap.length,
      contentHash: contentHash.slice(0, 12), capturedAt,
      priorHash:   String(prior?.['contentHash'] ?? 'none').slice(0, 12),
    });
  }

  const remote = await _postInventory(dispatchMap, capturedAt);
  return { changed: !unchanged, contentHash, capturedAt, entryCount: dispatchMap.length, remote };
}

async function _postInventory(
  dispatchMap: Array<{ intent: string; surfaceId: string }>,
  capturedAt:  string,
): Promise<InventoryResult['remote']> {
  const endpoint = process.env['APERTURE_ENDPOINT']?.trim();
  if (!endpoint) throw Error('APERTURE_ENDPOINT is required for publishing');
  const token    = process.env['APERTURE_TOKEN']?.trim();
  const runMode  = process.env['APERTURE_RUN_MODE']?.trim() || 'production';

  if (!token) {
    logger.warn('structural-inventory: APERTURE_TOKEN unset — skipping remote POST');
    return { attempted: false };
  }

  const url = `${endpoint.replace(/\/$/, '')}/lens/topology/structural-inventory`;
  try {
    const res = await fetch(url, {
      method:  'POST',
      headers: {
        'Content-Type':        'application/json',
        'Authorization':       `Bearer ${token}`,
        'x-aperture-run-mode': runMode,
      },
      body: JSON.stringify({
        agentId:       AGENT_ID,
        consumerId:    CONSUMER_ID,
        capturedAt,
        inventoryKind: 'dispatch-map',
        dispatchMap,

        artifactKind:  'live-intent-surface-map',
      }),
    });

    const bodyText = await res.text().catch(() => '<no body>');
    if (!res.ok) {
      logger.error('structural-inventory: remote POST failed', {
        statusCode: res.status, body: bodyText.slice(0, 600), url,
      });
      return { attempted: true, ok: false, statusCode: res.status, error: bodyText.slice(0, 200) };
    }

    let created: boolean | undefined;
    try { created = JSON.parse(bodyText)?.created; } catch { /* non-JSON body is fine */ }
    logger.info('structural-inventory: remote POST ok', {
      statusCode: res.status, created, entryCount: dispatchMap.length, capturedAt,
    });
    return { attempted: true, ok: true, statusCode: res.status, created };
  } catch (err: any) {
    logger.error('structural-inventory: remote POST threw', { err: err?.message ?? String(err), url });
    return { attempted: true, ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}
