import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../firestore/admin';
import { cardDocId } from '../comms/deliver';
import { COL } from '../firestore/collections';

const resultSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), eventId: z.string().min(1).max(512),
  bookedStart: z.string().datetime({ offset: true }), bookedEnd: z.string().datetime({ offset: true }),
  attendeeEmail: z.union([z.literal(''), z.string().email()]),
});

export async function acceptBookingResult(input: unknown) {
  const data = resultSchema.parse(input);
  const ref = db.collection(COL.pendingBookings).doc(data.requestId);
  const attempt = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref); const booking = snapshot.data();
    if (!booking || !['confirmed', 'booked'].includes(booking.status)
      || Date.parse(booking.selectedStart) !== Date.parse(data.bookedStart)
      || Date.parse(booking.selectedEnd) !== Date.parse(data.bookedEnd)
      || booking.attendeeEmail !== data.attendeeEmail
      || (booking.eventId && booking.eventId !== data.eventId)) throw new Error('Booking result does not match its approved request');
    if (booking.resultDelivery === 'done') return { notify: false, booking };
    const card = await tx.get(db.collection(COL.feed).doc(cardDocId(`booking:${data.requestId}:${data.eventId}`)));
    if (card.exists) {
      tx.update(ref, { status: 'booked', eventId: data.eventId, resultDelivery: 'done', resultLeaseUntilMs: 0 });
      return { notify: false, booking };
    }
    if (booking.resultLeaseUntilMs > Date.now()) throw new Error('Booking result delivery is in progress');
    tx.update(ref, { status: 'booked', eventId: data.eventId, resultDelivery: 'pending', resultAttempt: attempt, resultLeaseUntilMs: Date.now() + 5 * 60_000 });
    return { notify: true, booking };
  });
  return {
    ...claim, data,
    finish: async (done: boolean) => db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.resultAttempt !== attempt) throw new Error('Booking result delivery ownership lost');
      tx.update(ref, { resultDelivery: done ? 'done' : 'pending', resultLeaseUntilMs: 0 });
    }),
  };
}
