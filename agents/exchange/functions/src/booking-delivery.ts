import { createHash, randomUUID } from 'crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { Command } from './types';
import { commandExpireAt } from './retention';

const receiptSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  eventId: z.string().min(1).max(512),
  bookedStart: z.string().datetime({ offset: true }), bookedEnd: z.string().datetime({ offset: true }),
  attendeeEmail: z.union([z.literal(''), z.string().email()]),
}).strict();
export class BookingDeliveryInputError extends Error {}
export const BOOKING_DELIVERY_LEASE_MS = 5 * 60_000;
export type BookingDeliveryClaim =
  | { status: 'claimed'; command: Command; attemptId: string }
  | { status: 'accepted' | 'pending' | 'conflict'; commandId: string };

/** Only BOOKING_CONFIRMED uses this protocol. Its stable key also has immutable contents. */
export async function claimBookingDelivery(key: unknown, input: unknown, runMode: Command['runMode']): Promise<BookingDeliveryClaim> {
  if (typeof key !== 'string' || !key || key.length > 512) throw new BookingDeliveryInputError('Invalid booking delivery key');
  const parsed = receiptSchema.safeParse(input);
  if (!parsed.success) throw new BookingDeliveryInputError('Invalid booking result');
  const payload = parsed.data;
  if (Date.parse(payload.bookedEnd) <= Date.parse(payload.bookedStart)) throw new BookingDeliveryInputError('Invalid booking times');
  const commandId = 'booking-result-' + createHash('sha256').update(key).digest('hex');
  const fingerprint = createHash('sha256').update(JSON.stringify([runMode, payload])).digest('hex');
  const attemptId = randomUUID();
  const ref = getFirestore().collection('commands').doc(commandId);
  return getFirestore().runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const previous = snapshot.data();
    if (previous) {
      if (previous.bookingFingerprint !== fingerprint) return { status: 'conflict', commandId };
      if (previous.status === 'done') return { status: 'accepted', commandId };
      if (previous.bookingLeaseUntilMs > Date.now()) return { status: 'pending', commandId };
    }
    const command: Command = {
      commandId, idempotencyKey: key, agentId: 'rupert-pm', type: 'BOOKING_CONFIRMED', payload,
      status: 'processing', runMode, createdAt: previous?.createdAt ?? new Date().toISOString(),
    };
    tx.set(ref, { ...command, expireAt: commandExpireAt(command), bookingFingerprint: fingerprint, bookingAttemptId: attemptId, bookingLeaseUntilMs: Date.now() + BOOKING_DELIVERY_LEASE_MS });
    return { status: 'claimed', command, attemptId };
  });
}

/** A delayed attempt cannot overwrite a newer worker's receipt. */
export async function updateBookingDelivery(commandId: string, attemptId: string, patch: Record<string, unknown>): Promise<void> {
  const db = getFirestore(); const ref = db.collection('commands').doc(commandId);
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.bookingAttemptId !== attemptId) throw new Error('Booking delivery ownership lost');
    tx.update(ref, { ...patch, ...(patch.status === 'done' || patch.status === 'dead' ? { bookingLeaseUntilMs: 0 } : {}) });
  });
}
