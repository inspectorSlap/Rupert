import { zoneAt } from '../platform/local-time';
import * as logger from 'firebase-functions/logger';
import { getCalendarApi } from '../gmail/auth';
import { AvailableSlot } from './reader';
import { localDateOf, startOfDay } from './wall-time';
import { addDays } from '../profile/working-days';
import { zone } from '../profile/settings';


export interface PlaceHoldsInput {
  meetingId:     string;
  threadId?:     string | null;
  requesterName: string;
  slots:         AvailableSlot[];
  tz?:           string;
}

export interface PlacedHold {
  eventId: string;
  slotKey: string;
  label:   string;
}

export async function placeHolds(input: PlaceHoldsInput): Promise<PlacedHold[]> {
  const calendar = getCalendarApi();
  const tz = input.tz || zone;
  const placed: PlacedHold[] = [];
  for (const slot of input.slots) {
    try {
      const res = await calendar.events.insert({
        calendarId:  'primary',
        sendUpdates: 'none',
        requestBody: {
          summary:      `HOLD — ${input.requesterName} (tentative)`,
          description:  `Tentative hold placed by Rupert while awaiting the meeting invite.\n` +
                        `Meeting ID: ${input.meetingId}${input.threadId ? `\nThread: ${input.threadId}` : ''}\n` +
                        `Released automatically when the meeting is booked/declined or on the expiry sweep.`,
          start:        { dateTime: slot.start, timeZone: zoneAt(slot.start, tz) },
          end:          { dateTime: slot.end,   timeZone: zoneAt(slot.end, tz) },
          status:       'tentative',
          transparency: 'opaque',
          extendedProperties: {
            private: {
              rupertHold:          'true',
              rupertHoldMeetingId: input.meetingId,
              rupertHoldThreadId:  input.threadId ?? '',
              rupertHoldSlotKey:   slot.start,
            },
          },
        },
      });
      const eventId = res.data.id ?? '';
      if (!eventId) throw new Error('Calendar API returned no event id for hold');
      placed.push({ eventId, slotKey: slot.start, label: slot.label });
    } catch (err: any) {
      logger.error('placeHolds: failed to place a hold slot', { meetingId: input.meetingId, slot: slot.label, err: err?.message });
    }
  }
  logger.info('placeHolds: placed holds', { meetingId: input.meetingId, count: placed.length, requested: input.slots.length });
  return placed;
}

export async function releaseHoldsByMeeting(meetingId: string): Promise<number> {
  return deleteHoldsMatching({ privateExtendedProperty: `rupertHoldMeetingId=${meetingId}` }, `meeting ${meetingId}`);
}

export async function releaseHoldsByThread(threadId: string): Promise<number> {
  if (!threadId) return 0;
  return deleteHoldsMatching({ privateExtendedProperty: `rupertHoldThreadId=${threadId}` }, `thread ${threadId}`);
}

export async function sweepExpiredHolds(now: Date = new Date()): Promise<number> {
  return deleteHoldsMatching(
    { privateExtendedProperty: 'rupertHold=true', timeMax: now.toISOString() },
    'expired sweep',
  );
}

export async function releaseAllHolds(): Promise<number> {
  return deleteHoldsMatching({ privateExtendedProperty: 'rupertHold=true' }, 'all holds');
}

export async function releaseHoldsToday(tz: string, now: Date = new Date()): Promise<number> {
  const { timeMin, timeMax } = operatorDayWindow(tz, now);
  return deleteHoldsMatching({ privateExtendedProperty: 'rupertHold=true', timeMin, timeMax }, `today holds (${zoneAt(new Date(), tz)})`);
}

export function operatorDayWindow(tz: string, now: Date = new Date()): { timeMin: string; timeMax: string } {
  const today = localDateOf(now, tz);
  return {
    timeMin: startOfDay(today, tz).toISOString(),
    timeMax: new Date(startOfDay(addDays(today, 1), tz).getTime() - 1000).toISOString(),
  };
}

export async function releaseSupersededHolds(
  events: Array<{ id: string; start: string; end: string; isAllDay?: boolean; isRupertHold?: boolean }>,
): Promise<number> {
  const timed = events.filter(e => !e.isAllDay && e.start && e.end);
  const holds = timed.filter(e => e.isRupertHold);
  const real  = timed.filter(e => !e.isRupertHold);
  if (!holds.length || !real.length) return 0;

  const superseded = holds.filter(h => {
    const hs = new Date(h.start).getTime();
    const he = new Date(h.end).getTime();
    return real.some(r => {
      const rs = new Date(r.start).getTime();
      const re = new Date(r.end).getTime();
      return hs < re && rs < he;
    });
  });
  if (!superseded.length) return 0;

  const calendar = getCalendarApi();
  let removed = 0;
  for (const h of superseded) {
    try {
      await calendar.events.delete({ calendarId: 'primary', eventId: h.id, sendUpdates: 'none' });
      removed++;
    } catch (err: any) {
      const code = err?.code ?? err?.response?.status;
      if (code === 404 || code === 410) { removed++; continue; }
      logger.error('releaseSupersededHolds: failed to delete a superseded hold', { eventId: h.id, err: err?.message });
    }
  }
  if (removed) logger.info('releaseSupersededHolds: released holds superseded by real events', { removed });
  return removed;
}

async function deleteHoldsMatching(
  query: { privateExtendedProperty: string; timeMin?: string; timeMax?: string },
  label: string,
): Promise<number> {
  const calendar = getCalendarApi();
  let removed = 0;
  try {
    let pageToken: string | undefined;
    do {
      const list = await calendar.events.list({
        calendarId:              'primary',
        privateExtendedProperty: [query.privateExtendedProperty],
        ...(query.timeMin ? { timeMin: query.timeMin } : {}),
        ...(query.timeMax ? { timeMax: query.timeMax } : {}),
        singleEvents:            true,
        maxResults:              250,
        showDeleted:             false,
        pageToken,
      });
      for (const ev of list.data.items ?? []) {
        if (!ev.id) continue;
        try {
          await calendar.events.delete({ calendarId: 'primary', eventId: ev.id, sendUpdates: 'none' });
          removed++;
        } catch (err: any) {
          const code = err?.code ?? err?.response?.status;
          if (code === 404 || code === 410) { removed++; continue; }
          logger.error('deleteHoldsMatching: failed to delete a hold', { label, eventId: ev.id, err: err?.message });
        }
      }
      pageToken = list.data.nextPageToken ?? undefined;
    } while (pageToken);
  } catch (err: any) {
    logger.error('deleteHoldsMatching: list failed', { label, err: err?.message });
  }
  if (removed) logger.info('deleteHoldsMatching: released holds', { label, removed });
  return removed;
}
