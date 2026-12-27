import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import * as logger from 'firebase-functions/logger';
import { createHash } from 'crypto';
import { wallToUTC as _wallToUTC } from './wall-time';
import { startingWorkingDays, zone } from '../profile/settings';
import { workWeek, type DayKey } from '../profile/working-days';

export interface DateWindow {
  searchFrom:    Date;
  searchDays:    number;
  workdayStart?: number;
  workdayEnd?:   number;
}

export interface ParsedDateWindow extends DateWindow {
  parsedBy:      'regex' | 'claude' | 'default';
  rawConstraint: string;
}

export interface StoredDateRange {
  searchFrom:    string;
  searchDays:    number;
  workdayStart?: number;
  workdayEnd?:   number;
  parsedBy:      'regex' | 'claude' | 'default';
  rawConstraint: string;
}

function _civil(d: Date, tz: string): { y: number; mo: number; day: number; dow: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
      .formatToParts(d).map(p => [p.type, p.value]),
  );
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { y: +parts.year, mo: +parts.month, day: +parts.day, dow: dowMap[parts.weekday as string] };
}

function _midnightPlus(now: Date, offset: number, tz: string): Date {
  const c = _civil(now, tz);
  const cal = new Date(Date.UTC(c.y, c.mo - 1, c.day));
  cal.setUTCDate(cal.getUTCDate() + offset);
  return _wallToUTC(cal.getUTCFullYear(), cal.getUTCMonth() + 1, cal.getUTCDate(), 0, 0, tz);
}

function _nextWeekday(targetDow: number, now: Date, tz: string): Date {
  const cur = _civil(now, tz).dow;
  let ahead = targetDow - cur;
  if (ahead <= 0) ahead += 7;
  return _midnightPlus(now, ahead, tz);
}

function _civilMidnight(y: number, mo: number, day: number, tz: string): Date {
  return _wallToUTC(y, mo, day, 0, 0, tz);
}

function _timeOfDay(lower: string): { workdayStart?: number; workdayEnd?: number } {
  if (/\bmorning\b/.test(lower))                          return { workdayStart: 9,  workdayEnd: 12 };
  if (/\b(noon|midday|lunchtime?|at 12)\b/.test(lower))  return { workdayStart: 11, workdayEnd: 14 };
  if (/\bafternoon\b/.test(lower))                        return { workdayStart: 13, workdayEnd: 17 };
  if (/\b(evening|tonight)\b/.test(lower))                return { workdayStart: 17, workdayEnd: 21 };
  return {};
}

