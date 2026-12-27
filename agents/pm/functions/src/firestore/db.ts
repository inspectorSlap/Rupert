import { ClassificationResult } from '../classifier/classify';
import { zone } from '../profile/settings';
import { ParsedEmail } from '../gmail/reader';
import { ClickUpTaskResult } from '../clickup/actions';
import { db, admin } from './admin';
import { makeCache } from '../utils/cache';
import { CACHE_TTL_MS, CLAIM_TTL_MS, MEETING_TTL_DAYS, CHAT_HISTORY_MAX_MESSAGES, CHAT_MSG_MAX_CHARS, CHAT_NOTICE_TTL_MS, CHAT_NOTICES_MAX, CHAT_NOTICE_MAX_CHARS } from '../utils/constants';
import * as logger from 'firebase-functions/logger';

export function mapDocs<T = any>(snap: admin.firestore.QuerySnapshot): (T & { id: string })[] {
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as T & { id: string }));
}

export interface ClassificationRecord {
  messageId:    string;
  threadId:     string;
  subject:      string;
  from:         string;
  fromEmail:    string;
  brand:        string;
  action:       string;
  label:        string;
  list:         string | null;
  taskId:       string | null;
  taskUrl:      string | null;
  taskTitle?:   string | null;
  reasoning:    string;
  confidence:   string;
  urgencyTier?:   'low' | 'medium' | 'high';
  suggested_mode?: string;
  emailDate:    string;
  timestamp:    FirebaseFirestore.Timestamp;
  dryRun:       boolean;
}

export interface ExistingThreadTask {
  taskId:    string;
  taskUrl:   string | null;
  taskTitle: string | null;
  list:      string | null;
}

export async function getExistingTaskForThread(threadId: string): Promise<ExistingThreadTask | null> {
  const snap = await db.collection('classifications')
    .where('threadId', '==', threadId)
    .limit(10)
    .get();

  if (snap.empty) return null;

  const records = snap.docs
    .map(d => d.data() as ClassificationRecord)
    .filter(r => !r.dryRun && r.taskId)
    .sort((a, b) => b.timestamp.toMillis() - a.timestamp.toMillis());

  if (!records.length) return null;

  const best = records[0];
  return {
    taskId:    best.taskId!,
    taskUrl:   best.taskUrl ?? null,
    taskTitle: best.taskTitle ?? best.subject,
    list:      best.list,
  };
}

export interface WatchState {
  historyId:  string;
  expiration: string;
  watchedAt:  string;
  topicName:  string;
}

export async function claimOperation(namespace: string, key: string): Promise<boolean> {
  const docId = `${namespace}__${key.replace(/[/\\]/g, '_')}`;
  try {
    await db.collection('operationClaims').doc(docId).create({
      namespace,
      key,
      claimedAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: new Date(Date.now() + CLAIM_TTL_MS),
    });
    return true;
  } catch (err: any) {
    if (err.code === 6 ) return false;
    throw err;
  }
}

export async function releaseOperation(namespace: string, key: string): Promise<void> {
  await db.collection('operationClaims').doc(`${namespace}__${key.replace(/[/\\]/g, '_')}`).delete();
}

export async function claimMessageProcessing(messageId: string): Promise<boolean> {
  return claimOperation('email', messageId);
}

