import { settings } from '../profile/settings';
import { getPersonalCalendarApi } from './auth';
import * as logger from 'firebase-functions/logger';
import { humanCalendarTitle } from '../otto/person-title';
import { sayWhen } from '../platform/local-time';

export interface PersonalCalendarEvent {
  id:       string;
  title:    string;
  start:    string;
  end:      string;
  isAllDay: boolean;
  location?: string;
  description?: string;
}

export async function getPersonalEvents(days = 7): Promise<PersonalCalendarEvent[]> {
  const calendar = getPersonalCalendarApi();
  const now      = new Date();
  const timeMax  = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  let items: any[] = [];
  try {
    const res = await calendar.events.list({
      calendarId:   'primary',
      timeMin:      now.toISOString(),
      timeMax:      timeMax.toISOString(),
      singleEvents: true,
      orderBy:      'startTime',
      maxResults:   50,
    });
    items = res.data.items ?? [];
  } catch (err: any) {
    logger.warn('getPersonalEvents failed', { err: err?.message });
    throw err;
  }

  return items
    .filter(e => e.status !== 'cancelled')
    .map(e => ({
      id:       e.id ?? '',
      title:    e.summary ?? '(No title)',
      start:    e.start?.dateTime ?? e.start?.date ?? '',
      end:      e.end?.dateTime   ?? e.end?.date   ?? '',
      isAllDay: !e.start?.dateTime,
      location: e.location ?? undefined,
      description: e.description ?? undefined,
    }));
}

export function buildPersonalCalendarContext(events: PersonalCalendarEvent[]): string {
  if (!events.length) return '=== PERSONAL CALENDAR (next 7 days) ===\nNo events.';

  const lines = events.map(e => {
    if (e.isAllDay) {
      return `- ${sayWhen(e.start.slice(0, 10), settings.static.timezone, 'day')} (all day): "${humanCalendarTitle(e.title)}"`;
    }
    return `- ${sayWhen(e.start, settings.static.timezone, 'day-time')}–${sayWhen(e.end, settings.static.timezone, 'time')}: "${humanCalendarTitle(e.title)}"${e.location ? ` @ ${e.location}` : ''}`;
  });

  return ['=== PERSONAL CALENDAR (next 7 days) ===', ...lines].join('\n');
}
