import { Timestamp } from 'firebase-admin/firestore';

/**
 * Retention: the Exchange's Firestore must not grow without limit.
 *
 * Every document the exchange writes to a collection that grows carries `expireAt`, set at its write. A Firestore
 * TTL policy on that field, one per collection group, declared in `firestore.indexes.json` (`fieldOverrides`, `ttl`)
 * and deployed with the functions, deletes each document after its time. Nothing in the exchange deletes on a
 * schedule. The bound holds whatever the code does next, and there is no job to fail silently.
 *
 * Before this, `dailySummarizer` was to move settled commands to `archive/commands/items`. Its query needed a
 * composite index that never existed, so it failed every night and `commands` reached 37,342 documents. Even when
 * it ran, it only moved them within the same Firestore.
 */
export const EXPIRE_FIELD = 'expireAt';

const DAY = 86_400_000;

export const RETENTION = {
  /** A settled command (`done` / `dead`) is kept for the idempotency window: a sender's retry with the same key
   *  within it is answered `duplicate` (the cutoff the archive used). */
  commandSettled: 7 * DAY,
  /** A command a crash or timeout left `pending` / `processing` (nothing settles it). */
  commandUnsettled: 30 * DAY,
  /** A booking receipt keeps its fixed command id and fingerprint while a retry could still arrive: until well after
   *  the meeting it booked. */
  bookingAfterEnd: 30 * DAY,
  deadLetter: 30 * DAY,
  /** From an alert's last occurrence: a recurring one stays while it recurs. */
  alert: 30 * DAY,
  sealedAudit: 90 * DAY,
  /** The per-day put counter (`sealedRate/{kind__from__day}`) is read only on its own day. */
  sealedRate: 2 * DAY,
  /** A lead signal: a day past the `expiresAt` Life dismisses it at. */
  signalAfterExpiry: 1 * DAY,
} as const;

/** When a command expires, in ms. Pure. */
export function commandExpiryMs(
  c: { status: string; createdAt: string; processedAt?: string; type?: string; payload?: unknown },
  nowMs: number,
): number {
  const settled = c.status === 'done' || c.status === 'dead';
  const from = settled ? Date.parse(c.processedAt ?? '') || nowMs : Date.parse(c.createdAt) || nowMs;
  const base = from + (settled ? RETENTION.commandSettled : RETENTION.commandUnsettled);
  if (c.type !== 'BOOKING_CONFIRMED') return base;
  const end = Date.parse(String((c.payload as { bookedEnd?: unknown } | undefined)?.bookedEnd ?? ''));
  return Number.isFinite(end) ? Math.max(base, end + RETENTION.bookingAfterEnd) : base;
}

/** `expireAt` for a document kept `keepMs` past `fromMs`. */
export function expireAfter(fromMs: number, keepMs: number): Timestamp {
  return Timestamp.fromMillis(fromMs + keepMs);
}

/** `expireAt` for a command. */
export function commandExpireAt(c: Parameters<typeof commandExpiryMs>[0], nowMs = Date.now()): Timestamp {
  return Timestamp.fromMillis(commandExpiryMs(c, nowMs));
}

/** The collection groups that carry `expireAt` and have a TTL policy (firestore.indexes.json). */
export const TTL_COLLECTIONS = ['pmReceipts', 'commands', 'deadLetters', 'exchangeAlerts', 'signals', 'sealedAudit', 'sealedRate'] as const;
