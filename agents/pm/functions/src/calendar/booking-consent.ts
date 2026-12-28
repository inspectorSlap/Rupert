import { zoneAt } from '../platform/local-time';
import { randomUUID } from 'node:crypto';
import { db } from '../firestore/admin';
import { type PendingMeetingDoc } from '../firestore/db';
import { savedMeetingService } from '../conference/services';
import { MEETING_TTL_DAYS } from '../utils/constants';
import { bookingId, bookingOperationRef, createApprovedBooking, requireSameBooking, runBookingOperation, type BookingDetails, type BookingMeeting, type BookingProgress } from './booking-operations';
import { zone } from '../profile/settings';

export interface BookingConversation { source: 'gchat' | 'dashboard'; actor: string; conversation: string }
export interface BookingTurn { scopeId: string; turnId: string; chatSpace?: string }
interface Preview {
  details: BookingDetails;
  expiresAtMs: number;
  state: 'pending' | 'superseded' | 'approved';
  meetingKey?: string;
}
const PREVIEW_TTL_MS = 4 * 60_000;
const scopes = () => db.collection('bookingConversationState');
const previews = () => db.collection('bookingPreviews');
const meetings = () => db.collection('pendingMeetings');
const scopeId = (scope: BookingConversation) => bookingId(scope.source, JSON.stringify([scope.actor, scope.conversation]));

const APPROVAL = [
  'yes', 'yep', 'yeah', 'yup', 'ok', 'okay', 'sure', 'confirm', 'confirmed', 'correct', 'perfect', 'proceed', 'done', 'absolutely',
  'go ahead', 'go for it', 'do it', 'please do', 'sounds good', 'looks good', 'that works', 'works for me', "that'?s right",
  '(?:book|create|send|schedule) (?:it|that|the (?:meeting|call|event|invite))',
].join('|');
const COURTESY = 'please|thanks|thank you|and|then|now|great';
const PLAIN_APPROVAL = new RegExp(`^(?:(?:${COURTESY}) )*(?:${APPROVAL})(?: (?:${APPROVAL}|${COURTESY}))*$`);

/** "Yes", "Yes please", "ok, go ahead, thanks": approval and courtesy, nothing else. Any other word (a new time,
 *  a condition, a question) makes it a different message, which supersedes the preview instead. */
export function isPlainApproval(text: string): boolean {
  if (text.includes('?')) return false;
  return PLAIN_APPROVAL.test(text.toLowerCase().replace(/[’‘]/g, "'").replace(/[\s.,!;–—-]+/g, ' ').trim());
}

function requireMeetingId(id: string): void {
  if (!id || id.length > 200 || /[^a-z0-9_-]/i.test(id)) throw new Error('Invalid pending meeting ID.');
}

export function isBookableMeeting(meeting: PendingMeetingDoc | undefined, includeSuperseded = false): meeting is PendingMeetingDoc {
  return !!meeting && (['pending', 'conflict', 'held'].includes(meeting.status) ||
    (includeSuperseded && meeting.status === 'superseded')) &&
    typeof meeting.createdAt?.toMillis === 'function' &&
    meeting.createdAt.toMillis() >= Date.now() - MEETING_TTL_DAYS * 86_400_000;
}

export function bookingMeetingDetails(id: string, meeting: PendingMeetingDoc): BookingMeeting {
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(meeting.fromEmail)) throw new Error('The pending meeting has no valid attendee address.');
  return {
    id, fromEmail: meeting.fromEmail, fromName: meeting.fromName, subject: meeting.subject,
    messageId: meeting.messageId, threadId: meeting.threadId, hasTicket: !!meeting.ticketTaskUrl,
    ...(meeting.brandId ? { brandId: meeting.brandId } : {}),
    ...(meeting.requestType ? { requestType: meeting.requestType } : {}),
  };
}

function meetingKey(id: string, meeting: PendingMeetingDoc): string {
  return bookingId('meeting-facts', JSON.stringify(bookingMeetingDetails(id, meeting)));
}

export async function beginBookingTurn(scope: BookingConversation): Promise<BookingTurn> {
  const turn: BookingTurn = {
    scopeId: scopeId(scope), turnId: randomUUID(),
    ...(scope.source === 'gchat' ? { chatSpace: scope.conversation.split('/threads/')[0] } : {}),
  };
  const scopeRef = scopes().doc(turn.scopeId);
  await db.runTransaction(async tx => {
    const prior = (await tx.get(scopeRef)).get('previewId') as string | null | undefined;
    if (prior) {
      const ref = previews().doc(prior);
      if ((await tx.get(ref)).get('state') === 'pending') tx.update(ref, { state: 'superseded' });
    }
    tx.set(scopeRef, { turnId: turn.turnId, previewId: null });
  });
  return turn;
}

