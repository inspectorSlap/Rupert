import type { AlarmTap, AlarmView } from '../store/alarm';
import { RING_MINUTES, SNOOZE_MINUTES, tapOccurrence, wakePhase, type LocalTaps } from './wakePhase';

export { tapOccurrence };

const MIN = 60_000;

export interface SavedAlarmTap extends AlarmTap {
  expiresAt: number;
  outcome: 'pending' | 'accepted' | 'rejected';
}

/** Saved taps plus the ones held only in memory (storage unavailable), each once. */
export function mergeAlarmTaps(saved: SavedAlarmTap[], memory: SavedAlarmTap[]): SavedAlarmTap[] {
  const seen = new Set(saved.map((tap) => tap.operationId));
  return [...saved, ...memory.filter((tap) => !seen.has(tap.operationId))];
}

export function localAlarmTaps(taps: SavedAlarmTap[], occurrenceId: string | undefined): LocalTaps | null {
  if (!occurrenceId) return null;
  const relevant = taps.filter((tap) => tap.occurrenceId === occurrenceId);
  if (!relevant.length) return null;
  const snoozeUntil = Math.max(0, ...relevant.map((tap) => tap.action === 'snooze' ? tap.actedAt + SNOOZE_MINUTES * MIN : 0));
  return { occurrenceId, up: relevant.some((tap) => tap.action === 'up'), snoozeUntil };
}

export function makeAlarmTap(
  view: AlarmView | null, taps: SavedAlarmTap[], action: AlarmTap['action'], actedAt: number, operationId: string,
): SavedAlarmTap | null {
  const plan = view?.plan;
  const occurrenceId = tapOccurrence(plan);
  if (!plan || !occurrenceId) return null;
  const state = wakePhase(view, localAlarmTaps(taps, occurrenceId), actedAt);
  const canAct = state.phase === 'ringing' || (action === 'up' && (state.phase === 'sunrise' || state.phase === 'snoozed'));
  if (!canAct) return null;
  const expiresAt = action === 'snooze'
    ? actedAt + SNOOZE_MINUTES * MIN
    : Math.max(plan.ringAt, state.snoozeUntil ?? 0) + RING_MINUTES * MIN;
  return { operationId, occurrenceId, action, actedAt, expiresAt, outcome: 'pending' };
}

/** Up supersedes older Snoozes for replay and status. Keep their original durable payloads. */
export function effectiveAlarmTaps(taps: SavedAlarmTap[], occurrenceId: string | undefined): SavedAlarmTap[] {
  const relevant = taps.filter((tap) => tap.occurrenceId === occurrenceId);
  const up = relevant.find((tap) => tap.action === 'up');
  return up ? [up] : relevant;
}

export function retryableAlarmTap(
  taps: SavedAlarmTap[], occurrenceId: string | undefined, now: number,
): SavedAlarmTap | undefined {
  return effectiveAlarmTaps(taps, occurrenceId).find((tap) => tap.outcome === 'pending' && now < tap.expiresAt);
}

/** Keep the original local effect through the ring window even after the replay deadline. */
export function activeAlarmTaps(taps: SavedAlarmTap[], now: number): SavedAlarmTap[] {
  return taps.filter((tap) => now < tap.expiresAt + RING_MINUTES * MIN);
}

export function alarmTapPayload({ operationId, occurrenceId, action, actedAt }: SavedAlarmTap): AlarmTap {
  return { operationId, occurrenceId, action, actedAt };
}

export function loadAlarmTaps(storage: Pick<Storage, 'getItem'>, key: string): SavedAlarmTap[] {
  try {
    const items: unknown = JSON.parse(storage.getItem(key) ?? '[]');
    if (!Array.isArray(items)) return [];
    return items.filter((item): item is SavedAlarmTap => typeof item?.operationId === 'string' &&
      typeof item.occurrenceId === 'string' && (item.action === 'up' || item.action === 'snooze') &&
      Number.isSafeInteger(item.actedAt) && Number.isSafeInteger(item.expiresAt) && ['pending', 'accepted', 'rejected'].includes(item.outcome));
  } catch {
    return [];
  }
}

export function saveAlarmTaps(storage: Pick<Storage, 'setItem'>, key: string, taps: SavedAlarmTap[]): void {
  storage.setItem(key, JSON.stringify(taps));
}
