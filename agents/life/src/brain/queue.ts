import { db, admin } from '../firestore/admin';
import { flush } from '../platform/flush-context';

import { COL } from '../firestore/collections';
import { laneFor, type Lane, type LongStatus } from './lanes';

export type QueueItemSeverity = 'info' | 'warning' | 'critical';
export type QueueItemCategory = 'health' | 'environment' | 'goal' | 'habit' | 'general' | 'schedule';
export type QueueSourceType   = 'signal_insight' | 'signal_anomaly' | 'hypothesis_result' | 'hypothesis_review' | 'manual';
export type SkipReason        = 'expired' | 'rate_limit' | 'quiet_hours' | 'duplicate' | 'dispatch_failed';

export interface TickQueueItem {
  id?:         string;
  createdAt:   admin.firestore.Timestamp;
  source: {
    type:   QueueSourceType;
    id:     string;
    runId?: string;
  };
  category:     QueueItemCategory;
  severity:     QueueItemSeverity;
  payload:      Record<string, any>;
  summary:      string;
  batchKey?:    string;
  expiresAt:    admin.firestore.Timestamp;
  processed:    boolean;
  processedAt?: admin.firestore.Timestamp;
  insightId?:   string;
  skipReason?:  SkipReason;
  lane?:        Lane;          // brain/lanes.ts — stamped at write; absent on pre-lane items (= fast)
  status?:      LongStatus;    // long lane only: queued → running → done | failed
  attempts?:    number;        // long lane: claims. Fast lane: failed brain calls
  lastError?:   string;        // fast lane: why the last attempt failed
}

export interface TickConfig {
  schedule:                string;
  maxItemsPerTick:         number;
  maxBrainCallsPerTick:    number;
  defaultExpiryHours:      number;
  deliveryCooldownMinutes: number;   // PR-4: a subject re-announced within this window is routed to the brief, not re-pushed
}

export interface TickLog {
  id?:             string;
  triggeredAt:     admin.firestore.Timestamp;
  triggerType:     'scheduled' | 'interrupt' | 'manual';
  triggerReason:   string;
  itemsConsidered: number;
  itemsProcessed:  number;
  itemsDeferred:   number;
  itemsExpired:    number;
  brainCallCount:  number;
  totalTokens?:    number;
  durationMs:      number;
  groupings: {
    batchKey:     string | null;
    queueItemIds: string[];
    insightIds:   string[];
  }[];
}

const DEFAULT_CONFIG: TickConfig = {
  schedule:                '*/15 * * * *',
  maxItemsPerTick:         10,
  maxBrainCallsPerTick:    8,
  defaultExpiryHours:      24,
  deliveryCooldownMinutes: 120,   // matches the weather high-rain cooldown; tune per taste in the PWA
};

export async function getTickConfig(): Promise<TickConfig> {
  const doc = await db.collection(COL.tick_config).doc('singleton').get();
  if (!doc.exists) return { ...DEFAULT_CONFIG };
  const data = doc.data() as Partial<TickConfig>;
  return { ...DEFAULT_CONFIG, ...data };
}

export async function seedTickConfig(): Promise<boolean> {
  const ref = db.collection(COL.tick_config).doc('singleton');
  const doc = await ref.get();
  if (doc.exists) return false;
  await ref.set(DEFAULT_CONFIG);
  return true;
}

export async function writeQueueItem(
  item: Omit<TickQueueItem, 'id' | 'createdAt' | 'processed' | 'expiresAt'> & { expiresAt?: admin.firestore.Timestamp },
  opts: { docId?: string } = {},   // a fixed id makes the write once-only (e.g. one wake item per night)
): Promise<string> {
  if (flush.suppress('writeQueueItem', { summary: item.summary, category: item.category, severity: item.severity })) return 'flush-suppressed';
  const config    = await getTickConfig();
  const expiresAt = item.expiresAt ?? admin.firestore.Timestamp.fromDate(
    new Date(Date.now() + config.defaultExpiryHours * 60 * 60 * 1000)
  );
  const lane = laneFor(item);
  const doc = {
    ...item,
    lane,
    ...(lane === 'long' ? { status: 'queued', attempts: 0 } : {}),
    processed: false,
    expiresAt,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (!opts.docId) return (await db.collection(COL.tick_queue).add(doc)).id;
  try { await db.collection(COL.tick_queue).doc(opts.docId).create(doc); }
  catch (err: any) { if (err?.code !== 6) throw err; }   // ALREADY_EXISTS → it was written once already
  return opts.docId;
}

export async function getUnprocessedItems(): Promise<(TickQueueItem & { id: string })[]> {
  const snap = await db.collection(COL.tick_queue)
    .where('processed', '==', false)
    .orderBy('createdAt', 'asc')
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as TickQueueItem & { id: string }))
    .filter(i => laneFor(i) === 'fast');
}

export async function markItemProcessed(id: string, insightId: string): Promise<void> {
  await db.collection(COL.tick_queue).doc(id).update({
    processed:   true,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
    insightId,
  });
}

export async function markItemSkipped(id: string, reason: SkipReason, error?: string): Promise<void> {
  await db.collection(COL.tick_queue).doc(id).update({
    processed:   true,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
    skipReason:  reason,
    ...(error ? { lastError: error.slice(0, 300) } : {}),
  });
}

export class BrainCallFailed extends Error {
  constructor(cause: unknown) { super(String((cause as any)?.message ?? cause)); this.name = 'BrainCallFailed'; }
}

export async function settleFailedGroup(ids: string[], err: unknown): Promise<'retry' | 'skipped'> {
  const message = String((err as any)?.message ?? err);
  if (err instanceof BrainCallFailed) {
    await Promise.allSettled(ids.map(id => db.collection(COL.tick_queue).doc(id).update({
      attempts: admin.firestore.FieldValue.increment(1), lastError: message.slice(0, 300),
    })));
    return 'retry';
  }
  await Promise.allSettled(ids.map(id => markItemSkipped(id, 'dispatch_failed', message)));
  return 'skipped';
}

export async function saveTickLog(log: Omit<TickLog, 'id' | 'triggeredAt'>): Promise<string> {
  const ref = await db.collection(COL.ticks).add({
    ...log,
    triggeredAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return ref.id;
}

export function isExpired(item: TickQueueItem): boolean {
  const ms = item.expiresAt?.toMillis?.() ?? 0;
  return ms > 0 && Date.now() > ms;
}
