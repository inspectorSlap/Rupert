import * as logger from 'firebase-functions/logger';
import { getPendingBriefingItems, clearPendingBriefing, logNotification } from '../firestore/db';
import { SignalReader } from '../signals/reader';

import { sendOperatorPush } from '../comms/push';
import { db } from '../firestore/admin';
import { evaluateBriefFreshness, etDate, type BriefItemLike, type WorldState } from './freshness';

import { COL } from '../firestore/collections';
export async function deliverPendingBrief(): Promise<{
  delivered: boolean;
  itemCount: number;
  droppedCount: number;
}> {
  const now    = new Date();
  const nowIso = now.toISOString();
  const todayEt = etDate(nowIso);
  const markerRef = db.collection(COL.briefDelivery).doc(todayEt);

  if ((await markerRef.get()).exists) {
    logger.info('brief-delivery: already delivered today — skipping', { todayEt });
    return { delivered: false, itemCount: 0, droppedCount: 0 };
  }

  const pending = await getPendingBriefingItems();
  if (pending.length === 0) {
    logger.info('brief-delivery: no pending items, skipping');
    return { delivered: false, itemCount: 0, droppedCount: 0 };
  }

  const world: WorldState = {
    nowIso,
    todayEt,
    latestSleepSessionDate: await SignalReader.latestEndedSleepDate(now),
  };

  const items: BriefItemLike[] = pending.map(i => ({
    id:         i.id,
    category:   i.category,
    message:    i.message,
    createdAt:  i.createdAt?.toDate?.().toISOString() ?? new Date(i.createdAt as any).toISOString(),
    provenance: i.provenance,
  }));

  const report = evaluateBriefFreshness(items, world);

  if (report.dropped.length) {
    logger.warn('brief-delivery: dropped stale/superseded items', {
      droppedCount: report.dropped.length,
      latestSleepSessionDate: world.latestSleepSessionDate,
      dropped: report.dropped.map(d => ({
        id: d.id, kind: d.subjectKind, verdict: d.verdict, ageMin: d.ageMin, reason: d.reason,
      })),
    });
  }

  if (report.delivered.length === 0) {
    await clearPendingBriefing(report.dropped.map(d => d.id));
    logger.warn('brief-delivery: nothing fresh to deliver — queue cleared without a push', {
      droppedCount: report.dropped.length,
    });
    return { delivered: false, itemCount: 0, droppedCount: report.dropped.length };
  }

  const body  = report.delivered.map(i => `• [${i.category ?? 'note'}] ${i.message}`).join('\n');
  const count = report.delivered.length;
  const title = `Rupert — Brief (${count} item${count === 1 ? '' : 's'})`;

  const ok = await sendOperatorPush(title, body, 'home');
  if (ok) {
    await markerRef.set({ deliveredAt: nowIso, source: 'compose', itemCount: count });
    await clearPendingBriefing([...report.delivered.map(i => i.id), ...report.dropped.map(d => d.id)]);
    await logNotification({ channel: 'push', content: body, trigger: 'morning_brief' }).catch(() => {});
    logger.info('brief-delivery: delivered', { itemCount: count, droppedCount: report.dropped.length, source: 'compose' });
  } else {
    logger.warn('brief-delivery: sendOperatorPush not accepted — leaving items pending for the next run', {
      itemCount: count,
    });
  }
  return { delivered: ok, itemCount: count, droppedCount: report.dropped.length };
}

export async function deliverBriefCard(date: string, openingLine: string): Promise<{ delivered: boolean; reason: string }> {
  const nowIso = new Date().toISOString();
  const todayEt = etDate(nowIso);
  const markerRef = db.collection(COL.briefDelivery).doc(todayEt);
  if ((await markerRef.get()).exists) {
    logger.info('brief-delivery: already delivered today — skipping', { todayEt, date });
    return { delivered: false, reason: 'already delivered today' };
  }
  const ok = await sendOperatorPush('Rupert — Morning brief', openingLine, 'home');
  if (!ok) {
    logger.error('brief-delivery: v3 card push not accepted — surface + fix (no backstop by design)', { date });
    return { delivered: false, reason: 'push not accepted' };
  }
  await markerRef.set({ deliveredAt: nowIso, source: 'compose-v3', briefDate: date, itemCount: 1 });
  await logNotification({ channel: 'push', content: openingLine, trigger: 'morning_brief' }).catch(() => {});
  logger.info('brief-delivery: v3 card delivered', { date });
  return { delivered: true, reason: 'pushed' };
}
