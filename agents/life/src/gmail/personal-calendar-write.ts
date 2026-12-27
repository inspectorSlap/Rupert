import * as logger from 'firebase-functions/logger';

export interface PersonalCalendarRescheduleRequest {
  eventId:     string;
  newStartIso: string;
  newEndIso:   string;
  reasonNote?: string;
}

export interface PersonalCalendarRescheduleResult {
  ok:        boolean;
  eventId:   string;
  newStart?: string;
  newEnd?:   string;
  error?:    string;
}

export async function updatePersonalCalendarEvent(
  req: PersonalCalendarRescheduleRequest,
): Promise<PersonalCalendarRescheduleResult> {
  logger.warn('updatePersonalCalendarEvent called — STUB, write scope not enabled', {
    eventId: req.eventId,
    newStartIso: req.newStartIso,
  });
  return {
    ok:      false,
    eventId: req.eventId,
    error:   'Personal calendar write access not yet enabled — see scripts/setup-personal-oauth.ts TODO.',
  };
}
