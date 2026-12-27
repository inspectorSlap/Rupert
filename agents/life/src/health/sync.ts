import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { db, admin } from '../firestore/admin';
import { sendDataMessageToDevice } from '../comms/push';
import { pollAllAdapters } from '../ingest/environment-poll';
import { syncCalendarCache } from '../ingest/calendar';
import { runSignalProcessor } from '../signals/processor';

import { COL } from '../firestore/collections';
import { replacing } from '../firestore/replace';

const FRESHNESS_THRESHOLD_MS = 90_000;
const POLL_INTERVAL_MS       = 1_500;
const DEFAULT_BRIDGE_TIMEOUT = 50_000;

export type SyncResult = 'fresh' | 'synced' | 'timeout' | 'no_device';

export interface BridgeSyncSummary {
  status:  SyncResult;
  sources?: Record<string, { status: 'ok' | 'skipped' | 'error'; detail?: string; reason?: string; error?: string }>;
}

const syncReport = z.object({
  sources: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), z.object({
    status: z.enum(['ok', 'skipped', 'error']),
    detail: z.string().nullish(), reason: z.string().nullish(), error: z.string().nullish(),
  })),
  hadError: z.boolean(),
});

/** The phone's report that a sync finished, which requestAndWaitForBridgeSync waits for. Returns false for a malformed one. */
export async function recordSyncCompletion(body: unknown): Promise<boolean> {
  const report = syncReport.safeParse(body);
  if (!report.success) return false;
  // Replaced whole, so a source that recovered or was retired leaves nothing behind.
  const finished = {
    lastFullSyncAt:   admin.firestore.FieldValue.serverTimestamp(),
    lastSyncSources:  report.data.sources,
    lastSyncHadError: report.data.hadError,
  };
  await db.collection(COL.devices).doc('primary').set(finished, replacing(finished));
  return true;
}

export async function requestAndWaitForBridgeSync(
  timeoutMs = DEFAULT_BRIDGE_TIMEOUT
): Promise<BridgeSyncSummary> {
  const deviceRef = db.collection(COL.devices).doc('primary');
  const deviceDoc = await deviceRef.get();

  const fcmToken = deviceDoc.data()?.fcmToken as string | undefined;
  if (!fcmToken) {
    logger.warn('bridgeSync: no FCM token registered, skipping');
    return { status: 'no_device' };
  }

  const lastTs = deviceDoc.data()?.lastFullSyncAt;
  const lastAt: Date | undefined = lastTs?.toDate?.();

  if (lastAt && (Date.now() - lastAt.getTime()) < FRESHNESS_THRESHOLD_MS) {
    logger.info('bridgeSync: data is fresh, skipping wake-up', {
      ageMs: Date.now() - lastAt.getTime(),
    });
    return {
      status:  'fresh',
      sources: deviceDoc.data()?.lastSyncSources,
    };
  }

  logger.info('bridgeSync: requesting device sync via FCM');
  await sendDataMessageToDevice(fcmToken, { type: 'sync' });

  const baseline = lastAt?.getTime() ?? 0;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const snap     = await deviceRef.get();
    const newTs    = snap.data()?.lastFullSyncAt;
    const newAt: Date | undefined = newTs?.toDate?.();
    if (newAt && newAt.getTime() > baseline) {
      const sources = snap.data()?.lastSyncSources;
      logger.info('bridgeSync: device synced', {
        waitMs:  Date.now() - (deadline - timeoutMs),
        sources,
      });
      return { status: 'synced', sources };
    }
  }

  logger.warn('bridgeSync: timed out waiting for device sync', { timeoutMs });
  return { status: 'timeout' };
}

export interface DataRefreshResult {
  bridge: BridgeSyncSummary;
  server: { ok: number; skipped: number; errors: number };
  completedAt: string;
}

export async function requestFullDataRefresh(opts: {
  timeoutMs?: number;
} = {}): Promise<DataRefreshResult> {
  const t0 = Date.now();
  syncCalendarCache();
  const [bridgeSettled, serverSettled] = await Promise.allSettled([
    requestAndWaitForBridgeSync(opts.timeoutMs),
    pollAllAdapters({ force: true }),
  ]);

  const bridge: BridgeSyncSummary =
    bridgeSettled.status === 'fulfilled'
      ? bridgeSettled.value
      : { status: 'timeout' };

  const serverResults = serverSettled.status === 'fulfilled' ? serverSettled.value : [];
  const server = {
    ok:      serverResults.filter(r => r.status === 'ok').length,
    skipped: serverResults.filter(r => r.status === 'skipped').length,
    errors:  serverResults.filter(r => r.status === 'error').length,
  };

  const result: DataRefreshResult = {
    bridge,
    server,
    completedAt: new Date().toISOString(),
  };

  const refreshed = {
    lastDataRefreshAt:     admin.firestore.FieldValue.serverTimestamp(),
    lastDataRefreshResult: result,
  };
  await db.collection(COL.devices).doc('primary').set(refreshed, replacing(refreshed));

  if (bridge.status === 'synced' || bridge.status === 'fresh') {
    try {
      await runSignalProcessor({ scriptOnly: true });
    } catch (err: any) {
      logger.warn('requestFullDataRefresh: post-sync signal run failed', { err: err?.message });
    }
  }

  logger.info('requestFullDataRefresh complete', {
    durationMs: Date.now() - t0,
    bridge:     bridge.status,
    server,
  });

  return result;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
