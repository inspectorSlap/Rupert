import { settings } from '../profile/settings';
import { acceptBookingResult } from './booking-result';
import { exchangeApiKey } from '../exchange/key';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { SWARM_EXCHANGE_URL } from '../utils/constants';
import { sendBookingConfirmPush, sendCarBookingConfirmPush } from '../comms/push';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';

import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';

export interface SchedulingSlot {
  slotId:  string;
  start:   string;
  end:     string;
  label:   string;
  score:   number;
}

export type PendingBookingStatus =
  | 'awaiting_options'
  | 'pending_confirmation'
  | 'confirmed'
  | 'booked'
  | 'aborted';

export interface PendingBookingDoc {
  requestId:        string;
  status:           PendingBookingStatus;
  attendeeEmail:    string;
  attendeeName?:    string;
  durationMinutes:  number;
  windowStart:      string;
  windowEnd:        string;
  title?:            string;
  requestedTime?:    string;
  context?:          string;
  slots?:            SchedulingSlot[];
  selectedSlotId?:   string;
  selectedSlotLabel?: string;
  selectedStart?:    string;
  selectedEnd?:      string;
  hopCount:         number;
  eventId?:         string;

  pmRefusal?:       string;

  pmNeedsReview?:   boolean;

  resultDelivery?:  string;
  resultAttempt?:   string;
  resultLeaseUntilMs?: number;
  expiresAt:        admin.firestore.Timestamp;
  createdAt:        admin.firestore.Timestamp;
}

const BOOKING_TTL_MINUTES = 10;
const REQUEST_TTL_MINUTES = 30;
const MAX_HOPS            = 5;

export async function requestAvailability(params: {
  attendeeEmail:   string;
  attendeeName?:   string;
  durationMinutes: number;
  windowStart:     string;
  windowEnd:       string;
  title?:          string;
  requestedTime?:  string;
  context?:        string;
}): Promise<{ requestId: string; refused?: string }> {
  const requestId = db.collection(COL.pendingBookings).doc().id;

  await db.collection(COL.pendingBookings).doc(requestId).set({
    requestId,
    status:   'awaiting_options',
    ...params,
    hopCount:  0,
    expiresAt: admin.firestore.Timestamp.fromDate(
      new Date(Date.now() + REQUEST_TTL_MINUTES * 60_000)
    ),
    createdAt: admin.firestore.Timestamp.now(),
  } satisfies PendingBookingDoc);

  const apiKey = await exchangeApiKey().catch(() => '');
  const res = await fetch(`${SWARM_EXCHANGE_URL}/postCommand`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
    body:    JSON.stringify({
      type:           'SCHEDULING_REQUEST',
      idempotencyKey: `sched-req-${requestId}`,
      payload:        { requestId, ...params },
    }),
  });

  const outcome = confirmOutcome(res.ok, await res.json().catch(() => null));
  if (outcome.kind === 'accepted') {
    logger.info('requestAvailability: SCHEDULING_REQUEST posted', { requestId, ...params });
    return { requestId };
  }
  const reason = outcome.kind === 'refused' ? outcome.reason : 'could not reach PM through the Exchange';
  await db.collection(COL.pendingBookings).doc(requestId).update({ status: 'aborted', pmRefusal: reason });
  logger.error('requestAvailability: SCHEDULING_REQUEST not taken', { requestId, status: res.status, reason });
  return { requestId, refused: reason };
}

