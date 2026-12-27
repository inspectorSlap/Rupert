import { getSchedulePreferences } from '../preferences/store';
import { findAvailableSlots, getUpcomingEvents, type AvailableSlot, type SlotSearchOptions } from './reader';

const DAY_MS = 86_400_000;

/** Open times, checked against a calendar read that covers the whole search window. A day that wasn't read looks free. */
export async function findOpenSlots(options: Omit<SlotSearchOptions, 'workingDays'>, maxResultsPerCalendar: number): Promise<AvailableSlot[]> {
  const days = options.days ?? 5;
  const now = Date.now();
  const end = Math.max(now, options.startAfter?.getTime() ?? 0) + days * DAY_MS;
  const [events, { workingDays }] = await Promise.all([
    getUpcomingEvents(Math.ceil((end - now) / DAY_MS) + 1, maxResultsPerCalendar),
    getSchedulePreferences(),
  ]);
  return findAvailableSlots(events, { ...options, days, workingDays });
}
