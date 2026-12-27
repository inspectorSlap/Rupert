import { db, admin } from './admin';
import { flush } from '../platform/flush-context';
import { makeCache } from '../utils/cache';
import { CACHE_TTL_MS, CLAIM_TTL_MS, CHAT_HISTORY_MAX_MESSAGES, CHAT_MSG_MAX_CHARS } from '../utils/constants';
import type { BriefProvenance } from '../brain/freshness';

import { COL } from '../firestore/collections';

export function mapDocs<T = Record<string, unknown>>(snap: admin.firestore.QuerySnapshot): (T & { id: string })[] {
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as T & { id: string }));
}

export const CLAIM_TTL = CLAIM_TTL_MS;

export async function claimOperation(namespace: string, key: string): Promise<boolean> {
  const docId = `${namespace}__${key.replace(/[/\\]/g, '_')}`;
  try {
    await db.collection(COL.operationClaims).doc(docId).create({
      namespace,
      key,
      claimedAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: new Date(Date.now() + CLAIM_TTL_MS),
    });
    return true;
  } catch (err: any) {
    if (err.code === 6) return false;
    throw err;
  }
}

export interface ReminderDoc {
  id?:       string;
  message:   string;
  dueAt:     admin.firestore.Timestamp;
  source:    'chat' | 'dashboard' | 'brain';
  channel:   'sms' | 'push' | 'log';
  notified:  boolean;
  dismissed: boolean;
  createdAt: admin.firestore.Timestamp;
}

export async function createReminder(
  message: string,
  dueAt: Date,
  source: ReminderDoc['source'],
  channel: ReminderDoc['channel'] = 'sms'
): Promise<string> {
  const ref = await db.collection(COL.reminders).add({
    message,
    dueAt:     admin.firestore.Timestamp.fromDate(dueAt),
    source,
    channel,
    notified:  false,
    dismissed: false,
    createdAt: admin.firestore.Timestamp.now(),
  } as Omit<ReminderDoc, 'id'>);
  return ref.id;
}

export async function getPendingReminders(): Promise<(ReminderDoc & { id: string })[]> {
  const now  = admin.firestore.Timestamp.now();
  const snap = await db.collection(COL.reminders)
    .where('dueAt', '<=', now)
    .orderBy('dueAt', 'asc')
    .get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as ReminderDoc & { id: string }))
    .filter(r => !r.notified && !r.dismissed);
}

export async function listUpcomingReminders(): Promise<(ReminderDoc & { id: string })[]> {
  const snap = await db.collection(COL.reminders)
    .orderBy('dueAt', 'asc')
    .limit(100)
    .get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as ReminderDoc & { id: string }))
    .filter(r => !r.dismissed);
}

export async function markReminderNotified(id: string): Promise<void> {
  await db.collection(COL.reminders).doc(id).update({ notified: true });
}

export async function dismissReminder(id: string): Promise<void> {
  await db.collection(COL.reminders).doc(id).update({ dismissed: true });
}

export interface ChatHistoryEntry {
  role:    'user' | 'assistant';
  content: string;
  ts:      number;
}

export async function getChatHistory(
  spaceId: string,
  limit = 20
): Promise<{ role: 'user' | 'assistant'; content: string }[]> {
  const doc = await db.collection(COL.chatHistory).doc(spaceId).get();
  if (!doc.exists) return [];
  const msgs: ChatHistoryEntry[] = (doc.data() as any)?.messages ?? [];
  return msgs.slice(-limit).map(m => ({ role: m.role, content: m.content }));
}

export async function appendChatHistory(
  spaceId: string,
  messages: { role: 'user' | 'assistant'; content: string }[]
): Promise<void> {
  const docRef  = db.collection(COL.chatHistory).doc(spaceId);
  const doc     = await docRef.get();
  const existing: ChatHistoryEntry[] = doc.exists ? (doc.data() as any)?.messages ?? [] : [];
  const appended = messages.map(m => ({
    role:    m.role,
    content: m.content.slice(0, CHAT_MSG_MAX_CHARS),
    ts:      Date.now(),
  }));
  const trimmed = [...existing, ...appended].slice(-CHAT_HISTORY_MAX_MESSAGES);
  await docRef.set({ messages: trimmed, updatedAt: admin.firestore.Timestamp.now() });
}

export async function saveLifeContext(context: Record<string, any>): Promise<void> {
  await db.collection(COL.lifeContext).doc('current').set({
    ...context,
    updatedAt: admin.firestore.Timestamp.now(),
  });
}

export async function getLifeContext(): Promise<Record<string, any> | null> {
  const doc = await db.collection(COL.lifeContext).doc('current').get();
  return doc.exists ? doc.data()! : null;
}

export interface BrainTickRecord {
  id?:              string;
  mode:             'default' | 'priority_data' | 'research';
  trigger:          string;
  contextSnapshot:  Record<string, any>;
  claudeInput:      string;
  claudeOutput:     Record<string, any>;
  itemsRouted:      number;
  durationMs:       number;
  programId?:       string;
  createdAt:        admin.firestore.Timestamp;
}

