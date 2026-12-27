import type { RupertConfig } from '../firestore/config';
import { localDateOf, localWallOf, wallToUTC } from '../calendar/wall-time';
import { addDays, isWorkingDate, type DayKey } from '../profile/working-days';
import { zone } from '../profile/settings';

export interface ResponseTiming {
  delayMs:      number;
  scheduledAt:  string;
  reasoning:    string;
}

export interface ResponseTimingInput {
  urgencyTier?: 'low' | 'medium' | 'high';
  cfg:          RupertConfig;
  workingDays:  readonly DayKey[];
  nowMs?:       number;
}

export function computeResponseTiming(input: ResponseTimingInput): ResponseTiming {
  const { urgencyTier = 'low', cfg, workingDays, nowMs = Date.now() } = input;

  if (!cfg.responseTimingEnabled) {
    return {
      delayMs:     0,
      scheduledAt: new Date(nowMs).toISOString(),
      reasoning:   'response timing disabled — due on the next send sweep',
    };
  }

  const isUrgent = urgencyTier === 'high';
  const range = isUrgent
    ? { min: cfg.responseTimingUrgencyMin, max: cfg.responseTimingUrgencyMax }
    : { min: cfg.responseTimingMinMinutes, max: cfg.responseTimingMaxMinutes };

  const delayMinutes = sampleDelay(range.min, range.max, cfg.responseTimingDistribution);
  const prospectiveMs = nowMs + delayMinutes * 60_000;

  const bypassBusinessHours = isUrgent && cfg.responseTimingUrgencyBypassHours;

  if (!cfg.responseTimingBusinessHoursEnabled || bypassBusinessHours) {
    return {
      delayMs:     delayMinutes * 60_000,
      scheduledAt: new Date(prospectiveMs).toISOString(),
      reasoning:   `${urgencyTier} urgency — ${isUrgent ? 'urgency' : 'standard'} range [${range.min}–${range.max}min] — sampled ${Math.round(delayMinutes)}min${bypassBusinessHours ? ' — bypasses business hours' : ''}`,
    };
  }

  const clipped = clipToBusinessHours(prospectiveMs, cfg, workingDays);
  const actualDelayMs = clipped.sendMs - nowMs;

  return {
    delayMs:     actualDelayMs,
    scheduledAt: new Date(clipped.sendMs).toISOString(),
    reasoning:   `${urgencyTier} urgency — standard range [${range.min}–${range.max}min] — sampled ${Math.round(delayMinutes)}min${clipped.clipped ? ` — clipped to next business window (${clipped.note})` : ''}`,
  };
}

function sampleDelay(
  minMinutes: number,
  maxMinutes: number,
  distribution: 'uniform' | 'biased-toward-faster',
): number {
  const range = maxMinutes - minMinutes;

  if (distribution === 'uniform') {
    return minMinutes + Math.random() * range;
  }

  const u = Math.random();
  const skewed = u * u;
  return minMinutes + skewed * range;
}

interface ClipResult {
  sendMs:  number;
  clipped: boolean;
  note:    string;
}

function clipToBusinessHours(prospectiveMs: number, cfg: RupertConfig, workingDays: readonly DayKey[]): ClipResult {
  const start   = parseHHMM(cfg.responseTimingBusinessStart);
  const end     = parseHHMM(cfg.responseTimingBusinessEnd);
  const isOff   = (date: string): boolean => cfg.responseTimingWeekendsOff && !isWorkingDate(date, workingDays);

  const date = new Date(prospectiveMs);
  const localHour = Number(localWallOf(date, zone).slice(11, 13));

  const isDayOff = isOff(localDateOf(date, zone));
  const isBeforeStart = localHour < start;
  const isAfterEnd    = localHour >= end;

  if (!isDayOff && !isBeforeStart && !isAfterEnd) {
    return { sendMs: prospectiveMs, clipped: false, note: '' };
  }

  const jitterMs = Math.random() * 15 * 60_000;
  const nextOpen = nextBusinessOpen(date, start, isOff);
  const sendMs   = nextOpen + jitterMs;

  let note = '';
  if (isDayOff)       note = 'moved from weekend to next business day';
  else if (isAfterEnd) note = 'moved from after-hours to next business morning';
  else                 note = 'moved from before-hours to business start';

  return { sendMs, clipped: true, note };
}

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h + (m ?? 0) / 60;
}

function nextBusinessOpen(from: Date, startHour: number, isOff: (date: string) => boolean): number {
  const today = localDateOf(from, zone);
  const hour = Math.floor(startHour), minute = Math.round((startHour - hour) * 60);

  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i);
    if (isOff(date)) continue;
    const [y, m, d] = date.split('-').map(Number);
    const startMs = wallToUTC(y, m, d, hour, minute, zone).getTime();
    if (startMs > from.getTime()) return startMs;
  }

  return from.getTime() + 24 * 60 * 60_000;
}
