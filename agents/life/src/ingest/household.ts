import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import { SignalReader } from '../signals/reader';
import type { SignalOutputs } from '../signals/value';
import { flush } from '../platform/flush-context';
import { etDate } from '../brain/freshness';
import { previewOttoDay, getOttoSchedule, type OttoScheduleV2 } from '../otto/admin-client';
import { childDay, itemChanges, shortDate, type HouseholdChange, type ChildDay } from '../household/child-day';
import { lifeWriteDoc, dryRunDay, keepDryRunDay } from '../household/state';

export type HouseholdValue = SignalOutputs['household'];
export interface HouseholdRead { date: string; value: HouseholdValue | null; newChanges: HouseholdChange[]; wrote: boolean; error?: string }

const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function dayWord(date: string, today: string): string {
  return date === today ? 'today' : date === addDays(today, 1) ? 'tomorrow' : `on ${shortDate(date)}`;
}

const placed = (items: { id: string; start: string | null; end: string | null }[]) =>
  items.filter(i => i.start).map(i => `${i.id}@${i.start}-${i.end}`).sort().join(',');

async function previous(date: string): Promise<HouseholdValue | null> {
  const dry = dryRunDay(date);
  if (dry) return dry;
  return (await SignalReader.day('household', date))?.value ?? null;
}

async function changedByLife(revision: number | null, prevReadAt: string): Promise<boolean> {
  const s = (await db.collection(COL.householdState).doc(lifeWriteDoc).get()).data() as { revision?: number | null; at?: string } | undefined;
  if (!s) return false;
  if (revision !== null && typeof s.revision === 'number') return revision <= s.revision;
  return !!s.at && s.at > prevReadAt;
}

export async function readChildDays(dates: string[], opts: { wakeFor?: string; quick?: boolean; now?: Date } = {}): Promise<HouseholdRead[]> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const today = etDate(nowIso);
  let source: OttoScheduleV2 | null = null;
  const out: HouseholdRead[] = [];
  for (const date of dates) {
    try {
      const prev = await previous(date);
      const compiled = await previewOttoDay(date);
      const hardNow = (compiled.phases ?? []).filter((p: any) => p?.hard === true).map((p: any) => ({ id: String(p.id), start: p.start ?? null, end: p.end ?? null }));
      const stampWake = opts.wakeFor === date && !prev?.wakeReadAt;
      if (opts.quick && prev && placed(prev.child.items) === placed(hardNow)) {
        out.push({ date, value: prev, newChanges: [], wrote: false });
        continue;
      }
      source ??= await getOttoSchedule();
      const child: ChildDay = childDay(date, compiled, source);
      const differs = !prev || JSON.stringify(prev.child.items) !== JSON.stringify(child.items) || JSON.stringify(prev.child.reminders) !== JSON.stringify(child.reminders);
      const found = prev ? itemChanges(prev.child, child, dayWord(date, today)) : [];
      const by = found.length && prev ? ((await changedByLife(child.revision, prev.readAt)) ? 'life' : 'otto') : 'otto';
      const newChanges: HouseholdChange[] = found.map(c => ({ at: nowIso, by, itemId: c.itemId, text: c.text }));
      if (!differs && !stampWake) { out.push({ date, value: prev, newChanges: [], wrote: false }); continue; }
      const value: HouseholdValue = {
        date, child, changes: [...(prev?.changes ?? []), ...newChanges],
        firstReadAt: prev?.firstReadAt ?? nowIso, readAt: nowIso,
        wakeReadAt: opts.wakeFor === date ? (prev?.wakeReadAt ?? nowIso) : prev?.wakeReadAt ?? null,
      };
      if (flush.suppress('household.publish', { date, newChanges })) { keepDryRunDay(date, value); out.push({ date, value, newChanges, wrote: false }); continue; }
      const readId = `${date}_${nowIso.replace(/[:.]/g, '-')}`;
      if (differs) {
        await db.collection(RAW.householdDayReads).doc(readId).set({
          date, readAt: nowIso, revision: child.revision, compiled: { revision: compiled.revision ?? null, phases: compiled.phases ?? [], flags: compiled.flags ?? [] },
          source: { revision: source.revision ?? null, fixtures: source.fixtures ?? [], occurrences: source.occurrences ?? [], oneoffs: source.oneoffs ?? [] },
          receivedAt: admin.firestore.Timestamp.now(),
        });
      }
      await publishSignalOutput('household', date, value, { from: differs ? [`${RAW.householdDayReads}/${readId}`] : [], sources: ['otto'] });
      out.push({ date, value, newChanges, wrote: true });
    } catch (e: any) {
      logger.warn(`household: could not read ${settings.childName}\'s day`, { date, err: e?.message ?? String(e) });
      out.push({ date, value: null, newChanges: [], wrote: false, error: String(e?.message ?? e) });
    }
  }
  return out;
}