export async function saveBrainTick(record: Omit<BrainTickRecord, 'id' | 'createdAt'>): Promise<string> {
  const ref = await db.collection(COL.brainTicks).add({
    ...record,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function getRecentBrainTicks(limit = 10): Promise<(BrainTickRecord & { id: string })[]> {
  const snap = await db.collection(COL.brainTicks)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return mapDocs<BrainTickRecord>(snap);
}

export async function queueBriefingItem(item: {
  message: string;
  category: string;
  reasoning: string;
  provenance?: BriefProvenance;
}): Promise<void> {
  if (flush.suppress('queueBriefingItem', { message: item.message, category: item.category })) return;
  const { provenance, ...rest } = item;
  await db.collection(COL.briefingQueue).add({
    ...rest,
    ...(provenance ? { provenance } : {}),
    delivered: false,
    createdAt: admin.firestore.Timestamp.now(),
  });
}

export interface BriefingQueueItem {
  id:          string;
  message:     string;
  category:    string;
  reasoning:   string;
  delivered:   boolean;
  createdAt:   admin.firestore.Timestamp;
  provenance?: BriefProvenance;
}

export async function getPendingBriefingItems(): Promise<BriefingQueueItem[]> {
  const cutoff = admin.firestore.Timestamp.fromDate(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const snap = await db.collection(COL.briefingQueue)
    .where('delivered', '==', false)
    .where('createdAt', '>=', cutoff)
    .orderBy('createdAt')
    .get();
  return mapDocs<BriefingQueueItem>(snap);
}

export async function clearPendingBriefing(ids: string[]): Promise<void> {
  const batch = db.batch();
  ids.forEach(id => batch.update(db.collection(COL.briefingQueue).doc(id), { delivered: true }));
  await batch.commit();
}

export async function logNotification(entry: {
  channel: string;
  content: string;
  trigger: string;
  deliveryTraceId?:    string;
  sourceTrigger?:      string;
  sourceSignalIds?:    string[];
  sourceQueueItemIds?: string[];
}): Promise<void> {
  const { deliveryTraceId, sourceTrigger, sourceSignalIds, sourceQueueItemIds, ...base } = entry;
  await db.collection(COL.notificationLog).add({
    ...base,
    ...(deliveryTraceId ? { deliveryTraceId } : {}),
    ...(sourceTrigger   ? { sourceTrigger }   : {}),
    ...(sourceSignalIds && sourceSignalIds.length       ? { sourceSignalIds }    : {}),
    ...(sourceQueueItemIds && sourceQueueItemIds.length ? { sourceQueueItemIds } : {}),
    deliveredAt: admin.firestore.Timestamp.now(),
  });
}

const _settingsCache = makeCache<Record<string, any>>();

export async function getSettings(): Promise<Record<string, any>> {
  const cached = _settingsCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;
  const doc = await db.collection(COL.settings).doc('app').get();
  const data = doc.exists ? doc.data()! : {};
  return _settingsCache.set(data);
}

export async function updateSettings(updates: Record<string, any>): Promise<void> {
  await db.collection(COL.settings).doc('app').set(updates, { merge: true });
  _settingsCache.invalidate();
}

export async function saveBrainInsights(record: {
  trigger:           string;
  insights:          any[];
  durationMs:        number;
  inputPayload?:     string;
  sourceQueueItemId?: string;
  sourceType?:       string;
  sourceId?:         string;
}): Promise<string> {
  const tickId   = db.collection(COL.brainInsights).doc().id;
  const now      = admin.firestore.Timestamp.now();
  const batch    = db.batch();

  const sourceFields = {
    ...(record.sourceQueueItemId ? { sourceQueueItemId: record.sourceQueueItemId } : {}),
    ...(record.sourceType        ? { sourceType:        record.sourceType        } : {}),
    ...(record.sourceId          ? { sourceId:          record.sourceId          } : {}),
  };

  for (const insight of record.insights) {
    const ref = db.collection(COL.brainInsights).doc();
    batch.set(ref, {
      tickId,
      trigger:    record.trigger,
      durationMs: record.durationMs,
      ...(record.inputPayload ? { inputPayload: record.inputPayload } : {}),
      ...sourceFields,
      ...insight,
      score:     null,
      scoredAt:  null,
      createdAt: now,
    });
  }

  await batch.commit();
  return tickId;
}

export async function getRecentBrainInsights(limit = 20): Promise<any[]> {
  const snap = await db.collection(COL.brainInsights)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function updateInsightScore(insightId: string, score: -1 | 0 | 1): Promise<void> {
  await db.collection(COL.brainInsights).doc(insightId).update({
    score,
    scoredAt: new Date().toISOString(),
  });
}

export async function getActiveResearchPrograms(): Promise<any[]> {
  const snap = await db.collection(COL.researchPrograms)
    .where('status', '==', 'active')
    .get();
  return mapDocs(snap);
}

export async function getAllResearchPrograms(): Promise<any[]> {
  const snap = await db.collection(COL.researchPrograms)
    .where('status', '!=', 'archived')
    .get();
  return mapDocs(snap);
}

export async function getRecentResearchSnapshots(programId: string, limit = 7): Promise<any[]> {
  const snap = await db.collection(COL.researchSnapshots)
    .where('programId', '==', programId)
    .orderBy('date', 'desc')
    .limit(limit)
    .get();
  return mapDocs(snap);
}

export async function getActiveGoals(): Promise<any[]> {
  const snap = await db.collection(COL.goals)
    .where('active', '==', true)
    .get();
  return mapDocs(snap);
}

export async function getPendingScheduleOverrides(): Promise<any[]> {
  const snap = await db.collection(COL.scheduleOverrides)
    .where('acknowledged', '==', false)
    .orderBy('createdAt', 'desc')
    .get();
  return mapDocs(snap);
}

export async function getPendingNewsAlerts(): Promise<any[]> {
  const snap = await db.collection(COL.newsAlerts)
    .where('notified', '==', false)
    .orderBy('createdAt', 'desc')
    .limit(20)
    .get();
  return mapDocs(snap);
}

export async function markNewsAlertNotified(id: string): Promise<void> {
  await db.collection(COL.newsAlerts).doc(id).update({ notified: true });
}