export async function handleSchedulingOptions(data: {
  requestId: string;
  title?:    string;
  slots:     SchedulingSlot[];
  expiresAtMs?: unknown;
}): Promise<void> {
  const { requestId, slots } = data;
  const docRef = db.collection(COL.pendingBookings).doc(requestId);
  const doc    = await docRef.get();

  if (!doc.exists) {
    logger.warn('handleSchedulingOptions: unknown requestId', { requestId }); return;
  }

  const booking = doc.data() as PendingBookingDoc;
  if (booking.status !== 'awaiting_options') {
    logger.warn('handleSchedulingOptions: wrong status', { requestId, status: booking.status }); return;
  }
  if (booking.hopCount >= MAX_HOPS) {
    await docRef.update({ status: 'aborted' });
    logger.warn('handleSchedulingOptions: max hops reached, aborting', { requestId }); return;
  }
  if (booking.expiresAt.toMillis() < Date.now()) {
    await docRef.update({ status: 'aborted' });
    logger.warn('handleSchedulingOptions: request expired', { requestId }); return;
  }

  const now = Date.now();
  let confirmationDeadline = now + BOOKING_TTL_MINUTES * 60_000;
  if (Object.prototype.hasOwnProperty.call(data, 'expiresAtMs')) {
    const pmDeadline = data.expiresAtMs;
    if (typeof pmDeadline !== 'number' || !Number.isSafeInteger(pmDeadline) || pmDeadline <= now) {
      logger.warn('handleSchedulingOptions: invalid or expired PM proposal deadline', { requestId }); return;
    }
    confirmationDeadline = Math.min(confirmationDeadline, pmDeadline);
  }

  const best = slots.slice().sort((a, b) => b.score - a.score)[0];

  logger.info('handleSchedulingOptions: slots received', {
    requestId,
    windowStart:   booking.windowStart,
    windowEnd:     booking.windowEnd,
    slotsReceived: slots.map(s => ({ slotId: s.slotId, start: s.start, label: s.label, score: s.score })),
    selectedSlot:  { slotId: best.slotId, start: best.start, label: best.label, score: best.score },
  });

  await docRef.update({
    status:            'pending_confirmation',
    slots,
    selectedSlotId:    best.slotId,
    selectedSlotLabel: best.label,
    selectedStart:     best.start,
    selectedEnd:       best.end,
    hopCount:          booking.hopCount + 1,
    expiresAt:         admin.firestore.Timestamp.fromMillis(confirmationDeadline),
    ...(data.title !== undefined ? { title: data.title } : {}),
  });

  const attendeeName = booking.attendeeName ?? booking.attendeeEmail;

  const pushTitle = data.title ?? booking.title ?? booking.context;

  const locationStatus = (await SignalReader.current('location').catch(() => null))?.value.device?.status as string | undefined;
  const isInTransit = locationStatus === 'in_transit';
  if (confirmationDeadline <= Date.now()) return;

  if (isInTransit) {
    await sendCarBookingConfirmPush({
      requestId,
      slotLabel:    best.label,
      attendeeName,
      title:        pushTitle,
    });
    logger.info(`handleSchedulingOptions: ${settings.operatorName} is in_transit — sent car_booking_confirm`, { requestId });
  } else {
    await sendBookingConfirmPush({
      requestId,
      slotLabel:    best.label,
      attendeeName,
      title:        pushTitle,
    });
  }

  logger.info('handleSchedulingOptions: push sent — awaiting confirmation', {
    requestId,
    slotLabel:    best.label,
    slotStart:    best.start,
    attendeeName,
  });
}

export async function confirmBooking(requestId: string): Promise<{ ok: boolean; error?: string; needsReview?: boolean }> {
  const docRef = db.collection(COL.pendingBookings).doc(requestId);
  const claim = await db.runTransaction(async tx => {
    const doc = await tx.get(docRef);
    if (!doc.exists) return { ok: false as const, error: 'Not found' };
    const booking = doc.data() as PendingBookingDoc;
    if (booking.status !== 'pending_confirmation') return { ok: false as const, error: `Wrong status: ${booking.status}` };
    if (booking.expiresAt.toMillis() <= Date.now()) {
      tx.update(docRef, { status: 'aborted' });
      return { ok: false as const, error: 'Confirmation window expired' };
    }
    tx.update(docRef, { status: 'confirmed' });
    return { ok: true as const, booking };
  });
  if (!claim.ok) return { ok: false, error: claim.error };
  const booking = claim.booking;

  logger.info('confirmBooking: user confirmed slot', {
    requestId,
    windowStart:    booking.windowStart,
    windowEnd:      booking.windowEnd,
    selectedSlotId: booking.selectedSlotId,
    selectedStart:  booking.selectedStart,
    selectedEnd:    booking.selectedEnd,
    attendeeEmail:  booking.attendeeEmail || '(personal block)',
    context:        booking.context,
  });

  const apiKey = await exchangeApiKey().catch(() => '');
  const res = await fetch(`${SWARM_EXCHANGE_URL}/postCommand`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
    body:    JSON.stringify({
      type:           'BOOKING_CONFIRM',
      idempotencyKey: `booking-confirm-${requestId}-${booking.selectedSlotId}`,
      payload: {
        requestId,
        slotId:          booking.selectedSlotId,
        slotStart:       booking.selectedStart,
        slotEnd:         booking.selectedEnd,
        attendeeEmail:   booking.attendeeEmail,
        attendeeName:    booking.attendeeName,
        durationMinutes: booking.durationMinutes,
        title:           booking.title,
        context:         booking.context,
      },
    }),
  });

  const outcome = confirmOutcome(res.ok, await res.json().catch(() => null));
  if (outcome.kind === 'unsent') {
    await docRef.update({ status: 'pending_confirmation' });
    logger.error('confirmBooking: Exchange POST failed', { requestId, status: res.status });
    return { ok: false, error: 'Could not reach PM through the Exchange. Nothing was booked; try again.' };
  }
  if (outcome.kind === 'refused') {
    await docRef.update({ status: 'aborted', pmRefusal: outcome.reason });
    logger.warn('confirmBooking: PM refused the booking', { requestId, reason: outcome.reason });
    return { ok: false, error: `PM did not book it: ${outcome.reason}` };
  }
  if (outcome.needsReview) await docRef.update({ pmNeedsReview: true });

  logger.info('confirmBooking: BOOKING_CONFIRM accepted by PM', {
    requestId,
    slotStart: booking.selectedStart,
    slotEnd:   booking.selectedEnd,
    booked:    outcome.booked,
    needsReview: outcome.needsReview,
  });
  return outcome.needsReview
    ? { ok: true, needsReview: true, error: 'PM took the booking but parked it for review; it is not on the calendar yet.' }
    : { ok: true };
}