export async function markAsProcessed(
  messageId: string,
  meta: { action: string; label: string; taskId?: string | null }
): Promise<void> {
  await db.collection('processed_messages').doc(messageId).set({
    ...meta,
    status:      'done',
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}

export async function isAlreadyProcessed(messageId: string): Promise<boolean> {
  const doc = await db.collection('processed_messages').doc(messageId).get();
  return doc.exists;
}

export async function saveClassification(
  email: ParsedEmail,
  classification: ClassificationResult,
  clickup: ClickUpTaskResult | null,
  dryRun: boolean
): Promise<string> {
  const record: ClassificationRecord = {
    messageId:  email.messageId,
    threadId:   email.threadId,
    subject:    email.subject,
    from:       email.from,
    fromEmail:  email.fromEmail,
    brand:      email.sender.brand,
    action:     classification.action,
    label:      classification.label,
    list:       classification.list,
    taskId:     clickup?.taskId ?? null,
    taskUrl:    clickup?.taskUrl ?? null,
    taskTitle:  classification.task?.title ?? null,
    reasoning:  classification.reasoning,
    confidence: classification.confidence,
    emailDate:  email.date,
    timestamp:  admin.firestore.Timestamp.now(),
    dryRun,
    ...(classification.urgencyTier   ? { urgencyTier:    classification.urgencyTier   } : {}),
    ...(classification.suggested_mode ? { suggested_mode: classification.suggested_mode } : {}),
  };

  const ref = await db.collection('classifications').add(record);

  if (classification.action === 'monitor' && !classification.meetingRequest) {
    await db.collection('alerts').doc(ref.id).set({
      classificationId: ref.id,
      messageId:        email.messageId,
      subject:          email.subject,
      from:             email.from,
      fromEmail:        email.fromEmail,
      brand:            email.sender.brand,
      label:            classification.label,
      list:             classification.list,
      reasoning:        classification.reasoning,
      resolved:         false,
      timestamp:        admin.firestore.Timestamp.now(),
      dryRun,
    });
  }

  return ref.id;
}

export async function updateClassificationWithTask(
  classificationId: string,
  taskId:           string,
  taskUrl:          string
): Promise<void> {
  await db.collection('classifications').doc(classificationId).update({
    taskId,
    taskUrl,
    action: 'create',
    label:  'created',
  });

  const alertDoc = await db.collection('alerts').doc(classificationId).get();
  if (alertDoc.exists) {
    await db.collection('alerts').doc(classificationId).update({
      resolved: true,
      taskId,
      taskUrl,
    });
  }
}

const _ignoredCalendarsCache = makeCache<string[]>();

export async function getIgnoredCalendars(): Promise<string[]> {
  const cached = _ignoredCalendarsCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;
  try {
    const doc  = await db.collection('config').doc('calendar_settings').get();
    const list = doc.exists ? ((doc.data()?.ignoredCalendars as string[]) ?? []) : [];
    return _ignoredCalendarsCache.set(list);
  } catch {
    return _ignoredCalendarsCache.set([]);
  }
}

export async function saveWatchState(state: WatchState): Promise<void> {
  await db.collection('config').doc('gmail_watch').set(state);
}

export async function getWatchState(): Promise<WatchState | null> {
  const doc = await db.collection('config').doc('gmail_watch').get();
  return doc.exists ? (doc.data() as WatchState) : null;
}

export interface SentWatchState {
  historyId: string;
  updatedAt: string;
}

export async function saveSentWatchState(state: SentWatchState): Promise<void> {
  await db.collection('config').doc('gmail_sent_watch').set(state);
}

export async function getSentWatchState(): Promise<SentWatchState | null> {
  const doc = await db.collection('config').doc('gmail_sent_watch').get();
  return doc.exists ? (doc.data() as SentWatchState) : null;
}

export interface SenderDoc {
  email: string;
  displayName: string;
  brand: string;
  active: boolean;
  isAdmin?: boolean;
  meetingPreferences?: {
    noMeetingsBefore?: string;
    noMeetingsAfter?:  string;
    preferredDays?:    string[];
    timezone?:         string;
    notes?:            string;
  };
}

const _senderCache = makeCache<Record<string, { brand: string; name: string }>>();

export function invalidateSenderCache(): void {
  _senderCache.invalidate();
}

export async function getSenderMap(): Promise<Record<string, { brand: string; name: string }>> {
  const cached = _senderCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;

  const snap = await db.collection('senders').where('active', '==', true).get();
  const map: Record<string, { brand: string; name: string }> = {};

  snap.docs.forEach(doc => {
    const data = doc.data() as SenderDoc;
    map[data.email] = { brand: data.brand, name: data.displayName };
  });

  if (Object.keys(map).length === 0) {
    const { SENDERS } = require('../config');
    Object.entries(SENDERS as Record<string, { brand: string; name: string }>).forEach(([email, cfg]) => {
      map[email] = { brand: cfg.brand, name: cfg.name };
    });
  }

  return _senderCache.set(map);
}

export async function upsertSender(sender: SenderDoc): Promise<void> {
  await db.collection('senders').doc(sender.email).set(sender);
  invalidateSenderCache();
}

export async function deleteSender(email: string): Promise<void> {
  await db.collection('senders').doc(email).delete();
  invalidateSenderCache();
}

export async function listSenders(): Promise<SenderDoc[]> {
  const snap = await db.collection('senders').orderBy('displayName').get();
  return snap.docs.map(d => d.data() as SenderDoc);
}

export async function getSenderDoc(email: string): Promise<SenderDoc | null> {
  const doc = await db.collection('senders').doc(email.toLowerCase()).get();
  return doc.exists ? (doc.data() as SenderDoc) : null;
}

export async function updateSenderMeetingPreferences(
  email: string,
  prefs: SenderDoc['meetingPreferences'] | null,
): Promise<void> {
  const ref = db.collection('senders').doc(email.toLowerCase());
  if (!prefs) {
    await ref.update({ meetingPreferences: admin.firestore.FieldValue.delete() });
  } else {
    await ref.update({ meetingPreferences: prefs });
  }
  invalidateSenderCache();
}

export async function findSendersByName(query: string): Promise<SenderDoc[]> {
  const all = await listSenders();
  const q   = query.toLowerCase();
  return all.filter(s => s.active && s.displayName.toLowerCase().includes(q));
}

export interface BrandDoc {
  id: string;
  displayName: string;
  badgeClass: string;
  sortOrder: number;
  tier?: 1 | 2 | 3;
}

export const TEST_BRAND_ID = 'test';

const _brandsCache = makeCache<BrandDoc[]>();

export function invalidateBrandsCache(): void {
  _brandsCache.invalidate();
}

export async function getBrandsList(): Promise<BrandDoc[]> {
  const cached = _brandsCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;
  const snap = await db.collection('brands').orderBy('sortOrder').get();
  return _brandsCache.set(snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as BrandDoc)));
}

