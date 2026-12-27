import { getCalendarApi } from '../gmail/auth';
import * as logger from 'firebase-functions/logger';
import { fmtDateTime, fmtTime } from '../utils/date';
import { getIgnoredCalendars } from '../firestore/db';
import type { calendar_v3 } from 'googleapis';
import { zone } from '../profile/settings';
import { isWorkingDate, type DayKey } from '../profile/working-days';
import { localDateOf, offsetMs } from './wall-time';

export interface CalendarEvent {
  id:             string;
  title:          string;
  start:          string;
  end:            string;
  attendees:      string[];
  organizerEmail?: string;
  location?:      string;
  description?:   string;
  isAllDay:       boolean;
  calendarName:   string;
  isPrimary:      boolean;
  recurringEventId?: string;
  isFreebusy?:    boolean;
  isRupertHold?:  boolean;
}

export async function getUpcomingEvents(days = 7, maxResultsPerCalendar = 50): Promise<CalendarEvent[]> {
  const now = new Date();
  return getEventsBetween(now, new Date(now.getTime() + days * 24 * 60 * 60 * 1000), maxResultsPerCalendar);
}

export async function getEventsBetween(from: Date, to: Date, maxResultsPerCalendar = 50): Promise<CalendarEvent[]> {
  const calendar = getCalendarApi();
  const timeMin  = from.toISOString();
  const timeMaxS = to.toISOString();

  let calendarList: Array<{ id: string; summary: string; primary?: boolean }> = [];
  try {
    const listRes = await calendar.calendarList.list({ minAccessRole: 'freeBusyReader' });
    calendarList = (listRes.data.items ?? []).map(c => ({
      id:      c.id      ?? 'primary',
      summary: c.summary ?? c.id ?? 'Calendar',
      primary: c.primary ?? false,
    }));
  } catch (err: any) {
    logger.warn('Failed to list calendars, falling back to primary only', { err: err.message });
    calendarList = [{ id: 'primary', summary: 'My Calendar', primary: true }];
  }

  const allEvents: CalendarEvent[] = [];
  const busyOnlyCalendarIds: string[] = [];

  await Promise.all(calendarList.map(async cal => {
    try {
      const res = await calendar.events.list({
        calendarId:   cal.id,
        timeMin,
        timeMax:      timeMaxS,
        singleEvents: true,
        orderBy:      'startTime',
        maxResults:   maxResultsPerCalendar,
      });

      for (const evt of res.data.items ?? []) {
        if (evt.status === 'cancelled') continue;
        const start = evt.start?.dateTime ?? evt.start?.date ?? '';
        const end   = evt.end?.dateTime   ?? evt.end?.date   ?? '';
        allEvents.push({
          id:               evt.id ?? `${cal.id}-${start}`,
          title:            evt.summary ?? '(No title)',
          start,
          end,
          attendees:        (evt.attendees ?? []).map(a => a.email ?? '').filter(Boolean),
          organizerEmail:   evt.organizer?.email ?? undefined,
          location:         evt.location ?? undefined,
          description:      evt.description?.slice(0, 200) ?? undefined,
          isAllDay:         !evt.start?.dateTime,
          calendarName:     cal.summary,
          isPrimary:        cal.primary ?? false,
          recurringEventId: evt.recurringEventId ?? undefined,
          isFreebusy:       false,
          isRupertHold:     evt.extendedProperties?.private?.rupertHold === 'true',
        });
      }
    } catch (err: any) {
      if (err?.code === 403 || err?.status === 403) {
        busyOnlyCalendarIds.push(cal.id);
      } else {
        logger.warn(`Failed to fetch events from calendar "${cal.summary}"`, { err: err.message });
      }
    }
  }));

  if (busyOnlyCalendarIds.length > 0) {
    try {
      const fbRes = await calendar.freebusy.query({
        requestBody: {
          timeMin,
          timeMax: timeMaxS,
          items:   busyOnlyCalendarIds.map(id => ({ id })),
        },
      });

      const fbCalendars = fbRes.data.calendars ?? {};
      for (const [calId, fbInfo] of Object.entries(fbCalendars)) {
        const calMeta = calendarList.find(c => c.id === calId);
        for (const busy of (fbInfo as any).busy ?? []) {
          allEvents.push({
            id:           `busy-${calId}-${busy.start}`,
            title:        'Busy',
            start:        busy.start ?? '',
            end:          busy.end   ?? '',
            attendees:    [],
            isAllDay:     false,
            calendarName: calMeta?.summary ?? 'Other calendar',
            isPrimary:    false,
            isFreebusy:   true,
          });
        }
      }
    } catch (err: any) {
      logger.warn('Failed to fetch freebusy data', { err: err.message });
    }
  }

  const ignoredCalendars = await getIgnoredCalendars();
  const filtered = ignoredCalendars.length > 0
    ? allEvents.filter(e => {
        const calLower = e.calendarName.toLowerCase();
        const ignored  = ignoredCalendars.some(ig => calLower.includes(ig.toLowerCase()));
        if (ignored) logger.info(`Excluding event from ignored calendar "${e.calendarName}": "${e.title}"`);
        return !ignored;
      })
    : allEvents;

  const seen = new Set<string>();
  return filtered
    .filter(e => {
      if (!e.start || seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    })
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
}

export interface SlotSearchOptions {
  durationMinutes: number;
  days?:           number;
  workdayStart?:   number;
  workdayEnd?:     number;
  timeZone?:       string;
  workingDays:     readonly DayKey[];
  startAfter?:     Date;
  maxSlotsPerDay?: number;
  maxSlots?:       number;
  excludeSlots?:   string[];
}

export interface AvailableSlot {
  start: string;
  end:   string;
  label: string;
}

export function findAvailableSlots(events: CalendarEvent[], options: SlotSearchOptions): AvailableSlot[] {
  const {
    durationMinutes,
    days         = 5,
    workdayStart = 9,
    workdayEnd   = 18,
    timeZone     = zone,
    workingDays,
    startAfter,
  } = options;

  const excludedMs: number[] = (options.excludeSlots ?? []).map(s => new Date(s).getTime()).filter(n => !isNaN(n));

  const maxPerDay: number = options.maxSlotsPerDay ?? (days >= 7 ? 3 : days >= 4 ? 4 : 99);
  const slotsPerDay = new Map<string, number>();

  const durationMs = durationMinutes * 60 * 1000;
  const stepMs     = 30 * 60 * 1000;
  // Half hours on the person's own clock, which some zones (Nepal) don't share with UTC.
  const shift      = offsetMs(Math.floor(Date.now() / 1000) * 1000, timeZone) % stepMs;
  const nextStep   = (ms: number): number => Math.ceil((ms + shift) / stepMs) * stepMs - shift;

  const busyBlocks = events
    .filter(e => !e.isAllDay && e.start && e.end)
    .map(e => {
      const block = { start: new Date(e.start).getTime(), end: new Date(e.end).getTime(), title: e.title, calendar: e.calendarName };
      return block;
    });

  logger.info('findAvailableSlots: busy blocks loaded', {
    count:      busyBlocks.length,
    searchDays: days,
    workdayStart,
    workdayEnd,
    startAfter: startAfter?.toISOString(),
    blocks:     busyBlocks.map(b => ({
      title:    b.title,
      calendar: b.calendar,
      start:    new Date(b.start).toLocaleString('en-US', { timeZone, hour12: false }),
      end:      new Date(b.end).toLocaleString('en-US', { timeZone, hour12: false }),
    })),
  });

  const floorMs = Math.max(Date.now() + 30 * 60 * 1000, startAfter?.getTime() ?? 0);
  let cursor    = nextStep(Math.floor(floorMs / 60_000) * 60_000);

  const searchOrigin = startAfter ? Math.max(startAfter.getTime(), Date.now()) : Date.now();
  const searchEnd    = searchOrigin + days * 24 * 60 * 60 * 1000;
  const slots: AvailableSlot[] = [];
  const maxSlots = options.maxSlots ?? 5;

  while (cursor < searchEnd && slots.length < maxSlots) {
    const slotEnd = cursor + durationMs;
    const startD  = new Date(cursor);
    const endD    = new Date(slotEnd);

    if (_isWithinWorkday(startD, endD, workdayStart, workdayEnd, timeZone, workingDays)) {
      const blocker = busyBlocks.find(b => cursor < b.end && b.start < slotEnd);
      if (!blocker) {
        if (excludedMs.some(ex => Math.abs(cursor - ex) < 60_000)) {
          cursor = nextStep(slotEnd);
          continue;
        }

        const dayKey   = startD.toLocaleDateString('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
        const dayCount = slotsPerDay.get(dayKey) ?? 0;
        if (dayCount >= maxPerDay) {
          cursor = nextStep(cursor + 24 * 60 * 60 * 1000);
          continue;
        }

        slots.push({
          start: startD.toISOString(),
          end:   endD.toISOString(),
          label: _fmtSlotLabel(startD, endD, timeZone),
        });
        slotsPerDay.set(dayKey, dayCount + 1);
        cursor = nextStep(slotEnd);
        continue;
      } else {
        cursor = nextStep(blocker.end);
        continue;
      }
    }

    cursor += stepMs;
  }

  return slots;
}

function _isWithinWorkday(start: Date, end: Date, wdStart: number, wdEnd: number, tz: string, workingDays: readonly DayKey[]): boolean {
  const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(d);

  if (!isWorkingDate(localDateOf(start, tz), workingDays)) return false;

  const startHour = parseInt(fmt(start, { hour: 'numeric', hour12: false })) % 24;
  const endHour   = parseInt(fmt(end,   { hour: 'numeric', hour12: false })) % 24;
  const endMin    = parseInt(fmt(end,   { minute: 'numeric' }));

  if (startHour < wdStart || startHour >= wdEnd) return false;
  if (endHour > wdEnd || (endHour === wdEnd && endMin > 0)) return false;

  return true;
}

function _fmtSlotLabel(start: Date, end: Date, tz: string): string {
  const opts = { timeZone: tz } as const;
  const date  = start.toLocaleDateString('en-US', { ...opts, weekday: 'short', month: 'short', day: 'numeric' });
  const sTime = start.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit', hour12: true });
  const eTime = end.toLocaleTimeString(  'en-US', { ...opts, hour: 'numeric', minute: '2-digit', hour12: true });
  return `${date}, ${sTime}–${eTime}`;
}

export interface NewCalendarEvent {
  title:        string;
  startTime:    string;
  endTime:      string;
  timeZone?:    string;
  attendees?:   string[];
  location?:    string;
  description?: string;
  recurrence?:  string;
}

export interface CreatedEvent {
  id:      string;
  title:   string;
  htmlLink: string;
  start:   string;
  end:     string;
}

export function verifiedBookingEvent(data: calendar_v3.Schema$Event, id: string): CreatedEvent {
  if (data.id !== id || data.extendedProperties?.private?.rupertBookingId !== id || data.status === 'cancelled' ||
      !data.start?.dateTime || !data.end?.dateTime || !data.summary ||
      !(Date.parse(data.end.dateTime) > Date.parse(data.start.dateTime))) {
    throw new Error('Calendar event does not match the booking operation');
  }
  return { id, title: data.summary, htmlLink: data.htmlLink ?? '', start: data.start.dateTime, end: data.end.dateTime };
}

export class CalendarInsertRejected extends Error {}

export async function findCalendarBookingEvent(id: string): Promise<CreatedEvent | null> {
  try {
    const result = await getCalendarApi().events.get({ calendarId: 'primary', eventId: id }, { timeout: 12_000, retry: false });
    return verifiedBookingEvent(result.data, id);
  } catch (err) {
    if ((err as { response?: { status?: number } })?.response?.status === 404) return null;
    throw err;
  }
}

export async function createCalendarEvent(
  event: NewCalendarEvent,
  booking?: { id: string; beforeInsert: () => Promise<void> },
): Promise<CreatedEvent> {
  const calendar = getCalendarApi();
  const tz = event.timeZone ?? zone;

  const hasAttendees = (event.attendees?.length ?? 0) > 0;
  if (booking) await booking.beforeInsert();
  const res = await calendar.events.insert({
    calendarId:   'primary',
    sendUpdates:  hasAttendees ? 'all' : 'none',
    requestBody: {
      ...(booking ? { id: booking.id, extendedProperties: { private: { rupertBookingId: booking.id } } } : {}),
      summary:     event.title,
      location:    event.location,
      description: event.description,
      start:       { dateTime: event.startTime, timeZone: tz },
      end:         { dateTime: event.endTime,   timeZone: tz },
      attendees:   (event.attendees ?? []).map(email => ({ email, responseStatus: 'needsAction' })),
      recurrence:  event.recurrence ? [event.recurrence] : undefined,
      guestsCanSeeOtherGuests: true,
    },
  }, booking ? { timeout: 12_000, retry: false } : undefined).catch(err => {
    if (booking && [400, 401, 403, 404, 422, 429].includes(err?.response?.status)) {
      throw new CalendarInsertRejected('Calendar rejected the insertion');
    }
    throw err;
  });

  if (booking) {
    const verified = await findCalendarBookingEvent(booking.id);
    if (!verified) throw new Error('Calendar booking is not yet visible');
    return verified;
  }

  const createdId = res.data.id ?? '';
  if (!createdId) throw new Error('Calendar API returned no event ID — event may not have been created');

  const verify = await calendar.events.get({ calendarId: 'primary', eventId: createdId });
  if (verify.data.status === 'cancelled') {
    throw new Error(`Calendar event ${createdId} was created but immediately cancelled — check calendar permissions`);
  }

  logger.info('Calendar event verified on Google Calendar', { eventId: createdId, status: verify.data.status });

  return {
    id:       createdId,
    title:    res.data.summary  ?? event.title,
    htmlLink: res.data.htmlLink ?? '',
    start:    res.data.start?.dateTime ?? event.startTime,
    end:      res.data.end?.dateTime   ?? event.endTime,
  };
}

export async function updateCalendarEventLocation(eventId: string, location: string, verifyBooking = false): Promise<void> {
  const calendar = getCalendarApi();
  const options = verifyBooking ? { timeout: 12_000, retry: false } : undefined;
  if (verifyBooking) {
    const current = await calendar.events.get({ calendarId: 'primary', eventId }, options);
    verifiedBookingEvent(current.data, eventId);
    if (current.data.location === location) return;
  }
  await calendar.events.patch({
    calendarId:  'primary',
    eventId,
    sendUpdates: 'all',
    requestBody: { location },
  }, options);
  logger.info('Calendar event location updated', { eventId, location });
}

export interface CalendarConflict {
  eventA:         CalendarEvent;
  eventB:         CalendarEvent;
  overlapMinutes: number;
}

export function detectConflicts(events: CalendarEvent[]): CalendarConflict[] {
  const timed = events.filter(e => !e.isAllDay && e.start && e.end && !e.isRupertHold);
  const conflicts: CalendarConflict[] = [];

  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i];
      const b = timed[j];
      const startA = new Date(a.start).getTime();
      const endA   = new Date(a.end).getTime();
      const startB = new Date(b.start).getTime();
      const endB   = new Date(b.end).getTime();

      if (startA < endB && startB < endA) {
        const overlapMs      = Math.min(endA, endB) - Math.max(startA, startB);
        const overlapMinutes = Math.round(overlapMs / 60000);
        conflicts.push({ eventA: a, eventB: b, overlapMinutes });
      }
    }
  }

  return conflicts;
}

