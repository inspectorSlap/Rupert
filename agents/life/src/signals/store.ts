import { db, admin } from '../firestore/admin';
import { flush } from '../platform/flush-context';
import { Signal, SignalOutput } from './schema';
import * as logger from 'firebase-functions/logger';

import { COL } from '../firestore/collections';

export async function listActiveSignals(): Promise<(Signal & { id: string })[]> {
  const snap = await db.collection(COL.signals)
    .where('status', '==', 'active')
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Signal & { id: string }));
}

function lastRanMs(signal: Signal): number {
  if (!signal.lastRanAt) return 0;
  return (signal.lastRanAt as any).toMillis?.() ?? new Date(signal.lastRanAt as any).getTime();
}

async function hasMatchingEventSinceLastRun(signal: Signal & { id: string }): Promise<boolean> {
  const triggers = signal.eventTriggers ?? [];
  if (triggers.length === 0) return false;

  const since = admin.firestore.Timestamp.fromDate(new Date(lastRanMs(signal)));

  const snap = await db.collection(COL.tick_queue)
    .where('createdAt', '>', since)
    .orderBy('createdAt', 'asc')
    .get();

  const matched = snap.docs.some(d => {
    const ev = d.data().payload?.event;
    return ev && triggers.includes(ev);
  });

  if (matched) {
    logger.info(`getSignalsDue: event match for ${signal.name}`, { triggers, signalId: signal.id });
  }

  return matched;
}

export async function getSignalsDue(): Promise<(Signal & { id: string })[]> {
  const active = await listActiveSignals();
  const now = Date.now();

  const due: (Signal & { id: string })[] = [];
  const eventBatch: (Signal & { id: string })[] = [];

  for (const signal of active) {
    const triggerType = signal.triggerType ?? 'timer';

    if (triggerType === 'timer') {
      const lastMs = lastRanMs(signal);
      const intervalMs = signal.intervalMinutes * 60 * 1000;
      if (now - lastMs >= intervalMs) due.push(signal);
    } else {
      eventBatch.push(signal);
    }
  }

  if (eventBatch.length > 0) {
    const checks = await Promise.all(eventBatch.map(s => hasMatchingEventSinceLastRun(s)));
    for (let i = 0; i < eventBatch.length; i++) {
      if (checks[i]) due.push(eventBatch[i]);
    }
  }

  return due;
}

export async function markSignalRan(
  id: string,
  result?: { summary: string; triggered: boolean; hadBriefItems?: boolean },
): Promise<void> {
  if (flush.suppress('markSignalRan', { id, ...(result ?? {}) })) return;
  await db.collection(COL.signals).doc(id).update({
    lastRanAt:       admin.firestore.Timestamp.now(),
    updatedAt:       admin.firestore.Timestamp.now(),
    ...(result ? { lastSummary: result.summary, lastTriggered: result.triggered } : {}),
    ...(result?.hadBriefItems ? { lastBriefedAt: admin.firestore.Timestamp.now() } : {}),
  });
}

export async function createSignal(signal: Omit<Signal, 'id' | 'createdAt' | 'updatedAt' | 'lastRanAt'>): Promise<string> {
  const ref = await db.collection(COL.signals).add({
    ...signal,
    lastRanAt: null,
    createdAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function updateSignal(
  id: string,
  updates: Partial<Omit<Signal, 'id' | 'createdAt' | 'lastRanAt'>>
): Promise<void> {
  await db.collection(COL.signals).doc(id).set(
    { ...updates, updatedAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function pauseSignal(id: string): Promise<void> {
  await db.collection(COL.signals).doc(id).update({
    status:    'paused',
    updatedAt: admin.firestore.Timestamp.now(),
  });
}

export async function archiveSignal(id: string): Promise<void> {
  await db.collection(COL.signals).doc(id).update({
    status:    'archived',
    scriptIds: [],
    updatedAt: admin.firestore.Timestamp.now(),
  });

  const scriptsSnap = await db.collection(COL.scripts)
    .where('ownerType', '==', 'signal')
    .where('ownerId',   '==', id)
    .get();

  if (!scriptsSnap.empty) {
    const batch = db.batch();
    scriptsSnap.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
    logger.info(`archiveSignal: deleted ${scriptsSnap.size} script(s) for signal ${id}`);
  }
}

export async function listAllSignals(): Promise<(Signal & { id: string })[]> {
  const snap = await db.collection(COL.signals).orderBy('createdAt', 'desc').get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Signal & { id: string }));
}

export async function saveSignalResult(
  signalId: string,
  signalName: string,
  output: SignalOutput,
  durationMs: number,
  inputPayload?: string,
): Promise<void> {
  if (flush.suppress('saveSignalResult', { signalId, signalName, triggered: output.triggered })) return;
  await db.collection(COL.signalResults).add({
    signalId,
    signalName,
    triggered:      output.triggered,
    summary:        output.summary,
    immediateItems: output.immediate ?? [],
    briefItems:     output.brief     ?? [],
    immediateCount: (output.immediate ?? []).length,
    briefCount:     (output.brief     ?? []).length,
    ...(inputPayload ? { inputPayload } : {}),
    durationMs,
    createdAt:     admin.firestore.Timestamp.now(),
  });
}