export async function upsertBrand(brand: BrandDoc): Promise<void> {
  const { id, ...data } = brand;
  await db.collection('brands').doc(id).set(data);
  invalidateBrandsCache();
}

export async function deleteBrand(id: string): Promise<void> {
  await db.collection('brands').doc(id).delete();
  invalidateBrandsCache();
}

export interface ClickUpListDoc {
  id: string;
  displayName: string;
  brandId: string;
  clickupListId: string;
  promptDescription: string;
  assigneeEmails?: string[];
  sortOrder: number;
}

const _listsCache = makeCache<ClickUpListDoc[]>();

export function invalidateListsCache(): void {
  _listsCache.invalidate();
}

export async function getClickUpListsMap(): Promise<Record<string, ClickUpListDoc>> {
  const cached = _listsCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return Object.fromEntries(cached.map(l => [l.id, l]));
  const snap   = await db.collection('clickupLists').orderBy('sortOrder').get();
  const lists  = _listsCache.set(snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as ClickUpListDoc)));
  return Object.fromEntries(lists.map(l => [l.id, l]));
}

export async function getClickUpListsList(): Promise<ClickUpListDoc[]> {
  await getClickUpListsMap();
  return _listsCache.get(CACHE_TTL_MS.SHORT) ?? [];
}

export async function upsertClickUpList(list: ClickUpListDoc): Promise<void> {
  const { id, ...data } = list;
  await db.collection('clickupLists').doc(id).set(data);
  invalidateListsCache();
}

export async function deleteClickUpList(id: string): Promise<void> {
  await db.collection('clickupLists').doc(id).delete();
  invalidateListsCache();
}

export interface ReminderDoc {
  id?:       string;
  message:   string;
  dueAt:     admin.firestore.Timestamp;
  source:    'chat' | 'alert' | 'dashboard';
  alertId:   string | null;
  notified:  boolean;
  dismissed: boolean;
  createdAt: admin.firestore.Timestamp;
}

export async function createReminder(
  message: string,
  dueAt: Date,
  source: ReminderDoc['source'],
  alertId: string | null = null
): Promise<string> {
  const ref = await db.collection('reminders').add({
    message,
    dueAt:     admin.firestore.Timestamp.fromDate(dueAt),
    source,
    alertId,
    notified:  false,
    dismissed: false,
    createdAt: admin.firestore.Timestamp.now(),
  } as Omit<ReminderDoc, 'id'>);
  return ref.id;
}

export async function getPendingReminders(): Promise<(ReminderDoc & { id: string })[]> {
  const now  = admin.firestore.Timestamp.now();
  const snap = await db.collection('reminders')
    .where('dueAt', '<=', now)
    .orderBy('dueAt', 'asc')
    .get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as ReminderDoc & { id: string }))
    .filter(r => !r.notified && !r.dismissed);
}

export async function listUpcomingReminders(): Promise<(ReminderDoc & { id: string })[]> {
  const snap = await db.collection('reminders')
    .orderBy('dueAt', 'asc')
    .limit(100)
    .get();
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() } as ReminderDoc & { id: string }))
    .filter(r => !r.dismissed);
}

export async function markReminderNotified(id: string): Promise<void> {
  await db.collection('reminders').doc(id).update({ notified: true });
}

export async function dismissReminder(id: string): Promise<void> {
  await db.collection('reminders').doc(id).update({ dismissed: true });
}

export interface PangramScoreDoc {
  fraction_human:       number;
  fraction_ai_assisted: number;
  fraction_ai:          number;
  prediction:           string;
  available:            boolean;
  error?:               string;
  checked_at:           string;
}

export interface EmailDraftDoc {
  id?:         string;
  taskId:      string;
  taskName:    string;
  taskUrl:     string;
  toEmail:     string;
  toName:      string;
  subject:     string;
  draftId:     string;
  draftUrl:    string;
  triggerStatus: string;
  dismissed:   boolean;
  createdAt:   admin.firestore.Timestamp;
  body?:       string;
  threadId?:   string;
  pangramScore?: PangramScoreDoc;
  autoSent?: boolean;
  delivery?: 'draft' | 'scheduled' | 'sending' | 'held' | 'sent' | 'superseded' | 'failed' | 'uncertain';
  autoSendQueueId?: string;
  scheduledAt?: admin.firestore.Timestamp;
  sentMessageId?: string;
  deliveryError?: string | null;
  brandId?: string;
  outcome?: 'sent' | 'sent-edited' | 'own-reply' | 'not-sent' | 'superseded';
  outcomeReason?: string | null;
  outcomeAt?: admin.firestore.Timestamp;
  outcomeBy?: 'sweep';
  replyMessageId?: string | null;
  editRatio?: number | null;
  hoursToOutcome?: number;
  pipelineStatus?: 'in-inbox' | 'waiting';
  held?: boolean;
  releasedAt?: admin.firestore.Timestamp | null;
  thread?: { inInbox: boolean; messageCount: number; lastInboundAt: string | null; lastOutboundAt: string | null } | null;
  lastCheckedAt?: admin.firestore.Timestamp;
  facets?: DraftFacets;
}

