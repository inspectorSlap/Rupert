import { createHash, randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { admin, db } from '../firestore/admin';
import { createCalendarBooking, saveDraftRecord, ticketReplyInThread, updateCalendarBookingZoom, updatePendingMeetingStatus } from '../firestore/db';
import { createEmailDraft, draftDeliveryFields, GmailDraftRejected } from '../gmail/drafts';
import { fetchEmailByMessageId } from '../gmail/reader';
import { MeetingLinkRejected, meetingServiceFor, type SavedMeetingService } from '../conference/services';
import { getRupertChatSpace, sendProactiveChatMessage } from '../gchat/proactive';
import { fmtDateTime } from '../utils/date';
import type { TraceRecord } from '../firestore/traces';
import { exchangeApiKey } from '../exchange/key';
import { EXCHANGE_URL } from '../swarm/exchange-client';
import { CalendarInsertRejected, createCalendarEvent, findCalendarBookingEvent, updateCalendarEventLocation, type CreatedEvent, type NewCalendarEvent } from './reader';
import { releaseHoldsByMeeting } from './holds';
import { writeSchedulingLesson } from './scheduling-lessons';

export type BookingSource = 'gchat' | 'dashboard' | 'swarm';
export interface BookingMeeting {
  id: string; fromEmail: string; fromName: string; subject: string; messageId: string; threadId: string;
  brandId?: string; hasTicket: boolean;
  requestType?: string;
}
export interface BookingDetails extends SavedMeetingService {
  source: BookingSource;
  calendar: NewCalendarEvent;
  zoom: 'none' | 'meeting' | 'personal';
  personalZoomUrl?: string;
  chatSpace?: string;
  meeting?: BookingMeeting;
  swarm?: { requestId: string; attendeeEmail: string };
}

type Stage = 'calendar' | 'projection' | 'zoom' | 'location' | 'draft' | 'draft-record' | 'notice' | 'exchange' | 'done' | 'review' | 'released';
type Draft = Awaited<ReturnType<typeof createEmailDraft>>;
interface BookingOperation extends BookingDetails {
  approvalKey: string;
  stage: Stage;
  nextRunAt: number | null;
  lease: string | null;
  followUpWake?: string | null;
  attempted: boolean;
  failures: number;
  event?: CreatedEvent;
  zoomUrl?: string;
  draft?: Draft;
  noticeSpace?: string;
  failure?: string;
  failureStage?: Stage;
  reviewPublished?: boolean;
  reviewEpoch?: number;
  exchangeUntil?: number;
}
const LEASE_MS = 6 * 60_000;
const RETRY_MS = 60_000;
const MAX_STAGE_FAILURES = 8;
const EXCHANGE_RETRY_WINDOW_MS = 30 * 60_000;
const FOLLOW_UP_STAGES = new Set<Stage>(['projection', 'zoom', 'location', 'draft', 'draft-record', 'notice', 'exchange', 'review']);
const collection = () => db.collection('bookingOperations');
export const bookingId = (kind: string, id: string): string => createHash('sha256').update(JSON.stringify([kind, id])).digest('hex');

export function bookingOperationRef(id: string): FirebaseFirestore.DocumentReference {
  return collection().doc(id);
}

export function createApprovedBooking(
  tx: FirebaseFirestore.Transaction,
  ref: FirebaseFirestore.DocumentReference,
  approvalKey: string,
  details: BookingDetails,
  released?: FirebaseFirestore.DocumentSnapshot,
): void {
  const cleanDetails = JSON.parse(JSON.stringify(details)) as BookingDetails;
  const operation = {
    ...cleanDetails, approvalKey, stage: 'calendar', nextRunAt: Date.now(),
    lease: null, attempted: false, failures: 0,
    reviewEpoch: ((released?.get('reviewEpoch') as number | undefined) ?? 0) + 1,
  } satisfies BookingOperation;
  if (released) tx.set(ref, operation);
  else tx.create(ref, operation);
}

export function requireSameBooking(snapshot: FirebaseFirestore.DocumentSnapshot, approvalKey: string): void {
  if (snapshot.get('approvalKey') !== approvalKey) throw new Error('A different booking already owns this meeting request.');
}

export async function approveBooking(id: string, approvalKey: string, details: BookingDetails, validate: (tx: FirebaseFirestore.Transaction) => Promise<void>): Promise<void> {
  const ref = bookingOperationRef(id);
  await db.runTransaction(async tx => {
    const existing = await tx.get(ref);
    if (existing.get('stage') === 'released') throw new Error('This approval was released. Request a new scheduling proposal.');
    if (existing.exists) requireSameBooking(existing, approvalKey);
    else {
      await validate(tx);
      createApprovedBooking(tx, ref, approvalKey, details);
    }
  });
}

export async function resolveBookingReview(id: string, action: 'retry' | 'release'): Promise<void> {
  if (id.length !== 64 || /[^a-f0-9]/.test(id) || (action !== 'retry' && action !== 'release')) throw new Error('Invalid booking recovery request.');
  const ref = bookingOperationRef(id);
  const alert = db.collection('alerts').doc(`booking-recovery-${id}`);
  await db.runTransaction(async tx => {
    const op = (await tx.get(ref)).data() as BookingOperation | undefined;
    const alertSnapshot = await tx.get(alert);
    if (!op || op.stage !== 'review' || !op.failureStage || (op.lease && (op.nextRunAt ?? 0) > Date.now())) {
      throw new Error('The booking is not available for review.');
    }
    if (action === 'release') {
      if (op.event || op.attempted || op.failureStage !== 'calendar') throw new Error('A verified or uncertain Calendar effect still owns this booking.');
      tx.update(ref, { stage: 'released', nextRunAt: null, lease: null });
    } else {
      if (op.attempted && (op.failureStage === 'zoom' || op.failureStage === 'draft')) {
        throw new Error('The Zoom or Gmail result is uncertain. Reconcile it with the provider before any new action.');
      }
      tx.update(ref, {
        stage: op.failureStage, nextRunAt: Date.now(), lease: null, failures: 0, failure: '',
        reviewPublished: false, reviewEpoch: (op.reviewEpoch ?? 0) + 1,
        exchangeUntil: Date.now() + EXCHANGE_RETRY_WINDOW_MS,
      });
    }
    if (alertSnapshot.exists) tx.update(alert, { resolved: true });
  });
}

function stageAfterProjection(op: BookingOperation): Stage {
  return op.zoom !== 'none' ? 'zoom' : stageAfterLocation(op);
}

function stageAfterLocation(op: BookingOperation): Stage {
  if (op.meeting) return 'draft';
  return op.swarm ? 'exchange' : 'notice';
}

async function publishBooking(op: BookingOperation, id: string, event: CreatedEvent): Promise<'accepted' | 'dead' | 'pending' | 'unknown'> {
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) throw new Error('Exchange credentials are unavailable');
  const response = await fetch(`${EXCHANGE_URL}/postCommand`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      type: 'BOOKING_CONFIRMED', idempotencyKey: `pm-booking-confirmed-${id}`,
      payload: { ...op.swarm, eventId: event.id, bookedStart: event.start, bookedEnd: event.end },
    }),
  });
  if (!response.ok) throw new Error('Exchange refused the booking callback');
  const result = await response.json() as { status?: string };
  if (result.status === 'accepted') return 'accepted';
  if (result.status === 'dead') return 'dead';
  if (result.status === 'pending') return 'pending';
  return 'unknown';
}

