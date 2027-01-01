import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { ADAPTERS } from '../environment/adapters/registry';
import { NormalizedReading } from '../environment/adapters/base';
import { storeEnvironmentReadings } from './environment-store';

import { RAW } from '../signals/raw-collections';
import { archiveGithubCommits, readGithubCommitArchive } from './github-commits';
import { HISTORY_DAYS } from '../environment/adapters/github';
type PollResult = {
  adapterId: string;
  status: 'ok' | 'error' | 'skipped';
  count?: number;
  error?: string;
};

function meetsThreshold(
  value: number,
  operator: '>' | '>=' | '<' | '<=',
  threshold: number
): boolean {
  switch (operator) {
    case '>':  return value > threshold;
    case '>=': return value >= threshold;
    case '<':  return value < threshold;
    case '<=': return value <= threshold;
  }
}

export async function recordPoll(adapterId: string, status: 'ok' | 'empty' | 'error', count: number, error?: string, everyMin?: number, refused?: string[]): Promise<void> {
  await db.collection(RAW.adapterState).doc(adapterId)
    .set({ lastPoll: { status, count, error: error ? error.slice(0, 300) : null, refused: refused?.length ? refused : null, at: Timestamp.now(), ...(everyMin ? { everyMin } : {}) } }, { merge: true })
    .catch((e: any) => logger.warn('recordPoll failed', { adapterId, err: e?.message }));
}

/** A feed this installation doesn't use leaves nothing behind for the health page to call late. */
export async function forgetPoll(adapterId: string): Promise<void> {
  const ref = db.collection(RAW.adapterState).doc(adapterId);
  if ((await ref.get()).get('lastPoll')) await ref.update({ lastPoll: FieldValue.delete() });
}

async function pollAdapter(adapter: (typeof ADAPTERS)[number], opts: { force?: boolean } = {}): Promise<PollResult> {
  if (adapter.inUse && !adapter.inUse()) {
    await forgetPoll(adapter.id);
    return { adapterId: adapter.id, status: 'skipped' };
  }
  const stateDoc = await db.collection(RAW.adapterState).doc(adapter.id).get();
  const stateData = stateDoc.data();
  const pollIntervalMinutes: number = stateData?.pollIntervalMinutes ?? adapter.pollIntervalMinutes;
  const lastRunMs: number = stateData?.lastRun?.toMillis?.() ?? 0;

  if (!opts.force && Date.now() - lastRunMs < pollIntervalMinutes * 60 * 1000) {
    return { adapterId: adapter.id, status: 'skipped' };
  }

  try {
    logger.info(`Polling adapter: ${adapter.name}`, { adapterId: adapter.id });

    let raw = await adapter.fetch();
    if (adapter.id === 'github') {
      await archiveGithubCommits(raw);
      raw = await readGithubCommitArchive(new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString());
    }
    const readings: NormalizedReading[] = await adapter.normalize(raw);

    await storeEnvironmentReadings(readings);

    if (adapter.priorityThreshold) {
      const { operator, value: thresholdValue } = adapter.priorityThreshold;
      const triggered = readings.some((r) => meetsThreshold(r.value, operator, thresholdValue));

      if (triggered) {
        const triggeringReadings = readings.filter((r) =>
          meetsThreshold(r.value, operator, thresholdValue)
        );
        logger.warn(`Priority threshold triggered for adapter: ${adapter.name}`, {
          adapterId: adapter.id,
          threshold: adapter.priorityThreshold,
          triggeringValues: triggeringReadings.map((r) => ({ value: r.value, label: r.label })),
        });
        await db.collection(RAW.adapterState).doc(adapter.id)
          .set({ priorityTriggeredAt: Timestamp.now() }, { merge: true });
      }
    }

    logger.info(`Adapter ${adapter.name} completed`, { adapterId: adapter.id, count: readings.length });
    await recordPoll(adapter.id, readings.length ? 'ok' : 'empty', readings.length, undefined, pollIntervalMinutes, adapter.refused);
    return { adapterId: adapter.id, status: 'ok', count: readings.length };

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`Adapter ${adapter.name} failed`, { adapterId: adapter.id, error: message });
    await recordPoll(adapter.id, 'error', 0, message, pollIntervalMinutes);
    return { adapterId: adapter.id, status: 'error', error: message };
  }
}

export async function pollAllAdapters(opts: { force?: boolean } = {}): Promise<PollResult[]> {
  logger.info('Starting environment adapter poll cycle', { adapterCount: ADAPTERS.length, force: !!opts.force });

  const settled = await Promise.allSettled(ADAPTERS.map((adapter) => pollAdapter(adapter, opts)));

  const results: PollResult[] = settled.map((result, i) => {
    if (result.status === 'fulfilled') return result.value;
    const adapterId = ADAPTERS[i].id;
    const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
    logger.error(`Unexpected rejection for adapter ${adapterId}`, { error: message });
    return { adapterId, status: 'error' as const, error: message };
  });

  const okCount      = results.filter((r) => r.status === 'ok').length;
  const skippedCount = results.filter((r) => r.status === 'skipped').length;
  const errCount     = results.filter((r) => r.status === 'error').length;
  logger.info('Environment poll cycle complete', { ok: okCount, skipped: skippedCount, errors: errCount });

  return results;
}
