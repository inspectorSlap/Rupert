import { AvailableSlot } from './reader';
import {
  UserSchedulePreferences,
  ClientMeetingPreferences,
} from '../preferences/schema';
import type { DayKey } from '../profile/working-days';
import { zone } from '../profile/settings';

const MIN_SPREAD_HOURS = 3;

export interface ScoredSlot extends AvailableSlot {
  score:       number;
  dayOfWeek:   DayKey;
  localHour:   number;
  penaltyNote: string;
}

export interface ScoringOptions {
  relaxDayWeights?: boolean;
  relaxSoftBlocks?: boolean;
}

export function scoreSlots(
  slots:       AvailableSlot[],
  userPrefs:   UserSchedulePreferences,
  clientPrefs: ClientMeetingPreferences,
  timeZone   = zone,
  options?:    ScoringOptions,
): ScoredSlot[] {
  return slots
    .map(s => _scoreSlot(s, userPrefs, clientPrefs ?? null, timeZone, options))
    .sort((a, b) => b.score - a.score);
}

export function selectWithSpread(scored: ScoredSlot[], n = 3): ScoredSlot[] {
  const selected: ScoredSlot[] = [];

  const maxPerDayAllowed = Math.ceil(n / 2);

  const validSlots = scored.filter(s => s.score > 0);
  let effectiveSpreadHours = MIN_SPREAD_HOURS;
  if (validSlots.length >= 2) {
    const times   = validSlots.map(s => new Date(s.start).getTime());
    const windowH = (Math.max(...times) - Math.min(...times)) / 3_600_000;
    effectiveSpreadHours = Math.min(MIN_SPREAD_HOURS, Math.max(0.5, windowH / n));
  }

  for (const slot of scored) {
    if (slot.score === 0) continue;

    const tooClose = selected.some(s => {
      const diffHours = Math.abs(
        new Date(slot.start).getTime() - new Date(s.start).getTime()
      ) / 3_600_000;
      return diffHours < effectiveSpreadHours;
    });
    if (tooClose) continue;

    const dayCount = selected.filter(s => s.dayOfWeek === slot.dayOfWeek).length;
    if (dayCount >= maxPerDayAllowed && scored.filter(s => s.score > 0 && s.dayOfWeek !== slot.dayOfWeek).length > 0) {
      continue;
    }

    selected.push(slot);
    if (selected.length >= n) break;
  }

  return selected.sort(
    (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
  );
}

function _scoreSlot(
  slot:        AvailableSlot,
  userPrefs:   UserSchedulePreferences,
  clientPrefs: NonNullable<ClientMeetingPreferences> | null,
  timeZone:    string,
  options?:    ScoringOptions,
): ScoredSlot {
  const dow          = _getDayOfWeek(new Date(slot.start), timeZone);
  const localH       = _getLocalHour(new Date(slot.start), timeZone);
  const localMin     = _getLocalMinute(new Date(slot.start), timeZone);
  const localDecimal = localH + localMin / 60;

  const notes: string[] = [];
  let score = 1.0;

  for (const block of userPrefs.hardBlocks) {
    if (block.overridable) continue;
    if (localDecimal >= block.startHour && localDecimal < block.endHour) {
      return _hard(slot, dow, localH, `Hard block: ${block.label}`);
    }
  }

  if (clientPrefs?.noMeetingsBefore) {
    const limit = _parseHHMM(clientPrefs.noMeetingsBefore);
    if (localDecimal < limit) {
      return _hard(slot, dow, localH, `Client: no meetings before ${clientPrefs.noMeetingsBefore}`);
    }
  }

  if (clientPrefs?.noMeetingsAfter) {
    const limit = _parseHHMM(clientPrefs.noMeetingsAfter);
    if (localDecimal >= limit) {
      return _hard(slot, dow, localH, `Client: no meetings after ${clientPrefs.noMeetingsAfter}`);
    }
  }

  if (localDecimal >= userPrefs.absoluteCutoff) {
    return _hard(slot, dow, localH, `After absolute cutoff (${userPrefs.absoluteCutoff}:00)`);
  }

  const rawDayWeight = userPrefs.dayWeights[dow as DayKey] ?? 0.5;
  let effectiveDayWeight: number;

  if (clientPrefs?.preferredDays?.length) {
    if (clientPrefs.preferredDays.includes(dow as any)) {
      const base = Math.max(0.85, rawDayWeight);
      effectiveDayWeight = options?.relaxDayWeights ? Math.min(1, base * 1.15) : base;
      notes.push(`Client prefers ${dow} (effective: ${effectiveDayWeight.toFixed(2)})`);
    } else {
      const base    = options?.relaxDayWeights ? Math.min(1, rawDayWeight * 2) : rawDayWeight;
      const penalty = options?.relaxDayWeights ? 0.75 : 0.50;
      effectiveDayWeight = base * penalty;
      if (effectiveDayWeight < 0.5) notes.push(`Not client preferred (${dow}: ${effectiveDayWeight.toFixed(2)})`);
    }
  } else {
    effectiveDayWeight = options?.relaxDayWeights ? Math.min(1, rawDayWeight * 2) : rawDayWeight;
    if (effectiveDayWeight < 0.5) notes.push(`Low day pref (${dow}: ${rawDayWeight}${options?.relaxDayWeights ? '→relaxed' : ''})`);
  }

  score *= effectiveDayWeight;

  const { startHour, endHour } = userPrefs.preferredWindow;
  const midpoint  = (startHour + endHour) / 2;
  const halfWidth = (endHour - startHour) / 2;
  const distance  = Math.abs(localDecimal - midpoint);
  const timeScore = Math.max(0.05, 1 - (distance / (halfWidth + 2)));
  score *= timeScore;
  if (timeScore < 0.5) notes.push(`Outside preferred window (${startHour}–${endHour}h)`);

  const softBlockMultiplier = options?.relaxSoftBlocks ? 0.7 : 0.4;
  for (const block of userPrefs.softBlocks) {
    if (localDecimal >= block.startHour && localDecimal < block.endHour) {
      score *= softBlockMultiplier;
      notes.push(`Soft block: ${block.label}${options?.relaxSoftBlocks ? ' (relaxed)' : ''}`);
    }
  }

  if (localDecimal >= endHour && localDecimal < userPrefs.absoluteCutoff) {
    score *= 0.55;
    notes.push('Late afternoon (past preferred window)');
  }

  return {
    ...slot,
    score:       Math.max(0, Math.min(1, score)),
    dayOfWeek:   dow as DayKey,
    localHour:   localH,
    penaltyNote: notes.join(' | '),
  };
}

function _hard(slot: AvailableSlot, dow: string, localHour: number, note: string): ScoredSlot {
  return { ...slot, score: 0, dayOfWeek: dow as DayKey, localHour, penaltyNote: note };
}

function _getDayOfWeek(d: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' })
    .format(d)
    .toLowerCase()
    .slice(0, 3);
}

function _getLocalHour(d: Date, tz: string): number {
  return parseInt(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(d)
  ) % 24;
}

function _getLocalMinute(d: Date, tz: string): number {
  return parseInt(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, minute: 'numeric' }).format(d)
  );
}

function _parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) + (m || 0) / 60;
}
