import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
const bookingFields = {
  requestId: id,
  attendeeEmail: z.union([z.literal(''), z.string().email().max(254)]),
  attendeeName: z.string().max(300).optional(),
  durationMinutes: z.number().int().min(1).max(1440),
  title: z.string().max(500).optional(),
  context: z.string().max(4000).optional(),
};

export const SchedulingRequestSchema = z.object({
  ...bookingFields,
  windowStart: date,
  windowEnd: date,
  requestedTime: z.string().max(100).optional(),
}).refine(value => {
  const days = (Date.parse(value.windowEnd) - Date.parse(value.windowStart)) / 86_400_000;
  return days >= 0 && days <= 30;
});

export const BookingConfirmSchema = z.object({
  ...bookingFields,
  slotId: id,
  slotStart: z.string().datetime({ offset: true }),
  slotEnd: z.string().datetime({ offset: true }),
}).refine(value => Date.parse(value.slotEnd) - Date.parse(value.slotStart) === value.durationMinutes * 60_000);

export const TicketCreateSchema = z.object({
  requestId: id,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(20000).optional(),
  listKey: z.string().min(1).max(200).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  tags: z.array(z.string().min(1).max(100)).max(50).optional(),
});

export class SchedulingRejected extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function parseSchedulingPayload<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SchedulingRejected('Invalid scheduling or ticket payload');
  return result.data;
}

export type SchedulingRequest = z.infer<typeof SchedulingRequestSchema>;
export type BookingConfirm = z.infer<typeof BookingConfirmSchema>;
