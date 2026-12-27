import { confirmedWake } from '../signals/confirmed-wake';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { runBriefPipeline } from '../miner/pipeline';
import { advanceSummaries, summariesSettled } from './summaries';
import { writeQueueItem } from './queue';
import { wakeItemId, lensQualityItemId } from './lanes';
type QualityRefresh = () => Promise<Record<string, unknown>>;
let refreshLensQuality: QualityRefresh | undefined;
export function bindQualityRefresh(refresh: QualityRefresh): void { refreshLensQuality = refresh; }

export async function runLongItem(data: { payload?: Record<string, any> }, opts: { deadlineMs: number }): Promise<Record<string, any>> {
  const event = data.payload?.event;
  if (event === 'lens_quality' && !refreshLensQuality) throw new Error('No quality refresh binding');
  if (event === 'lens_quality' && refreshLensQuality) return { ...(await refreshLensQuality()), date: data.payload?.sessionDate ?? null };
  if (event !== 'wake_detected') throw new Error(`long lane has no handler for event '${event ?? '(none)'}'`);
  const date = String(data.payload?.sessionDate ?? '');
  if (!date) throw new Error('wake_detected item has no sessionDate');

  let brief = await db.collection(COL.morningBrief).doc(date).get();
  if (!brief.get('meta.done')) {
    await runBriefPipeline(date, { deadlineMs: opts.deadlineMs, runMode: 'production' });
    brief = await db.collection(COL.morningBrief).doc(date).get();
  }
  if (!brief.get('meta.done')) throw new Error(`brief for ${date} did not compose (see brief v3 logs)`);

  for (let i = 0; i < 2; i++) await advanceSummaries();
  const s = await summariesSettled(date);
  if (!s.settled) throw new Error(`summaries still owed for ${date}: ${s.pending.join(', ')}`);

  if (refreshLensQuality) try {
    await writeQueueItem({
      source:   { type: 'signal_insight', id: 'lens-quality', runId: date },
      category: 'general',
      severity: 'info',
      summary:  `Lens quality refresh for ${date}`,
      batchKey: `lens-quality:${date}`,
      payload:  { sessionDate: date, event: 'lens_quality' },
    }, { docId: lensQualityItemId(date) });
  } catch (e: any) { logger.error('long lane: lens quality item not written', { date, err: e?.message }); }

  logger.info('long lane: wake handled', { date });
  return { date, brief: 'composed', summaries: 'settled' };
}

export async function ensureWakeItem(): Promise<string | null> {
  const wake = await confirmedWake();
  if (!wake) return null;
  const { date } = wake;
  if ((await db.collection(COL.morningBrief).doc(date).get()).get('meta.done')) return null;
  if ((await db.collection(COL.tick_queue).doc(wakeItemId(date)).get()).exists) return null;
  logger.warn('long lane: wake confirmed but no wake item — writing it now', { date });
  return writeQueueItem({
    source:   { type: 'signal_insight', id: 'wake-settle', runId: date },
    category: 'health',
    severity: 'info',
    summary:  `Wake detected for ${date}`,
    batchKey: `wake:${date}`,
    payload:  { sessionDate: date, event: 'wake_detected', sessionEnd: wake.end, source: 'lane-safety-net' },
  }, { docId: wakeItemId(date) });
}