export function parseDateConstraintRegex(constraint: string, now = new Date(), tz: string = zone, workingDays: readonly DayKey[] = startingWorkingDays): DateWindow | null {
  const lower = constraint.toLowerCase().trim();
  const tod   = _timeOfDay(lower);
  const dow   = _civil(now, tz).dow;
  const week  = workWeek(workingDays);
  /** Days since this work week began. The day before the next one begins counts as 6. */
  const intoWeek    = (day: number): number => (day - week.start + 7) % 7;
  const daysToNextWeek = 7 - intoWeek(dow);

  if (/\btoday\b/.test(lower) || /\btonight\b/.test(lower) || /\bthis (morning|afternoon|evening)\b/.test(lower)) {
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: 1, ...tod };
  }
  if (/asap|as soon as possible|urgently?|immediately|right away|soon/.test(lower)) {
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: 3, ...tod };
  }

  if (/\btomorrow\b/.test(lower)) {
    return { searchFrom: _midnightPlus(now, 1, tz), searchDays: 1, ...tod };
  }

  const weekdayMap: Record<string, number> = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  };

  const mentionedDayNames = Object.keys(weekdayMap).filter(d => new RegExp(`\\b${d}\\b`).test(lower));
  if (mentionedDayNames.length >= 2) {
    const isNextWeek = /\bnext week\b/.test(lower);
    const nums = mentionedDayNames.map(d => weekdayMap[d]).sort((a, b) => a - b);
    // Counted from the day the week starts on. The day just before it stays before it.
    const fromWeekStart = nums.map(day => day - week.start < -1 ? day - week.start + 7 : day - week.start).sort((a, b) => a - b);
    let searchFrom: Date;
    let searchDays: number;
    if (isNextWeek) {
      searchFrom     = _midnightPlus(now, daysToNextWeek + fromWeekStart[0], tz);
      const lastDate = _midnightPlus(now, daysToNextWeek + fromWeekStart[fromWeekStart.length - 1], tz);
      searchDays     = Math.max(1, Math.round((lastDate.getTime() - searchFrom.getTime()) / 86_400_000) + 1);
    } else {
      searchFrom     = _nextWeekday(nums[0], now, tz);
      const lastDate = _nextWeekday(nums[nums.length - 1], now, tz);
      searchDays     = Math.max(1, Math.round((lastDate.getTime() - searchFrom.getTime()) / 86_400_000) + 1);
    }
    return { searchFrom, searchDays, ...tod };
  }

  for (const [name, dayNum] of Object.entries(weekdayMap)) {
    if (new RegExp(`\\b${name}\\b`).test(lower)) {
      return { searchFrom: _nextWeekday(dayNum, now, tz), searchDays: 1, ...tod };
    }
  }

  if (/\bthis week\b/.test(lower)) {
    const daysLeft = intoWeek(dow) === 6 && week.span < 7 ? week.span : week.span - 1 - intoWeek(dow);
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: Math.max(1, daysLeft), ...tod };
  }
  if (/\bnext week\b/.test(lower)) {
    return { searchFrom: _midnightPlus(now, daysToNextWeek, tz), searchDays: week.span, ...tod };
  }
  if (/week after next/.test(lower)) {
    return { searchFrom: _midnightPlus(now, daysToNextWeek + 7, tz), searchDays: week.span, ...tod };
  }

  const withinMatch = lower.match(/(?:within|next|in the next)\s+(\d+)\s+days?/);
  if (withinMatch) {
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: parseInt(withinMatch[1], 10), ...tod };
  }
  const weeksMatch = lower.match(/(?:in\s+(?:the\s+next\s+)?|next\s+)?(\d+)\s+weeks?(?:\s+from\s+now)?/);
  if (weeksMatch) {
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: parseInt(weeksMatch[1], 10) * 7, ...tod };
  }

  const weekOfMatch = lower.match(/week\s+of\s+(?:the\s+)?(.+)/);
  if (weekOfMatch) {
    const rawPhrase = weekOfMatch[1].replace(/(\d+)(st|nd|rd|th)\b/g, '$1').replace(/,/g, '').trim();
    const thisYear = _civil(now, tz).y;
    for (const suffix of ['', ` ${thisYear}`, ` ${thisYear + 1}`]) {
      const probe = new Date(`${rawPhrase}${suffix}`);
      if (!isNaN(probe.getTime())) {
        const anchor   = _civilMidnight(probe.getUTCFullYear(), probe.getUTCMonth() + 1, probe.getUTCDate(), tz);
        const into     = intoWeek(_civil(anchor, tz).dow);
        const start    = _midnightPlus(anchor, into === 6 ? 1 : -into, tz);
        if (start.getTime() >= Date.now() - 2 * 86_400_000) {
          return { searchFrom: start, searchDays: week.span, ...tod };
        }
      }
    }
    return null;
  }

  const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
  const rangeRx = new RegExp(
    `\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(?:through|to|and|–|-)\\s+` +
    `(?:(${MONTHS})\\s+)?(\\d{1,2})(?:st|nd|rd|th)?)`, 'i',
  );
  const rangeMatch = lower.match(rangeRx);
  if (rangeMatch) {
    const [, startMonth, startDay, endMonthRaw, endDay] = rangeMatch;
    const endMonth = endMonthRaw ?? startMonth;
    const thisYear = _civil(now, tz).y;
    const sTmp = new Date(`${startMonth} ${startDay} ${thisYear}`);
    const eTmp = new Date(`${endMonth} ${endDay} ${thisYear}`);
    if (!isNaN(sTmp.getTime()) && !isNaN(eTmp.getTime())) {
      const startDate = _civilMidnight(sTmp.getUTCFullYear(), sTmp.getUTCMonth() + 1, sTmp.getUTCDate(), tz);
      const endDate   = _civilMidnight(eTmp.getUTCFullYear(), eTmp.getUTCMonth() + 1, eTmp.getUTCDate(), tz);
      if (startDate.getTime() >= Date.now() - 86_400_000) {
        const days = Math.max(1, Math.ceil((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1);
        return { searchFrom: startDate, searchDays: days, ...tod };
      }
    }
  }

  const specificDateRx = new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:[,\\s]+(\\d{4}))?\\b`);
  const specificMatch  = lower.match(specificDateRx);
  if (specificMatch) {
    const [, month, day, yearStr] = specificMatch;
    const thisYear = _civil(now, tz).y;
    const probeThis = new Date(`${month} ${day} ${thisYear}`);
    const yearToUse = yearStr
      ? parseInt(yearStr, 10)
      : (!isNaN(probeThis.getTime()) &&
         _civilMidnight(probeThis.getUTCFullYear(), probeThis.getUTCMonth() + 1, probeThis.getUTCDate(), tz).getTime() < Date.now() - 86_400_000
          ? thisYear + 1 : thisYear);
    const tmp = new Date(`${month} ${day} ${yearToUse}`);
    if (!isNaN(tmp.getTime())) {
      const parsed = _civilMidnight(tmp.getUTCFullYear(), tmp.getUTCMonth() + 1, tmp.getUTCDate(), tz);
      if (parsed.getTime() >= Date.now() - 86_400_000) {
        return { searchFrom: parsed, searchDays: 1, ...tod };
      }
    }
  }

  const c = _civil(now, tz);
  if (/\bnext month\b/.test(lower)) {
    return { searchFrom: _civilMidnight(c.y, c.mo + 1, 1, tz), searchDays: 14, ...tod };
  }
  if (/early (?:next )?month/.test(lower)) {
    return { searchFrom: _civilMidnight(c.y, c.mo + (lower.includes('next') ? 1 : 0), 1, tz), searchDays: 10, ...tod };
  }
  if (/mid(?:-|\s)?(?:next\s+)?month/.test(lower)) {
    return { searchFrom: _civilMidnight(c.y, c.mo + (lower.includes('next') ? 1 : 0), 10, tz), searchDays: 10, ...tod };
  }
  if (/end of (?:the )?(?:next )?month/.test(lower)) {
    const monthOffset = lower.includes('next') ? 1 : 0;
    const twentieth   = _civilMidnight(c.y, c.mo + monthOffset, 20, tz);
    const from        = (now.getTime() > twentieth.getTime() && monthOffset === 0) ? _midnightPlus(now, 0, tz) : twentieth;
    const monthEnd    = _civilMidnight(c.y, c.mo + monthOffset + 1, 0, tz);
    return { searchFrom: from, searchDays: Math.max(1, Math.ceil((monthEnd.getTime() - from.getTime()) / 86_400_000)), ...tod };
  }
  if (/\bthis month\b|anytime|flexible|whenever|any time/.test(lower)) {
    return { searchFrom: _midnightPlus(now, 0, tz), searchDays: 14, ...tod };
  }

  return null;
}

async function _parseWithClaude(constraint: string, now: Date, tz: string, workingDays: readonly DayKey[]): Promise<DateWindow | null> {
  const todayStr = now.toLocaleDateString('en-US', {
    timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  const week = workWeek(workingDays);
  const system =
    `Today is ${todayStr} (timezone ${tz}).\n\n` +
    `You parse meeting date constraints and return ONLY valid JSON, no other text.\n\n` +
    `Required JSON shape:\n` +
    `{"searchFrom":"YYYY-MM-DD","searchDays":<integer 1-60>,"workdayStart":<24h hour or null>,"workdayEnd":<24h hour or null>}\n\n` +
    `Rules:\n` +
    `- searchFrom: ISO date (YYYY-MM-DD) of the first day to search, in ${tz}\n` +
    `- searchDays: how many calendar days the window covers\n` +
    `- workdayStart/workdayEnd: only if a time-of-day is explicitly mentioned, else null\n` +
    `- For "week of X", searchFrom = that week's ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][week.start]}, searchDays = ${week.span}`;

  const user = `Parse this meeting date constraint:\n"${constraint}"`;

  try {
    const model = 'claude-haiku-5-5';
    const response = await swarmLLM({
      intent:    'parse-date',
      surfaceId: 'pm.date-parser-v1',
      system, user,
      model:     anthropicModelToCanonical(model),
      maxTokens: 120,
      substrate: {
        'classification_model_anthropic': model,
        'operator_timezone':              tz,
        'today_local':                    todayStr,
        'constraint_length':              constraint.length,
        'prompt_versions.date_parser':    createHash('sha1').update(system + user).digest('hex'),
      },
    });

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as { type: 'text'; text: string }).text)
      .join('');

    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) { logger.warn('date-parser: Claude returned no JSON', { constraint, text }); return null; }

    const parsed = JSON.parse(jsonMatch[0]) as { searchFrom: string; searchDays: number; workdayStart?: number | null; workdayEnd?: number | null };

    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(parsed.searchFrom);
    if (!m) { logger.warn('date-parser: Claude returned invalid date', { constraint, parsed }); return null; }
    const searchFrom = _civilMidnight(+m[1], +m[2], +m[3], tz);

    return {
      searchFrom,
      searchDays:   Math.max(1, Math.min(60, parsed.searchDays ?? 7)),
      ...(parsed.workdayStart != null ? { workdayStart: parsed.workdayStart } : {}),
      ...(parsed.workdayEnd   != null ? { workdayEnd:   parsed.workdayEnd   } : {}),
    };
  } catch (err: any) {
    logger.warn('date-parser: Claude fallback failed', { constraint, err: err?.message });
    return null;
  }
}