export interface BookingProgress {
  operationId: string;
  event?: CreatedEvent;
  zoomUrl?: string;
  needsReview: boolean;
  followUpPending: boolean;
}

export async function runBookingOperation(
  id: string,
  calendarOnly = false,
  wake?: { stage: Stage; token: string },
): Promise<BookingProgress> {
  const ref = bookingOperationRef(id);
  const lease = randomUUID();
  const claimed = await db.runTransaction(async tx => {
    const op = (await tx.get(ref)).data() as BookingOperation | undefined;
    if (!op) {
      if (wake) return { op, runnable: false };
      throw new Error('Booking operation not found.');
    }
    const wakeMatches = !wake || (op.lease === null && FOLLOW_UP_STAGES.has(op.stage) &&
      op.stage === wake.stage && op.followUpWake === wake.token);
    const now = Date.now();
    if (wake && wakeMatches && op.nextRunAt !== null && op.nextRunAt > now) {
      throw new Error('Booking follow-up is not due yet.');
    }
    const runnable = op.nextRunAt !== null && op.nextRunAt <= now &&
      (!calendarOnly || op.stage === 'calendar') && wakeMatches;
    if (runnable) tx.update(ref, { lease, nextRunAt: now + LEASE_MS, followUpWake: null });
    return { op, runnable };
  });
  const op = claimed.op;
  if (!op) return { operationId: id, needsReview: false, followUpPending: false };
  const progress = (): BookingProgress => ({
    operationId: id, event: op.event, zoomUrl: op.zoomUrl,
    needsReview: op.stage === 'review', followUpPending: !['done', 'review', 'released'].includes(op.stage),
  });
  if (!claimed.runnable) return progress();

  const save = async (patch: Partial<BookingOperation>): Promise<void> => {
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).get('lease') !== lease) throw new Error('Booking operation lease lost');
      tx.update(ref, patch);
    });
    Object.assign(op, patch);
  };
  const advance = (stage: Stage, patch: Partial<BookingOperation> = {}) =>
    save({ stage, attempted: false, failures: 0, failure: '', ...patch });
  const markAttempt = () => save({ attempted: true });
  let defer = false;
  const startedStage = op.stage;
  try {
    switch (op.stage) {
      case 'calendar': {
        const existing = await findCalendarBookingEvent(id);
        if (existing) await advance('projection', { event: existing });
        else if (op.attempted) throw new Error('Calendar insert result is not yet verified');
        else {
          const event = await createCalendarEvent(op.calendar, { id, beforeInsert: markAttempt });
          await advance('projection', { event });
        }
        break;
      }
      case 'projection': {
        const event = op.event!;
        if (op.meeting) await updatePendingMeetingStatus(op.meeting.id, 'booked', event.start);
        if (op.source !== 'swarm') {
          const calendarUrl = event.htmlLink;
          const attendees = op.calendar.attendees ?? [];
          await createCalendarBooking({
            calendarEventId: event.id, title: event.title, start: event.start, end: event.end,
            durationMinutes: duration(event), attendees, calendarUrl, source: op.source,
          });
          const result = { eventTitle: event.title, eventStart: event.start, eventEnd: event.end, attendees, calendarUrl };
          await db.collection('traces').doc(`booking-${id}`).set({
            type: 'calendar_booking', timestamp: admin.firestore.Timestamp.now(), trigger: op.source,
            model: 'operator', modelUsed: 'operator', promptPreview: 'Confirmed calendar booking', prompt: '', rawResponse: '',
            ...result, result, toolCallSequence: ['operator_confirm_booking'], inputTokens: 0, outputTokens: 0, latencyMs: 0,
          } satisfies TraceRecord);
          if (op.source === 'gchat' && op.meeting) {
            await writeSchedulingLesson({
              client: op.meeting.fromEmail.split('@')[1].toLowerCase(), clientEmail: op.meeting.fromEmail,
              requestType: op.meeting.requestType ?? 'general', threadId: op.meeting.threadId,
              decision: 'send_invite', chosenSlots: [event.start],
            }, `booking-${id}`);
          }
        }
        if (op.meeting) await releaseHoldsByMeeting(op.meeting.id);
        await advance(stageAfterProjection(op));
        break;
      }
      case 'zoom': {
        if (op.zoom === 'personal') {
          if (!op.personalZoomUrl) throw new Error('Approved personal room URL is unavailable');
          await advance('location', { zoomUrl: op.personalZoomUrl });
          break;
        }
        if (op.attempted) { await advance('review', { attempted: true, failure: 'Zoom creation outcome is uncertain', failureStage: 'zoom' }); break; }
        const event = op.event!;
        const zoomUrl = await meetingServiceFor(op).createLink({
          event, durationMinutes: duration(event), timeZone: op.calendar.timeZone,
          requestId: `${id}-${op.reviewEpoch ?? 0}-${op.failures}`, beforeCreate: markAttempt,
        });
        await advance('location', { zoomUrl });
        break;
      }
      case 'location': {
        const event = op.event!;
        const zoomUrl = op.zoomUrl!;
        await updateCalendarEventLocation(event.id, zoomUrl, true);
        await updateCalendarBookingZoom(event.id, zoomUrl);
        await advance(stageAfterLocation(op));
        break;
      }
      case 'draft': {
        if (op.attempted) { await advance('review', { attempted: true, failure: 'Gmail draft creation outcome is uncertain', failureStage: 'draft' }); break; }
        const meeting = op.meeting!;
        const email = await fetchEmailByMessageId(meeting.messageId, false).catch(() => null);
        const workAnswered = meeting.hasTicket && await ticketReplyInThread(meeting.threadId).catch(() => false);
        const draft = await createEmailDraft({
          toEmail: meeting.fromEmail, toName: meeting.fromName, subject: meeting.subject,
          emailBody: email?.body?.slice(0, 2000) || meeting.subject, taskName: meeting.subject, taskComments: [],
          threadId: meeting.threadId, messageId: meeting.messageId, meetingStart: op.event!.start,
          meetingZoomUrl: op.zoomUrl, meetingLabel: meetingServiceFor(op).label, hasTicket: meeting.hasTicket && !workAnswered, workHandledSeparately: workAnswered, brandId: meeting.brandId,
          suggestedMode: 'schedule_meeting', forceDraft: true, beforeDelivery: markAttempt,
        });
        if (!draft.draftId || draft.autoSent) throw new Error('Gmail did not return a draft');
        await advance('draft-record', { draft });
        break;
      }
      case 'draft-record': {
        const meeting = op.meeting!;
        const draft = op.draft!;
        const draftRecordId = await saveDraftRecord({
          taskId: meeting.id, taskName: meeting.subject, taskUrl: '', toEmail: meeting.fromEmail, toName: meeting.fromName,
          subject: draft.subject, ...draftDeliveryFields(draft), triggerStatus: 'meeting_booked',
          body: draft.body, threadId: meeting.threadId,
        }, `booking-${id}`);
        await advance('notice');
        await Promise.allSettled([
          import('../skills/pangram-check').then(({ scoreDraftAsync }) =>
            scoreDraftAsync(draftRecordId, draft.subject, draft.body)),
          import('../personas/extractor').then(({ extractPersona }) =>
            extractPersona(meeting.fromEmail, meeting.brandId ?? 'unknown', db)),
        ]);
        break;
      }
      case 'notice': {
        const destination = op.noticeSpace ?? op.chatSpace ?? await getRupertChatSpace();
        if (destination) {
          if (!op.noticeSpace) await save({ noticeSpace: destination });
          const event = op.event!;
          const zoom = op.zoomUrl ? `\n${meetingServiceFor(op).label}: ${op.zoomUrl}` : '';
          await sendProactiveChatMessage(`✅ Booked: ${event.title} — ${fmtDateTime(event.start)}${zoom}`, {
            destination, requestId: id,
          });
        }
        await advance('done');
        break;
      }
      case 'exchange': {
        if (!op.exchangeUntil) await save({ exchangeUntil: Date.now() + EXCHANGE_RETRY_WINDOW_MS });
        const result = await publishBooking(op, id, op.event!);
        if (result === 'accepted') await advance('done');
        else if (result === 'pending' && Date.now() < op.exchangeUntil!) defer = true;
        else throw new Error(result === 'dead' ? 'Exchange did not confirm callback delivery' : 'Exchange callback result is unresolved');
        break;
      }
      case 'review': {
        const alert = db.collection('alerts').doc(`booking-recovery-${id}`);
        await db.runTransaction(async tx => {
          if ((await tx.get(ref)).get('lease') !== lease) throw new Error('Booking review lease lost');
          const existing = await tx.get(alert);
          if (existing.exists && (existing.get('reviewEpoch') ?? 0) === (op.reviewEpoch ?? 0)) return;
          const failureStage = op.failureStage ?? 'calendar';
          const details = {
            type: 'booking_recovery', operationId: id, failureStage, needsReview: true,
            reviewEpoch: op.reviewEpoch ?? 0,
            subject: `Booking needs review: ${op.event?.title ?? op.calendar.title}`,
            from: 'Rupert booking recovery', brand: op.meeting?.brandId ?? 'internal',
            reasoning: `The ${failureStage === 'zoom' && op.meetingService ? 'meeting link' : failureStage} stage needs review. ${op.event ? 'The Calendar event is verified.' : 'The Calendar event is unverified.'} Inspect operation ${id} and the provider before trying again.`,
            resolved: false, dryRun: false, timestamp: admin.firestore.Timestamp.now(),
          };
          if (existing.exists) tx.set(alert, details);
          else tx.create(alert, details);
        });
        await save({ reviewPublished: true, failures: 0 });
        break;
      }
      default: break;
    }
  } catch (err) {
    if (err instanceof GmailDraftRejected || err instanceof MeetingLinkRejected || err instanceof CalendarInsertRejected) {
      await save({ attempted: false });
    }
    const failures = op.failures + 1;
    const exhausted = op.stage === 'exchange' ? Date.now() >= (op.exchangeUntil ?? Infinity) : failures >= MAX_STAGE_FAILURES;
    const needsReview = op.stage === 'review' || exhausted || (op.attempted && (op.stage === 'draft' || op.stage === 'zoom'));
    logger.warn('Booking stage failed', { bookingId: id, stage: op.stage, failures, needsReview });
    if (op.stage === 'review') await save({ failures });
    else await save({
        failures, failureStage: op.stage, ...(needsReview ? { stage: 'review' } : {}),
        failure: err instanceof Error && err.message.startsWith('Exchange') ? err.message : 'Booking stage needs recovery',
      });
  } finally {
    const stop = op.stage === 'done' || op.stage === 'released' || (op.stage === 'review' && op.reviewPublished);
    const enteredReview = startedStage !== 'review' && op.stage === 'review';
    const delayed = !enteredReview && (op.failures > 0 || defer);
    await save({
      lease: null,
      nextRunAt: stop ? null : Date.now() + (delayed ? RETRY_MS : 0),
      followUpWake: !stop && !delayed && FOLLOW_UP_STAGES.has(op.stage) ? randomUUID() : null,
    });
  }
  return progress();
}

function duration(event: CreatedEvent): number {
  return Math.max(1, Math.round((Date.parse(event.end) - Date.parse(event.start)) / 60_000));
}

export async function advanceBookingAfterWrite(id: string, data: FirebaseFirestore.DocumentData | undefined): Promise<void> {
  if (!data || data.lease !== null || !FOLLOW_UP_STAGES.has(data.stage) ||
      typeof data.followUpWake !== 'string' || !data.followUpWake) return;
  await runBookingOperation(id, false, { stage: data.stage, token: data.followUpWake });
}

export async function recoverBookingOperations(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    const due = await collection().where('nextRunAt', '<=', Date.now()).orderBy('nextRunAt').limit(5).get();
    if (due.empty) return;
    await Promise.all(due.docs.map(doc => runBookingOperation(doc.id).catch(() => {
      logger.error('Could not advance booking operation', { bookingId: doc.id });
    })));
  }
}