export interface DraftFacets {
  brandId: string | null;
  clientEmail: string;
  clientDomain: string;
  listId: string | null;
  listName: string | null;
  listKey: string | null;
  urgencyTier: string | null;
  suggestedMode: string | null;
  classifiedAction: string | null;
}

export type NewEmailDraft = Omit<EmailDraftDoc, 'id' | 'dismissed' | 'createdAt'>;

function newDraftRecord(draft: NewEmailDraft) {
  return {
    ...draft,
    toName: draft.toName || draft.toEmail,
    dismissed: false,
    createdAt: admin.firestore.Timestamp.now(),
  };
}

export async function writeDraftRecord(
  tx: FirebaseFirestore.Transaction,
  draft: NewEmailDraft,
  stableId?: string,
): Promise<string> {
  const drafts = db.collection('emailDrafts');
  if (!draft.autoSendQueueId) {
    const ref = stableId ? drafts.doc(stableId) : drafts.doc();
    const previous = stableId ? await tx.get(ref) : undefined;
    tx.set(ref, {
      ...newDraftRecord(draft),
      ...(previous?.exists ? { dismissed: previous.get('dismissed'), createdAt: previous.get('createdAt') } : {}),
    });
    return ref.id;
  }
  const ref = drafts.doc(`auto-send-${draft.autoSendQueueId}`);
  const [snapshot, previous] = await Promise.all([
    tx.get(db.collection('pendingAutoSend').doc(draft.autoSendQueueId)),
    tx.get(ref),
  ]);
  const queued = snapshot.data() as PendingAutoSendDoc | undefined;
  tx.set(ref, {
    ...newDraftRecord(draft),
    ...(previous.exists ? { dismissed: previous.get('dismissed'), createdAt: previous.get('createdAt') } : {}),
    ...(queued?.deliveryState ?? {}),
  }, { merge: true });
  return ref.id;
}

export async function saveDraftRecord(draft: NewEmailDraft, stableId?: string): Promise<string> {
  if (draft.autoSendQueueId) return db.runTransaction(tx => writeDraftRecord(tx, draft));
  if (stableId) {
    try {
      await db.collection('emailDrafts').doc(stableId).create(newDraftRecord(draft));
    } catch (error) {
      if ((error as { code?: number })?.code !== 6) throw error;
    }
    return stableId;
  }
  const ref = await db.collection('emailDrafts').add(newDraftRecord(draft));
  return ref.id;
}

export async function dismissEmailDraft(id: string): Promise<void> {
  await db.collection('emailDrafts').doc(id).update({ dismissed: true });
}

export async function updateDraftPangramScore(docId: string, score: PangramScoreDoc): Promise<void> {
  await db.collection('emailDrafts').doc(docId).update({ pangramScore: score });
}