export function confirmOutcome(httpOk: boolean, body: any):
  | { kind: 'unsent' }
  | { kind: 'refused'; reason: string }
  | { kind: 'accepted'; booked: boolean; needsReview: boolean } {
  if (!httpOk || !body || typeof body !== 'object') return { kind: 'unsent' };
  if (body.status === 'dead') return { kind: 'refused', reason: String(body.error ?? 'refused').slice(0, 300) };
  if (body.status === 'duplicate') return { kind: 'accepted', booked: false, needsReview: false };
  if (body.status !== 'accepted') return { kind: 'unsent' };
  const reply = body.reply && typeof body.reply === 'object' ? body.reply : {};
  return { kind: 'accepted', booked: reply.booked === true, needsReview: reply.needsReview === true };
}

export async function handleBookingConfirmed(data: {
  requestId:     string;
  bookedStart:   string;
  bookedEnd:     string;
  eventId:       string;
  attendeeEmail: string;
}): Promise<void> {
  const receipt = await acceptBookingResult(data);
  if (!receipt.notify) return;
  const booking = receipt.booking as PendingBookingDoc;

  const formattedTime = new Date(data.bookedStart).toLocaleString('en-US', {
    timeZone: settings.static.timezone,
    weekday:  'short',
    month:    'short',
    day:      'numeric',
    hour:     'numeric',
    minute:   '2-digit',
  });

  const attendeeName = data.attendeeEmail || booking.attendeeName || booking.attendeeEmail;

  try {
    await deliver({
      madeBy: CODE,
      source: 'scheduling',
      cardKey: `booking:${data.requestId}:${data.eventId}`,
      title: 'Meeting Booked',
      body: `Meeting booked: ${attendeeName} — ${formattedTime} ${settings.timeZoneLabel}`,
    });
    await receipt.finish(true);
  } catch (error) {
    await receipt.finish(false).catch(() => {});
    throw error;
  }

  logger.info('handleBookingConfirmed', { requestId: data.requestId, bookedStart: data.bookedStart });
}

export const ABORTABLE: readonly PendingBookingStatus[] = ['awaiting_options', 'pending_confirmation'];

export async function abortBooking(requestId: string): Promise<{ ok: boolean; error?: string }> {
  const ref = db.collection(COL.pendingBookings).doc(requestId);
  const result = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, error: 'Not found' };
    const status = snap.get('status') as PendingBookingStatus;
    if (status === 'aborted') return { ok: true };
    if (!ABORTABLE.includes(status)) {
      return { ok: false, error: status === 'booked' ? 'Already booked: cancel it on the calendar.' : 'Already confirmed: PM is booking it.' };
    }
    tx.update(ref, { status: 'aborted' });
    return { ok: true };
  });
  logger.info('abortBooking', { requestId, ...result });
  return result;
}

export interface TicketCreateResult {
  requestId: string;
  taskUrl:   string | null;
  taskId:    string | null;
  title:     string;
}

export async function requestTicketCreate(params: {
  title:        string;
  description?: string;
  listKey?:     string;
  priority?:    number;
  tags?:        string[];
}): Promise<TicketCreateResult> {
  const requestId = db.collection(COL.pendingBookings).doc().id;

  await db.collection(COL.pendingTickets).doc(requestId).set({
    requestId,
    status:    'pending',
    title:     params.title,
    createdAt: admin.firestore.Timestamp.now(),
  });

  const apiKey = await exchangeApiKey().catch(() => '');
  const res = await fetch(`${SWARM_EXCHANGE_URL}/postCommand`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
    body:    JSON.stringify({
      type:           'TICKET_CREATE',
      idempotencyKey: `ticket-create-${requestId}`,
      payload:        { requestId, ...params },
    }),
  });

  if (!res.ok) {
    logger.error('requestTicketCreate: Exchange POST failed', { status: res.status });
    return { requestId, taskUrl: null, taskId: null, title: params.title };
  }

  logger.info('requestTicketCreate: TICKET_CREATE posted', { requestId, ...params });

  const docRef = db.collection(COL.pendingTickets).doc(requestId);
  for (let i = 0; i < 18; i++) {
    await new Promise(r => setTimeout(r, 500));
    const snap = await docRef.get();
    const data = snap.data();
    if (data?.status === 'created') {
      logger.info('requestTicketCreate: result received', { requestId, taskUrl: data.taskUrl });
      return {
        requestId,
        taskUrl: data.taskUrl  as string,
        taskId:  data.taskId   as string,
        title:   params.title,
      };
    }
  }

  logger.warn('requestTicketCreate: timed out waiting for TICKET_CREATED', { requestId });
  return { requestId, taskUrl: null, taskId: null, title: params.title };
}

export async function getPendingBookings(): Promise<(PendingBookingDoc & { id: string })[]> {
  const snap = await db.collection(COL.pendingBookings)
    .where('status', 'in', ['awaiting_options', 'pending_confirmation'])
    .orderBy('createdAt', 'desc')
    .limit(10)
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as PendingBookingDoc & { id: string }));
}