export async function saveChatBookingPreview(
  turn: BookingTurn, details: BookingDetails, originalMeeting?: PendingMeetingDoc,
): Promise<string> {
  const id = randomUUID();
  const preview: Preview = {
    details: JSON.parse(JSON.stringify({ ...details, chatSpace: turn.chatSpace })) as BookingDetails,
    expiresAtMs: Date.now() + PREVIEW_TTL_MS,
    state: 'pending',
    ...(details.meeting && originalMeeting ? { meetingKey: meetingKey(details.meeting.id, originalMeeting) } : {}),
  };
  const scopeRef = scopes().doc(turn.scopeId);
  await db.runTransaction(async tx => {
    const scope = await tx.get(scopeRef);
    if (scope.get('turnId') !== turn.turnId || scope.get('previewId')) {
      throw new Error('This booking preview was superseded by another message.');
    }
    tx.create(previews().doc(id), preview);
    tx.update(scopeRef, { previewId: id });
  });
  return id;
}

/** `repeat: false` ignores a preview that is already approved, for a "yes" that answers something newer. */
export async function confirmChatBooking(
  scope: BookingConversation, explicitId?: string, { repeat = true }: { repeat?: boolean } = {},
): Promise<BookingProgress | null> {
  const operationId = await db.runTransaction(async tx => {
    const state = await tx.get(scopes().doc(scopeId(scope)));
    const previewId = state.get('previewId') as string | null | undefined;
    if (!previewId || (explicitId && explicitId !== previewId)) return null;
    const previewRef = previews().doc(previewId);
    const preview = (await tx.get(previewRef)).data() as Preview | undefined;
    if (!preview) return null;
    const id = preview.details.meeting ? bookingId('pending-meeting', preview.details.meeting.id) : bookingId('chat-preview', previewId);
    const op = bookingOperationRef(id);
    const existing = await tx.get(op);
    const released = existing.get('stage') === 'released';
    if (existing.exists && !released) {
      if (!repeat) return null;
      requireSameBooking(existing, previewId);
      return id;
    }
    if (preview.state !== 'pending' || preview.expiresAtMs <= Date.now()) return null;
    if (preview.details.meeting) {
      const meetingId = preview.details.meeting.id;
      const stored = (await tx.get(meetings().doc(meetingId))).data() as PendingMeetingDoc | undefined;
      if (!isBookableMeeting(stored) || preview.meetingKey !== meetingKey(meetingId, stored)) {
        throw new Error('The meeting request has changed or is no longer active. Request a new preview.');
      }
    }
    createApprovedBooking(tx, op, previewId, preview.details, released ? existing : undefined);
    tx.update(previewRef, { state: 'approved' });
    return id;
  });
  return operationId ? runBookingOperation(operationId, true) : null;
}

export async function approveDashboardBooking(
  id: string, slotIndex: number, slotStart: string, slotEnd: string,
): Promise<BookingProgress> {
  requireMeetingId(id);
  if (!Number.isInteger(slotIndex) || slotIndex < 1 || typeof slotStart !== 'string' || typeof slotEnd !== 'string') {
    throw new Error('The displayed slot is required. Refresh the dashboard and select it again.');
  }
  const approvalKey = bookingId('dashboard-slot', JSON.stringify([id, slotIndex, slotStart, slotEnd]));
  const operationId = bookingId('pending-meeting', id);
  const op = bookingOperationRef(operationId);
  await db.runTransaction(async tx => {
    const existing = await tx.get(op);
    const released = existing.get('stage') === 'released';
    if (existing.exists && !released) {
      requireSameBooking(existing, approvalKey);
      return;
    }
    const meeting = (await tx.get(meetings().doc(id))).data() as PendingMeetingDoc | undefined;
    if (!isBookableMeeting(meeting, true)) throw new Error('This meeting request is no longer active.');
    const slot = meeting.proposedSlots?.[slotIndex - 1];
    if (!slot || slot.start !== slotStart || slot.end !== slotEnd || !(Date.parse(slotEnd) > Date.parse(slotStart))) {
      throw new Error('The displayed slot has changed. Refresh the dashboard and select it again.');
    }
    const snapshot = bookingMeetingDetails(id, meeting);
    createApprovedBooking(tx, op, approvalKey, {
      source: 'dashboard', meeting: snapshot, zoom: 'meeting', ...savedMeetingService(),
      calendar: { title: meeting.subject, startTime: slot.start, endTime: slot.end, timeZone: zoneAt(slot.start, zone), attendees: [meeting.fromEmail] },
    }, released ? existing : undefined);
  });
  return runBookingOperation(operationId, true);
}
