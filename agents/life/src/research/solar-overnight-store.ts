import { db } from '../firestore/admin';
import type { ThresholdRule } from '../scripts/types';
import { summarizeNightFromEvents, type RuleNight } from './solar-overnight';
import { renderThresholdLimits, thresholdName } from '../scripts/threshold-render';

import { COL } from '../firestore/collections';

const ENTRY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

export interface SolarNightContext {
  window: { start: string; end: string };

  dayWindow: { start: string; end: string } | null;

  rules: Record<string, Pick<RuleNight, 'name' | 'firingMinutes' | 'sustainingMinutes' | 'fires' | 'stateAtStart' | 'stateAtEnd'> & {
    firingMin: number;

    dayFiringMin: number | null;
    dayFires: number | null;

    dayFiredAt: string[];
    limits: string;
  }>;
}

export async function loadSolarRules(): Promise<ThresholdRule[]> {
  const s = await db.collection(COL.scripts).where('functionName', '==', 'solar-storm').limit(1).get();
  return s.empty ? [] : (s.docs[0].get('thresholds') ?? []);
}

export async function loadSolarNight(window: { start: Date; end: Date }, dayStart: Date | null = null): Promise<SolarNightContext | null> {
  const s = await db.collection(COL.scripts).where('functionName', '==', 'solar-storm').limit(1).get();
  if (s.empty) return null;
  const scriptId = s.docs[0].id;
  const rules: ThresholdRule[] = s.docs[0].get('thresholds') ?? [];
  const day = dayStart && dayStart < window.start ? { start: dayStart, end: window.start } : null;
  const from = day ? day.start : window.start;

  const snap = await db.collection(COL.signalThresholdEvents)
    .where('scriptId', '==', scriptId)
    .where('kind', '==', 'transition')
    .where('at', '>=', new Date(from.getTime() - ENTRY_LOOKBACK_MS))
    .where('at', '<=', window.end)
    .get();
  const transitions = snap.docs.map(d => ({
    at: d.get('at').toDate().toISOString(), ruleId: d.get('ruleId') as string, kind: 'transition' as const, from: d.get('from'), to: d.get('to'),
  }));

  const summary = summarizeNightFromEvents({ transitions, rules, windowStart: window.start, windowEnd: window.end });
  const daySummary = day ? summarizeNightFromEvents({ transitions, rules, windowStart: day.start, windowEnd: day.end }) : null;
  const firedIn = (id: string, w: { start: Date; end: Date }) => transitions
    .filter(t => t.ruleId === id && t.to === 'firing' && Date.parse(t.at) > w.start.getTime() && Date.parse(t.at) <= w.end.getTime())
    .map(t => t.at).sort();
  return {
    window: { start: window.start.toISOString(), end: window.end.toISOString() },
    dayWindow: day ? { start: day.start.toISOString(), end: day.end.toISOString() } : null,
    rules: Object.fromEntries(rules.map(r => [r.id, {
      ...summary[r.id],
      firingMin: summary[r.id].firingMinutes,
      dayFiringMin: daySummary ? daySummary[r.id].firingMinutes : null,
      dayFires: daySummary ? daySummary[r.id].fires : null,
      dayFiredAt: day ? firedIn(r.id, day) : [],
      limits: renderThresholdLimits(r),
    }])),
  };
}

export interface SolarTransition { at: string; ruleId: string; name: string; from: string | null; to: string; value: number | null }

export async function recentSolarTransitions(hours: number): Promise<SolarTransition[]> {
  const s = await db.collection(COL.scripts).where('functionName', '==', 'solar-storm').limit(1).get();
  if (s.empty) return [];
  const rules: ThresholdRule[] = s.docs[0].get('thresholds') ?? [];
  const snap = await db.collection(COL.signalThresholdEvents)
    .where('scriptId', '==', s.docs[0].id)
    .where('kind', '==', 'transition')
    .where('at', '>=', new Date(Date.now() - hours * 3_600_000))
    .get();
  return snap.docs.map(d => {
    const ruleId = d.get('ruleId') as string;
    const rule = rules.find(r => r.id === ruleId);
    const v = d.get('value');
    return { at: d.get('at').toDate().toISOString(), ruleId, name: rule ? thresholdName(rule) : ruleId, from: d.get('from') ?? null, to: d.get('to'), value: typeof v === 'number' ? v : null };
  }).sort((a, b) => a.at.localeCompare(b.at));
}

export function sleepWindow(sleep: any): { start: Date; end: Date } | null {
  const start = sleep?.startTime ? new Date(sleep.startTime) : null;
  const end = sleep?.wakeConfirmedEnd ? new Date(sleep.wakeConfirmedEnd) : (sleep?.endTime ? new Date(sleep.endTime) : null);
  return start && end && end > start ? { start, end } : null;
}