export function buildCalendarContext(events: CalendarEvent[]): string {
  if (!events.length) return '=== CALENDAR (next 7 days) ===\nNo events found.\n\n=== CALENDAR CONFLICTS ===\nNone.';

  const eventLines = events.map(e => {
    const timeRange = e.isAllDay
      ? new Date(e.start).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }) // a date, not a moment
      : `${fmtDateTime(e.start)} – ${fmtTime(e.end)}`;
    const source = e.isPrimary ? '' : ` [${e.calendarName}]`;
    return `- ${timeRange}: "${e.title}"${source}`;
  });

  const conflicts = detectConflicts(events);
  const conflictLines = conflicts.length === 0
    ? ['None.']
    : conflicts.map(c => {
        const labelA = `"${c.eventA.title}"${c.eventA.isPrimary ? '' : ` [${c.eventA.calendarName}]`}`;
        const labelB = `"${c.eventB.title}"${c.eventB.isPrimary ? '' : ` [${c.eventB.calendarName}]`}`;
        return `- CONFLICT: ${fmtDateTime(c.eventA.start)} — ${labelA} (${fmtTime(c.eventA.start)}–${fmtTime(c.eventA.end)}) overlaps ${labelB} (${fmtTime(c.eventB.start)}–${fmtTime(c.eventB.end)}) by ${c.overlapMinutes} min [eventA_id=${c.eventA.id}, eventB_id=${c.eventB.id}]`;
      });

  return [
    '=== CALENDAR (next 7 days) ===',
    ...eventLines,
    '',
    '=== CALENDAR CONFLICTS (pre-computed — treat these as ground truth) ===',
    ...conflictLines,
  ].join('\n');
}
