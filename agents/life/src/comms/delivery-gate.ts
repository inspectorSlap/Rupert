import { db, admin } from '../firestore/admin';
import { flush } from '../platform/flush-context';
import * as logger from 'firebase-functions/logger';

import { COL } from '../firestore/collections';
export type Subject =
  | 'solar' | 'weather' | 'sleep' | 'hrv' | 'body' | 'steps' | 'location' | null;

const SUBJECT_KEYWORDS: Array<[Exclude<Subject, null>, string[]]> = [
  ['solar',    ['solar', 'geomagnetic', 'aurora', 'kp ', 'kp=', 'kp>', 'kp of', ' bz', 'solar wind']],
  ['weather',  ['flood', 'rain', 'weather', 'precip', 'thunder', 'storm', 'snow', 'uv index', 'heat advisory', 'humidity', 'wind chill', 'temperature']],
  ['hrv',      ['hrv', 'heart rate variability', 'recovery', 'readiness']],
  ['sleep',    ['sleep', 'slept', 'bedtime', 'rem ', 'deep sleep', 'sleep score']],
  ['body',     ['weight', 'body fat', 'body composition', 'lean mass', ' lb ', 'lbs']],
  ['steps',    ['steps', 'step count', 'sedentary', 'movement goal']],
  ['location', ['stop at', 'min stop', 'arrived', 'left ', 'away from home', 'home —', 'location']],
];

function headline(text: string): string {
  const t = (text || '').toLowerCase();
  const i = t.indexOf(': ');
  return (i > 0 && i <= 72) ? t.slice(0, i) : t.slice(0, 48);
}

export function subjectOf(text: string): Subject {
  const h = headline(text);
  for (const [subject, kws] of SUBJECT_KEYWORDS) {
    if (kws.some(k => h.includes(k))) return subject;
  }
  return null;
}

export interface GateState { cooldownUntilMs?: number }
export interface GateDecision { deliver: boolean; nextCooldownUntilMs: number }

export function decideDelivery(prev: GateState | undefined, nowMs: number, cooldownMs: number): GateDecision {
  if (prev?.cooldownUntilMs && prev.cooldownUntilMs > nowMs) {
    return { deliver: false, nextCooldownUntilMs: prev.cooldownUntilMs };
  }
  return { deliver: true, nextCooldownUntilMs: nowMs + cooldownMs };
}

export async function gatePushDelivery(text: string, cooldownMinutes: number): Promise<{ deliver: boolean; subject: Subject }> {
  const subject = subjectOf(text);
  if (flush.suppress('gatePushDelivery', { subject, text: text.slice(0, 200) })) return { deliver: true, subject };
  if (!subject) return { deliver: true, subject: null };
  const cooldownMs = Math.max(cooldownMinutes, 0) * 60_000;
  if (cooldownMs === 0) return { deliver: true, subject };
  const ref = db.collection(COL.deliveryCooldown).doc(subject);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prev = (snap.exists ? snap.data() : undefined) as GateState | undefined;
      const nowMs = Date.now();
      const d = decideDelivery(prev, nowMs, cooldownMs);
      if (d.deliver) {
        tx.set(ref, {
          subject,
          cooldownUntilMs: d.nextCooldownUntilMs,
          lastDeliveredAt: admin.firestore.FieldValue.serverTimestamp(),
          lastContent: (text || '').slice(0, 160),
        });
      }
      return { deliver: d.deliver, subject };
    });
  } catch (err: any) {
    logger.warn('delivery-gate: errored — delivering (fail-open)', { subject, err: err?.message });
    return { deliver: true, subject };
  }
}
