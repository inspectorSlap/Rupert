import { SignalReader } from './reader';

/**
 * The latest confirmed wake. A night that was stamped says it itself. Without a newer night (no sleep tracker, or a
 * clock that came first) the wake signal does.
 */
export async function confirmedWake(): Promise<{ date: string; end: string } | null> {
  const night = (await SignalReader.current('sleep').catch(() => null))?.value ?? null;
  if (night?.wakeConfirmedEnd && night.sessionDate) return { date: String(night.sessionDate), end: String(night.wakeConfirmedEnd) };
  const wake = (await SignalReader.current('wake').catch(() => null))?.value ?? null;
  if (!wake?.wakeConfirmedEnd || (night?.sessionDate && String(night.sessionDate) > wake.sessionDate)) return null;
  return { date: String(wake.sessionDate), end: String(wake.wakeConfirmedEnd) };
}