export async function parseDateConstraintWithFallback(
  constraint: string,
  now:        Date   = new Date(),
  tz:         string = zone,
  workingDays: readonly DayKey[] = startingWorkingDays,
): Promise<ParsedDateWindow> {
  const raw = constraint?.trim() || '';

  const regexResult = parseDateConstraintRegex(raw, now, tz, workingDays);
  if (regexResult) {
    logger.info('date-parser: resolved by regex', { constraint: raw, tz, searchFrom: regexResult.searchFrom.toISOString() });
    return { ...regexResult, parsedBy: 'regex', rawConstraint: raw };
  }

  if (raw) {
    const claudeResult = await _parseWithClaude(raw, now, tz, workingDays);
    if (claudeResult) {
      logger.info('date-parser: resolved by claude', { constraint: raw, tz, searchFrom: claudeResult.searchFrom.toISOString() });
      return { ...claudeResult, parsedBy: 'claude', rawConstraint: raw };
    }
  }

  logger.warn('date-parser: fell through to default (7 days)', { constraint: raw, tz });
  return { searchFrom: _midnightPlus(now, 0, tz), searchDays: 7, parsedBy: 'default', rawConstraint: raw };
}

export function toStoredDateRange(w: ParsedDateWindow): StoredDateRange {
  return {
    searchFrom:    w.searchFrom.toISOString(),
    searchDays:    w.searchDays,
    ...(w.workdayStart != null ? { workdayStart: w.workdayStart } : {}),
    ...(w.workdayEnd   != null ? { workdayEnd:   w.workdayEnd   } : {}),
    parsedBy:      w.parsedBy,
    rawConstraint: w.rawConstraint,
  };
}

export function fromStoredDateRange(stored: StoredDateRange): DateWindow {
  return {
    searchFrom:    new Date(stored.searchFrom),
    searchDays:    stored.searchDays,
    ...(stored.workdayStart != null ? { workdayStart: stored.workdayStart } : {}),
    ...(stored.workdayEnd   != null ? { workdayEnd:   stored.workdayEnd   } : {}),
  };
}
