import { readChildDays, type HouseholdRead } from '../ingest/household';

export async function refreshHouseholdForBrief(date: string, tomorrow: string): Promise<HouseholdRead[]> {
  return readChildDays([date, tomorrow], { wakeFor: date });
}

export async function refreshHouseholdToday(today: string, now?: Date): Promise<HouseholdRead> {
  return (await readChildDays([today], { quick: true, now }))[0];
}
