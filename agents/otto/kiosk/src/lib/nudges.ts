import type { Nudge } from '../types';
import { dateKey } from './phases';

/** Tile states that carry a nudge: heading out to school, and free time. */
export type NudgeContext = 'school' | 'free';

/**
 * Pick the nudge to show for a context right now. A message dated today wins (a parent
 * wrote something for today, or Otto's message for the day); otherwise an evergreen
 * one, rotated by the day so it's stable through the day but varies day to day. Nudges are
 * assumed newest-first (the store orders by createdAt desc).
 */
export function pickNudge(nudges: Nudge[], ctx: NudgeContext, now: Date): Nudge | null {
  const pool = nudges.filter((n) => n.context === ctx && n.text);
  if (pool.length === 0) return null;
  const today = dateKey(now);
  const dated = pool.filter((n) => n.date === today);
  if (dated.length > 0) return dated[0]; // newest of today's
  const evergreen = pool.filter((n) => !n.date);
  const list = evergreen.length > 0 ? evergreen : pool;
  const dayIndex = Math.floor(now.getTime() / 86_400_000);
  return list[((dayIndex % list.length) + list.length) % list.length];
}