export async function getActiveDraftsForTask(taskId: string): Promise<(EmailDraftDoc & { id: string })[]> {
  const bareId = taskId.replace(/^https?:\/\/app\.clickup\.com\/t\//, '');
  const urlForm = `https://app.clickup.com/t/${bareId}`;

  const [bareSnap, urlSnap] = await Promise.all([
    db.collection('emailDrafts').where('taskId', '==', bareId).where('dismissed', '==', false).get(),
    db.collection('emailDrafts').where('taskId', '==', urlForm).where('dismissed', '==', false).get(),
  ]);

  const byId = new Map<string, EmailDraftDoc & { id: string }>();
  for (const d of [...bareSnap.docs, ...urlSnap.docs]) {
    byId.set(d.id, { id: d.id, ...d.data() } as EmailDraftDoc & { id: string });
  }
  return [...byId.values()];
}

export async function hasCompletionDraftForTask(taskId: string): Promise<boolean> {
  const bareId  = taskId.replace(/^https?:\/\/app\.clickup\.com\/t\//, '');
  const urlForm = `https://app.clickup.com/t/${bareId}`;
  const otherDrafts = ['receipt_ack', 'meeting_booked', 'meeting_offer', 'automatic_reply'];
  const existing = await Promise.all([bareId, urlForm].map(id => db.collection('emailDrafts')
    .where('taskId', '==', id)
    .where('triggerStatus', 'not-in', otherDrafts)
    .limit(1)
    .get()));
  return existing.some(result => !result.empty);
}

export async function cancelDraftRecord(id: string, reason: string): Promise<void> {
  await db.collection('emailDrafts').doc(id).update({
    dismissed:      true,
    cancelledBy:    'reconciliation',
    cancelReason:   reason,
    cancelledAt:    admin.firestore.FieldValue.serverTimestamp(),
  });
}

export interface PendingMeetingDoc {
  id?:             string;
  messageId:       string;
  threadId:        string;
  fromEmail:       string;
  fromName:        string;
  subject:         string;
  durationMinutes: number;
  dateConstraints: string;
  notes:           string;
  proposedSlots:   Array<{ start: string; end: string; label: string }>;
  status:          'pending' | 'conflict' | 'booked' | 'declined' | 'superseded' | 'held';
  createdAt:       admin.firestore.Timestamp;
  requestType?:    string;
  holdEventIds?:   string[];
  /** Start times (ISO) of the slots offered to the requester, set when the meeting is marked held. */
  offeredSlots?:   string[];
  /** What the requester wrote back after times were offered. */
  reply?:          { text: string; atMs: number };
  bookedStart?:    string;
  ticketTaskUrl?:  string | null;
  brandId?:        string;
  parsedDateRange?: {
    searchFrom:    string;
    searchDays:    number;
    workdayStart?: number;
    workdayEnd?:   number;
    parsedBy:      'regex' | 'claude' | 'default';
    rawConstraint: string;
  };
}

export async function savePendingMeeting(
  meeting: Omit<PendingMeetingDoc, 'id' | 'createdAt'>
): Promise<string> {
  const existingSnap = await db.collection('pendingMeetings')
    .where('threadId', '==', meeting.threadId)
    .orderBy('createdAt', 'desc')
    .limit(5)
    .get();

  for (const doc of existingSnap.docs) {
    const data = doc.data() as PendingMeetingDoc;
    if (['pending', 'conflict'].includes(data.status)) {
      logger.info('savePendingMeeting: active record exists — skipping', { existingId: doc.id, status: data.status, threadId: meeting.threadId });
      return doc.id;
    }
  }

  const ref = await db.collection('pendingMeetings').add({
    ...meeting,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function getActivePendingPreviewFact(): Promise<{ previewId: string; expiresAt: string } | null> {
  const snap = await db.collection('bookingPreviews')
    .where('expiresAtMs', '>', Date.now())
    .orderBy('expiresAtMs', 'desc')
    .limit(20)
    .get();
  const current = snap.docs.find(doc => doc.get('state') === 'pending');
  return current ? { previewId: current.id, expiresAt: new Date(current.get('expiresAtMs')).toISOString() } : null;
}

export async function getPendingMeetings(): Promise<(PendingMeetingDoc & { id: string })[]> {
  const snap = await db.collection('pendingMeetings')
    .where('status', 'in', ['pending', 'conflict'])
    .orderBy('createdAt', 'desc')
    .limit(20)
    .get();
  const cutoff = Date.now() - MEETING_TTL_DAYS * 86_400_000;
  return mapDocs<PendingMeetingDoc>(snap).filter(
    m => m.createdAt.toMillis() >= cutoff
  );
}

/** Requests whose times were offered and are held, waiting for the requester's invite. Newest first. A READ. */
export async function getHeldMeetings(): Promise<(PendingMeetingDoc & { id: string })[]> {
  const snap = await db.collection('pendingMeetings')
    .where('status', '==', 'held')
    .orderBy('createdAt', 'desc')
    .limit(20)
    .get();
  const cutoff = Date.now() - MEETING_TTL_DAYS * 86_400_000;
  return mapDocs<PendingMeetingDoc>(snap).filter(m => m.createdAt.toMillis() >= cutoff);
}

export async function dismissPendingMeeting(id: string): Promise<void> {
  await db.collection('pendingMeetings').doc(id).update({ status: 'declined' });
}

export async function dismissAllActivePendingMeetings(): Promise<number> {
  const snap = await db.collection('pendingMeetings')
    .where('status', 'in', ['pending', 'conflict'])
    .get();
  if (snap.empty) return 0;
  const batch = db.batch();
  snap.docs.forEach(doc => batch.update(doc.ref, { status: 'superseded' }));
  await batch.commit();
  logger.info('dismissAllActivePendingMeetings: superseded stale meetings', { count: snap.docs.length });
  return snap.docs.length;
}

export async function getPendingMeetingById(
  id: string
): Promise<(PendingMeetingDoc & { id: string }) | null> {
  const doc = await db.collection('pendingMeetings').doc(id).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...doc.data() } as PendingMeetingDoc & { id: string };
}

/** Whether the client already has, or is about to get, a reply about the work in this thread. */
export async function ticketReplyInThread(threadId: string): Promise<boolean> {
  const snap = await db.collection('emailDrafts').where('threadId', '==', threadId).limit(20).get();
  return snap.docs.some(doc => !String(doc.get('triggerStatus') ?? 'meeting').startsWith('meeting'));
}

/** Whether a thread also asked for a meeting, and when that meeting is, if one is booked and still ahead. */
export async function meetingInThread(threadId: string, nowMs = Date.now()): Promise<{ upcoming?: string } | null> {
  const snap = await db.collection('pendingMeetings')
    .where('threadId', '==', threadId)
    .orderBy('createdAt', 'desc')
    .limit(5)
    .get();
  if (snap.empty) return null;
  const booked = snap.docs.map(doc => doc.data() as PendingMeetingDoc)
    .find(m => m.status === 'booked' && m.bookedStart && Date.parse(m.bookedStart) > nowMs);
  return { upcoming: booked?.bookedStart };
}

export async function updatePendingMeetingStatus(
  id: string,
  status: 'booked' | 'declined',
  bookedStart?: string,
): Promise<void> {
  const update: Record<string, any> = { status };
  if (bookedStart) update.bookedStart = bookedStart;

  const meetingRef = db.collection('pendingMeetings').doc(id);
  const [, meetingSnap] = await Promise.all([
    meetingRef.update(update),
    meetingRef.get(),
  ]);

  if (status === 'booked' && meetingSnap.exists) {
    const messageId = (meetingSnap.data() as PendingMeetingDoc).messageId;
    if (messageId) {
      const alertSnap = await db.collection('alerts')
        .where('messageId', '==', messageId)
        .where('resolved', '==', false)
        .get();
      if (alertSnap.docs.length) {
        const batch = db.batch();
        alertSnap.docs.forEach(doc => batch.update(doc.ref, { resolved: true }));
        await batch.commit();
        logger.info('updatePendingMeetingStatus: auto-resolved alerts for booked meeting', {
          meetingId: id, messageId, count: alertSnap.docs.length,
        });
      }
    }
  }
}

export async function markPendingMeetingHeld(id: string, holdEventIds: string[], offeredSlots: string[]): Promise<void> {
  await db.collection('pendingMeetings').doc(id).update({ status: 'held', holdEventIds, offeredSlots });
  logger.info('markPendingMeetingHeld: meeting held', { id, holds: holdEventIds.length });
}

export async function saveMeetingReply(id: string, text: string): Promise<void> {
  await db.collection('pendingMeetings').doc(id).update({ reply: { text, atMs: Date.now() } });
}

export async function updatePendingMeetingSlots(
  id:    string,
  slots: Array<{ start: string; end: string; label: string }>,
): Promise<void> {
  await db.collection('pendingMeetings').doc(id).update({ proposedSlots: slots });
  logger.info('updatePendingMeetingSlots: slots refreshed', { id, count: slots.length });
}

export interface ChatHistoryEntry {
  role:    'user' | 'assistant';
  content: string;
  ts:      number;
  /** A one-way message PM posted unprompted, not a turn of the conversation. */
  notice?: true;
}
export type ChatTurn = Pick<ChatHistoryEntry, 'role' | 'content' | 'notice'>;

// Alerts recorded as conversation before notices were marked stay out.
function _isUnmarkedAlert(content: string): boolean {
  const head = (content ?? '').slice(0, 60);
  return /Calendar conflict detected/.test(head) || /System alert from /.test(head);
}

/**
 * The last `limit` conversation messages for a space, ready to pass to answerQuestion, plus the few recent
 * notices PM posted, each in its place in time. Notices never use up the conversation's `limit`.
 */
export async function getChatHistory(spaceId: string, limit = 20): Promise<ChatTurn[]> {
  const doc = await db.collection('chatHistory').doc(spaceId).get();
  if (!doc.exists) return [];
  const rawMsgs: ChatHistoryEntry[] = (doc.data() as any)?.messages ?? [];
  const noticeCutoff = Date.now() - CHAT_NOTICE_TTL_MS;
  const kept = new Set([
    ...rawMsgs.filter(m => !m.notice && !_isUnmarkedAlert(m.content)).slice(-limit),
    ...rawMsgs.filter(m => m.notice && m.ts >= noticeCutoff).slice(-CHAT_NOTICES_MAX),
  ]);
  const msgs = rawMsgs.filter(m => kept.has(m));

  const today = new Date().toLocaleDateString('en-US', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  });

  return msgs.map((m): ChatTurn => {
    if (m.notice) {
      const at = new Date(m.ts).toLocaleString('en-US', {
        timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });
      return { role: m.role, content: `[Notice you posted here, ${at}]\n${m.content}`, notice: true };
    }
    if (m.ts) {
      const msgDay = new Date(m.ts).toLocaleDateString('en-US', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      });
      if (msgDay !== today) {
        const label = new Date(m.ts).toLocaleDateString('en-US', {
          timeZone: zone, weekday: 'short', month: 'short', day: 'numeric',
        });
        return { role: m.role, content: `[${label}] ${m.content}` };
      }
    }
    return { role: m.role, content: m.content };
  });
}

/** Removes old meeting cards from a space's history. A card whose request is in `openIds` (open or held) stays. */
export async function purgeMeetingProposalsFromHistory(spaceId: string, openIds: string[]): Promise<number> {
  const docRef = db.collection('chatHistory').doc(spaceId);
  const removed = await db.runTransaction(async tx => {
    const doc = await tx.get(docRef);
    if (!doc.exists) return 0;
    const existing: ChatHistoryEntry[] = (doc.data() as any)?.messages ?? [];
    const filtered = existing.filter(m =>
      openIds.some(id => m.content.includes(`Meeting ID: ${id}`)) ||
      (!m.content.startsWith('📅 Meeting Request —') &&
       !m.content.startsWith('⚠️ Meeting Conflict —') &&
       !m.content.includes('Reply "book [slot #]"'))
    );
    if (filtered.length < existing.length) tx.update(docRef, { messages: filtered });
    return existing.length - filtered.length;
  });
  if (removed > 0) logger.info('purgeMeetingProposalsFromHistory: removed stale proposals', { spaceId, removed });
  return removed;
}

/** A notice cut to its first whole lines (or words) when it is long. */
function shortNotice(text: string): string {
  if (text.length <= CHAT_NOTICE_MAX_CHARS) return text;
  const head = text.slice(0, CHAT_NOTICE_MAX_CHARS);
  const end = Math.max(head.lastIndexOf('\n'), 0) || Math.max(head.lastIndexOf(' '), 0) || head.length;
  return `${head.slice(0, end)}\n[The rest of this notice is not kept.]`;
}

/** Appends messages to a space's history. Conversation and notices are trimmed separately, so neither evicts
 *  the other. A transaction, because a notice and a chat reply can land together. */
export async function appendChatHistory(spaceId: string, messages: ChatTurn[]): Promise<void> {
  const docRef = db.collection('chatHistory').doc(spaceId);
  const appended = messages.map((m): ChatHistoryEntry => ({
    role:    m.role,
    content: m.notice ? shortNotice(m.content) : m.content.slice(0, CHAT_MSG_MAX_CHARS),
    ts:      Date.now(),
    ...(m.notice ? { notice: true as const } : {}),
  }));
  await db.runTransaction(async tx => {
    const doc = await tx.get(docRef);
    const all: ChatHistoryEntry[] = [...(doc.exists ? (doc.data() as any)?.messages ?? [] : []), ...appended];
    const kept = new Set([
      ...all.filter(m => !m.notice).slice(-CHAT_HISTORY_MAX_MESSAGES),
      ...all.filter(m => m.notice).slice(-CHAT_NOTICES_MAX),
    ]);
    tx.set(docRef, { messages: all.filter(m => kept.has(m)), updatedAt: admin.firestore.Timestamp.now() });
  });
}

export interface DashboardData {
  recentClassifications: ClassificationRecord[];
  unresolvedAlerts:      any[];
  stats: {
    total:   number;
    created: number;
    edited:  number;
    alerts:  number;
  };
}

export async function getDashboardData(
  limit = 50,
  dryRun = false
): Promise<DashboardData> {
  const [classSnap, alertSnap] = await Promise.all([
    db.collection('classifications')
      .where('dryRun', '==', dryRun)
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get(),
    db.collection('alerts')
      .where('resolved', '==', false)
      .where('dryRun', '==', dryRun)
      .orderBy('timestamp', 'desc')
      .get(),
  ]);

  const classifications = classSnap.docs.map(d => d.data() as ClassificationRecord);
  const alerts          = alertSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  const stats = {
    total:   classifications.length,
    created: classifications.filter(c => c.action === 'create').length,
    edited:  classifications.filter(c => c.action === 'edit').length,
    alerts:  classifications.filter(c => c.action === 'monitor' || c.action === 'alert').length,
  };

  return {
    recentClassifications: classifications,
    unresolvedAlerts:      alerts,
    stats,
  };
}

export interface CalendarBookingDoc {
  calendarEventId: string;
  title:           string;
  start:           string;
  end:             string;
  durationMinutes: number;
  attendees:       string[];
  calendarUrl:     string;
  zoomUrl?:        string;
  source:          'gchat' | 'dashboard';
  createdAt:       admin.firestore.Timestamp;
}

export async function createCalendarBooking(
  data: Omit<CalendarBookingDoc, 'createdAt'>,
): Promise<void> {
  await db.collection('calendarBookings').doc(data.calendarEventId).set({
    ...data,
    createdAt: admin.firestore.Timestamp.now(),
  });
}

export async function updateCalendarBookingZoom(
  calendarEventId: string,
  zoomUrl: string,
): Promise<void> {
  await db.collection('calendarBookings').doc(calendarEventId).update({ zoomUrl });
}

export interface KnownContactDoc {
  id:      string;
  name:    string;
  email:   string;
  notes?:  string;
}

function _contactDocId(email: string): string {
  return email.toLowerCase().replace(/[^a-z0-9]/g, '_');
}

export async function upsertKnownContact(contact: Omit<KnownContactDoc, 'id'>): Promise<string> {
  const id  = _contactDocId(contact.email);
  const doc: KnownContactDoc = { id, name: contact.name, email: contact.email.toLowerCase().trim() };
  if (contact.notes) doc.notes = contact.notes;
  await db.collection('knownContacts').doc(id).set(doc);
  return id;
}

export async function deleteKnownContact(id: string): Promise<void> {
  await db.collection('knownContacts').doc(id).delete();
}

export async function listKnownContacts(): Promise<KnownContactDoc[]> {
  const snap = await db.collection('knownContacts').orderBy('name').get();
  return snap.docs.map(d => d.data() as KnownContactDoc);
}

export async function findKnownContactsByName(query: string): Promise<KnownContactDoc[]> {
  const all = await listKnownContacts();
  const q   = query.toLowerCase();
  return all.filter(c =>
    c.name.toLowerCase().includes(q) ||
    c.email.toLowerCase().includes(q)
  );
}

import type { ThreadContextState } from '../reconciliation/types';
export type { ThreadContextState };

export async function getThreadContextState(threadId: string): Promise<ThreadContextState | null> {
  const doc = await db.collection('threadContextState').doc(threadId).get();
  if (!doc.exists) return null;
  return doc.data() as ThreadContextState;
}

export async function upsertThreadContextState(
  threadId: string,
  updates:  Partial<Omit<ThreadContextState, 'threadId' | 'lastUpdatedAt'>>
): Promise<void> {
  const data = { threadId, ...updates, lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp() };
  await db.collection('threadContextState').doc(threadId).set(data, { mergeFields: Object.keys(data) });
}

export const CLOSED_BY_REPLY_SETTLE_MS = 10 * 60_000;

export interface ClosedByReply { messageId: string; atMs: number }

export async function markTaskClosedByReply(taskId: string, messageId: string): Promise<void> {
  const mark: ClosedByReply = { messageId, atMs: Date.now() };
  await db.collection('clickupTasks').doc(taskId).set({ closedByReply: mark }, { merge: true });
}

export async function taskClosedByReply(taskId: string): Promise<ClosedByReply | null> {
  return ((await db.collection('clickupTasks').doc(taskId).get()).get('closedByReply') as ClosedByReply | undefined) ?? null;
}

export interface TrainingCorpusEntry {
  messageId:  string;
  threadId:   string;
  subject:    string;
  to:         string;
  body:       string;
  sentAt:     admin.firestore.Timestamp;
  brand:      string | null;
}

export async function saveTrainingCorpusEntry(entry: Omit<TrainingCorpusEntry, 'brand'>): Promise<void> {
  await db.collection('trainingCorpus').doc(entry.messageId).set({
    ...entry,
    brand: null,
    savedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}

import { ulid } from 'ulid';
import type { DailyDigest, DigestAction, DigestStatus } from '../digest/types';
export type { DailyDigest, DigestAction };

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function appendDigestAction(
  action: Omit<DigestAction, 'actionId' | 'timestamp'>
): Promise<void> {
  const dateKey = todayDateKey();
  const ref     = db.collection('dailyDigests').doc(dateKey);

  const newAction: DigestAction = {
    ...action,
    actionId:  ulid(),
    timestamp: admin.firestore.Timestamp.now(),
  };

  await db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (!doc.exists) {
      const digest: DailyDigest = {
        digestId:      ulid(),
        date:          dateKey,
        createdAt:     admin.firestore.Timestamp.now(),
        lastUpdatedAt: admin.firestore.Timestamp.now(),
        status:        'unread',
        actions:       [newAction],
        escalation:    {},
      };
      tx.set(ref, digest);
    } else {
      const existing = doc.data() as DailyDigest;
      const newStatus: DigestStatus =
        existing.status === 'acknowledged' ? 'viewed' : existing.status;
      tx.update(ref, {
        status:        newStatus,
        lastUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        actions:       admin.firestore.FieldValue.arrayUnion(newAction),
      });
    }
  });
}

export async function getDigestForDate(date: string): Promise<DailyDigest | null> {
  const doc = await db.collection('dailyDigests').doc(date).get();
  if (!doc.exists) return null;
  return doc.data() as DailyDigest;
}

export async function acknowledgeDigest(date: string): Promise<void> {
  await db.collection('dailyDigests').doc(date).update({
    status:                             'acknowledged',
    'escalation.acknowledgedAt':        admin.firestore.FieldValue.serverTimestamp(),
    lastUpdatedAt:                      admin.firestore.FieldValue.serverTimestamp(),
  });
}

export async function getUnacknowledgedDigests(): Promise<DailyDigest[]> {
  const snap = await db.collection('dailyDigests')
    .where('status', '!=', 'acknowledged')
    .orderBy('status')
    .orderBy('date', 'desc')
    .limit(30)
    .get();
  return snap.docs.map(d => d.data() as DailyDigest);
}

export interface PendingAutoSendDoc {
  id?:           string;
  raw:           string;
  threadId:      string;
  messageId:     string;
  toEmail:       string;
  subject:       string;
  body:          string;
  taskId?:       string;
  taskName?:     string;
  status:        'pending' | 'preparing' | 'sending' | 'checking' | 'held' | 'uncertain' | 'sent' | 'failed' | 'superseded';
  brandId?:      string;
  contextReadStartedAtMs?: number;
  contextMessageIds?: string[];
  sendBy?: admin.firestore.Timestamp;
  owner?:        string;
  attemptCount?: number;
  attemptMessageId?: string;
  sentMessageId?: string;
  lastError?: string | null;
  deliveryState?: Pick<EmailDraftDoc, 'delivery' | 'autoSent' | 'sentMessageId' | 'deliveryError'>;
  scheduledAt:   admin.firestore.Timestamp;
  createdAt:     admin.firestore.Timestamp;
  urgencyTier?:  string;
  delayMs:       number;
  timingReasoning: string;
  supersededReason?:  string;
  supersededBy?:      { messageId: string; author: (string & {}) | 'sender'; internalDate: number };
}

export async function savePendingAutoSend(
  doc: Omit<PendingAutoSendDoc, 'id' | 'createdAt'>,
): Promise<string> {
  const ref = await db.collection('pendingAutoSend').add({
    ...doc,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}
