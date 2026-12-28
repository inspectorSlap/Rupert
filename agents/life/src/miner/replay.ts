import { settings } from '../profile/settings';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { gather, type Gathered } from './gather';
import { findLeads, loadSeries, dataGaps, type Lead } from './leads';
import { runInvestigations } from './investigate-phase';
import { readDayLoad, formatDayLoad } from './day-load';
import { writeCard, type Card } from './writer';
import type { Investigation } from './investigate';
import type { PhaseRecord } from './record';
import { childFromStored } from '../household/stored';
import { localDay } from '../platform/local-time';

const savedGather = (g: Gathered): Gathered => (g.household
  ? { ...g, household: { ...g.household, today: childFromStored(g.household.today), tomorrow: childFromStored(g.household.tomorrow) } } : g);

export type ReplayFrom = 'gather' | 'leads' | 'investigate' | 'write';

export interface ReplayResult { from: ReplayFrom; date: string; leads: Lead[]; investigations: Investigation[]; card: Card; usedSaved: string[]; costUsd: number }

export async function replayFrom(date: string, from: ReplayFrom, opts: { leads?: string[]; deadlineMs: number;

  workDay?: unknown }): Promise<ReplayResult> {
  const snap = await db.collection(COL.morningBrief).doc(date).get();
  const v3 = (snap.get('v3') ?? {}) as Record<string, PhaseRecord<any>> & { investigations?: { data?: Record<string, Investigation> } };
  const usedSaved: string[] = [];
  const need = <T>(phase: string): T => {
    const rec = v3[phase];
    if (!rec?.ok || rec.data == null) throw new Error(`no saved ${phase} for ${date}${rec?.error ? ` (it failed: ${rec.error})` : ''} — replay from an earlier phase`);
    usedSaved.push(phase);
    return rec.data as T;
  };
  const today = localDay(new Date(), settings.static.timezone);

  const g0: Gathered = from === 'gather' ? await gather(date) : savedGather(need<Gathered>('gather'));
  const g: Gathered = opts.workDay === undefined ? g0 : { ...g0, workload: { health: null, pendingItems: null, escalations: null, qualityFailures: null, components: null, attention: null, ...(g0.workload ?? {}), workDay: opts.workDay } };
  const leads: Lead[] = from === 'gather' || from === 'leads'
    ? findLeads(g, await loadSeries(date), { rulesCurrent: from === 'gather' ? date === today : true })
    : need<Lead[]>('leads');

  let investigations: Investigation[];
  let overCap: Lead[] = [];
  let costUsd = 0;
  if (from === 'write') {
    const saved = v3.investigations?.data ?? {};
    investigations = Object.values(saved);
    usedSaved.push('investigations');
  } else {
    const r = await runInvestigations(date, leads, { deadlineMs: opts.deadlineMs - 150_000, runMode: 'eval', rerun: from === 'investigate' ? (opts.leads?.length ? opts.leads : 'all') : 'all',
      dayLoad: formatDayLoad(readDayLoad(date, g.workload?.workDay, g.work, g.calendar?.today ?? [])), recentVisits: g.recentVisits });
    investigations = r.investigations;
    overCap = leads.filter(l => r.phase.overCap.includes(l.id));
    costUsd += r.phase.spentUsd - r.phase.spentBeforeUsd;
  }

  const failures = [g.errors.length ? `inputs unread: ${g.errors.map(e => e.input).join(', ')}` : null].filter((x): x is string => !!x);
  const w = await writeCard({ gathered: g, leads, investigations, overCap, partial: dataGaps(g), failures, recentVisits: g.recentVisits }, { runMode: 'eval' });
  costUsd += w.costUsd;
  return { from, date, leads, investigations, card: w.card, usedSaved, costUsd };
}
