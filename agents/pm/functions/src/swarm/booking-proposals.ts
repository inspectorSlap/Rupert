import { db } from '../firestore/admin';
import { isDeepStrictEqual } from 'node:util';
import { BookingConfirm, SchedulingRequest, SchedulingRejected } from './scheduling-contract';

export const PROPOSAL_TTL_MS = 10 * 60_000;
type Slot = { slotId: string; start: string; end: string; label: string; score: number };
interface Options { requestId: string; title?: string; slots: Slot[]; expiresAtMs: number }
type Proposal = {
  bookingVersion: 1;
  request: SchedulingRequest;
  slots: Slot[];
  expiresAtMs: number;
};

export async function readBookingOptions(request: SchedulingRequest): Promise<Options | null> {
  const snapshot = await db.collection('swarmBookingProposals').doc(request.requestId).get();
  if (!snapshot.exists) return null;
  const proposal = snapshot.data() as Proposal;
  if (proposal.bookingVersion !== 1 || !(proposal.expiresAtMs > Date.now()) ||
      !proposal.slots.every(slot => typeof slot.label === 'string' && Number.isFinite(slot.score)) ||
      !isDeepStrictEqual(proposal.request, JSON.parse(JSON.stringify(request)))) {
    throw new SchedulingRejected('The scheduling request already has a different or expired proposal', 409);
  }
  return { requestId: request.requestId, title: proposal.request.title, slots: proposal.slots, expiresAtMs: proposal.expiresAtMs };
}

export async function saveBookingProposal(request: SchedulingRequest, slots: Slot[]): Promise<Options> {
  const proposal: Proposal = {
    bookingVersion: 1,
    request: JSON.parse(JSON.stringify(request)) as SchedulingRequest,
    slots,
    expiresAtMs: Date.now() + PROPOSAL_TTL_MS,
  };
  try {
    await db.collection('swarmBookingProposals').doc(request.requestId).create(proposal);
    return { requestId: request.requestId, title: request.title, slots, expiresAtMs: proposal.expiresAtMs };
  } catch (err: unknown) {
    if ((err as { code?: number }).code === 6) {
      const existing = await readBookingOptions(request);
      if (existing) return existing;
    }
    throw err;
  }
}

export async function requireBookingProposal(confirmation: BookingConfirm, tx: FirebaseFirestore.Transaction): Promise<void> {
  const snapshot = await tx.get(db.collection('swarmBookingProposals').doc(confirmation.requestId));
  const proposal = snapshot.data() as Proposal | undefined;
  if (!proposal || proposal.bookingVersion !== 1 || !Number.isFinite(proposal.expiresAtMs) || proposal.expiresAtMs <= Date.now()) {
    throw new SchedulingRejected('Booking proposal missing or expired', 409);
  }
  const slot = proposal.slots.find(candidate => candidate.slotId === confirmation.slotId);
  const fields = ['requestId', 'attendeeEmail', 'attendeeName', 'durationMinutes', 'title', 'context'] as const;
  if (!slot || slot.start !== confirmation.slotStart || slot.end !== confirmation.slotEnd
    || fields.some(field => proposal.request[field] !== confirmation[field])) {
    throw new SchedulingRejected('Booking confirmation does not match its proposal', 409);
  }
}
