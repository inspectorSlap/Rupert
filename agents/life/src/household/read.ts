import { settings } from '../profile/settings';
import { SignalReader } from '../signals/reader';
import { refreshHouseholdForBrief } from '../signals/household';
import { ottoInUse } from '../otto/in-use';
import { dryRunDay } from './state';
import { activeHouseholdNotes } from './notes';
import { CHILD_PAST_DAYS, type HouseholdDayRecord, type HouseholdNote } from './brief-block';

const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export interface HouseholdForBrief { ottoInUse: boolean; today: HouseholdDayRecord | null; tomorrow: HouseholdDayRecord | null; history: HouseholdDayRecord[]; notes: HouseholdNote[]; readErrors: string[] }

const record = (v: { date: string; child: HouseholdDayRecord['child']; changes: HouseholdDayRecord['changes'] } | null): HouseholdDayRecord | null =>
  v ? { date: v.date, child: v.child, changes: v.changes } : null;

export async function readHouseholdForBrief(date: string): Promise<HouseholdForBrief> {
  const tomorrow = addDays(date, 1);
  const inUse = await ottoInUse();
  const reads = inUse ? await refreshHouseholdForBrief(date, tomorrow) : [];
  const day = async (d: string) => dryRunDay(d) ?? (await SignalReader.day('household', d))?.value ?? null;
  const [t, tm, history, notes] = await Promise.all([
    day(date), day(tomorrow),
    SignalReader.series('household', { from: addDays(date, -CHILD_PAST_DAYS), to: addDays(date, -1) }),
    activeHouseholdNotes(),
  ]);
  return {
    ottoInUse: inUse,
    today: record(t), tomorrow: record(tm),
    history: history.map(h => record(h.value)!).filter(Boolean),
    notes,
    readErrors: reads.filter(r => r.error).map(r => `${settings.childName}'s kiosk for ${r.date}: ${r.error}`),
  };
}
