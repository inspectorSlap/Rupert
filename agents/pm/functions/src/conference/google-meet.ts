import type { calendar_v3 } from 'googleapis';
import { getCalendarApi } from '../gmail/auth';
import { verifiedBookingEvent } from '../calendar/reader';

const OPTIONS = { timeout: 12_000, retry: false };
const MEET = 'hangoutsMeet';

function meetLink(conference: calendar_v3.Schema$ConferenceData | undefined): string | undefined {
  if (conference?.conferenceSolution?.key?.type !== MEET) return undefined;
  return conference.entryPoints?.find(entry => entry.entryPointType === 'video')?.uri ?? undefined;
}

export async function addGoogleMeet(eventId: string, requestId: string): Promise<string> {
  const { events } = getCalendarApi();
  const current = await events.get({ calendarId: 'primary', eventId }, OPTIONS);
  verifiedBookingEvent(current.data, eventId);
  const existing = meetLink(current.data.conferenceData);
  if (existing) return existing;
  if (current.data.conferenceData?.createRequest?.status?.statusCode === 'pending') {
    throw new Error('Google Meet is still creating the link');
  }
  const updated = await events.patch({
    calendarId: 'primary', eventId, conferenceDataVersion: 1, sendUpdates: 'none',
    requestBody: { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: MEET } } } },
  }, OPTIONS);
  verifiedBookingEvent(updated.data, eventId);
  const created = meetLink(updated.data.conferenceData);
  if (!created) throw new Error('Google Meet has not returned a link yet');
  return created;
}

export async function googleMeetAllowed(): Promise<boolean> {
  const { data } = await getCalendarApi().calendars.get({ calendarId: 'primary' }, OPTIONS);
  return data.conferenceProperties?.allowedConferenceSolutionTypes?.includes(MEET) ?? false;
}
