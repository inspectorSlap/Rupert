import * as logger from 'firebase-functions/logger';
import { post, sleepPost } from '../comms/life-posts';
import { claimOperation } from '../firestore/db';
import { writeQueueItem } from '../brain/queue';
import { wakeItemId } from '../brain/lanes';
import { refreshDay } from '../ingest/refresh';
import { publishSignalOutput } from './outputs';
import { db } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { chosenWake, type WakeLook } from './wake-sources';

export { PHONE_STEP_ORIGINS, isPhoneOrigin, phoneStepsSince, wakeFires, type StepRecord } from './wake-sources/steps';

export interface WakeCheck {
  detected: boolean;
  sessionDate: string;

  endTime: string | null;
  reason: string;
}

/** Asks the chosen source whether the person is up on this day. The first yes of a day starts the morning card. */
export async function checkWakeSettled(sessionDate: string, nowIso = new Date().toISOString()): Promise<WakeCheck> {
  const { source, settings } = await chosenWake();
  const look = await source.look(sessionDate, new Date(nowIso), settings);
  if (!look.up) return { detected: false, sessionDate, endTime: look.endedAt, reason: look.reason };
  const detected = await confirmWake(sessionDate, look, nowIso);
  return { detected, sessionDate, endTime: look.endedAt, reason: detected ? `wake confirmed — ${look.reason}` : 'already confirmed for this night' };
}

async function confirmWake(sessionDate: string, look: Extract<WakeLook, { up: true }>, nowIso: string): Promise<boolean> {
  if (!(await claimOperation('wakeup', sessionDate))) return false;
  // The night is stamped only when there is one: a clock or a first step never makes a sleep record up.
  const ref = db.collection(RAW.sleepSessions).doc(sessionDate);
  const night = await ref.get();
  const data = night.exists ? (night.data() as any) : null;
  if (data?.endTime) {
    await ref.set({ wakeConfirmedAt: nowIso, wakeConfirmedEnd: String(data.endTime) }, { merge: true });
    await refreshDay(sessionDate, ['sleep']);
  }
  await publishSignalOutput('wake', sessionDate, { sessionDate, wakeConfirmedEnd: look.endedAt, wakeConfirmedAt: nowIso }, { from: look.from, sources: look.sources })
    .catch((err: any) => logger.error('wake signal publish failed', { sessionDate, err: err?.message }));
  if (data) await post(sleepPost(sessionDate, data));
  await writeQueueItem({
    source:   { type: 'signal_insight', id: 'wake-settle', runId: sessionDate },
    category: 'health',
    severity: 'info',
    summary:  `Wake detected for ${sessionDate}`,
    batchKey: `wake:${sessionDate}`,
    payload:  { sessionDate, event: 'wake_detected', sessionEnd: look.endedAt, source: look.via, ...(look.steps != null ? { steps: look.steps } : {}) },
  }, { docId: wakeItemId(sessionDate) });
  return true;
}

export async function sweepWakeSettle(nowIso = new Date().toISOString()): Promise<WakeCheck[]> {
  const { source } = await chosenWake();
  const out: WakeCheck[] = [];
  for (const day of await source.days(new Date(nowIso))) out.push(await checkWakeSettled(day, nowIso));
  return out;
}
