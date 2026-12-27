import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { flush } from '../platform/flush-context';
import * as logger from 'firebase-functions/logger';

export type Phase = 'gather' | 'leads' | 'investigate' | 'write' | 'deliver';

export interface PhaseRecord<T> {
  ok: boolean;
  at: string;
  durationMs: number;
  data: T | null;
  error: string | null;
}

const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x ?? null));

const shiftDate = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export async function savePhase<T>(date: string, phase: Phase, rec: PhaseRecord<T>): Promise<void> {
  const fc = flush.active();
  if (fc) {
    fc.scratch.v3 = { ...(fc.scratch.v3 ?? {}), [phase]: plain(rec) };
    flush.suppress('morningBrief.v3.set', { date, phase });
    return;
  }
  await db.collection(COL.morningBrief).doc(date).set({ date, v3: { [phase]: plain(rec) } }, { merge: true });
}

export async function loadPhase<T>(date: string, phase: Phase): Promise<PhaseRecord<T> | null> {
  const fc = flush.active();
  if (fc) return (fc.scratch.v3?.[phase] as PhaseRecord<T>) ?? null;
  const snap = await db.collection(COL.morningBrief).doc(date).get();
  return (snap.get(`v3.${phase}`) as PhaseRecord<T>) ?? null;
}

export async function runPhase<T>(date: string, phase: Phase, fn: () => Promise<T>): Promise<PhaseRecord<T>> {
  const started = Date.now();
  let rec: PhaseRecord<T>;
  try {
    rec = { ok: true, at: new Date().toISOString(), durationMs: 0, data: await fn(), error: null };
  } catch (e: any) {
    rec = { ok: false, at: new Date().toISOString(), durationMs: 0, data: null, error: String(e?.message ?? e).slice(0, 500) };
  }
  rec.durationMs = Date.now() - started;
  // The record is bookkeeping, so the run continues without it, but a record that wasn't kept is never silent.
  await savePhase(date, phase, rec).catch(e => logger.error('brief: a phase record was not saved', { date, phase, err: e?.message }));
  return rec;
}

export const leadKey = (id: string) => id.replace(/[.\/\[\]*~`]/g, '_').slice(0, 140);

export async function saveInvestigation(date: string, leadId: string, inv: { turns?: { output?: string }[] }): Promise<void> {
  inv = { ...inv, turns: (inv.turns ?? []).map(t => ({ ...t, output: String(t.output ?? '').slice(0, 1200) })) };
  const fc = flush.active();
  if (fc) {
    const cur = fc.scratch.v3?.investigations ?? { ok: true, data: {} };
    fc.scratch.v3 = { ...(fc.scratch.v3 ?? {}), investigations: { ...cur, data: { ...(cur.data ?? {}), [leadKey(leadId)]: plain(inv) } } };
    const byDate = (fc.scratch.investigationsByDate ??= {}) as Record<string, Record<string, unknown>>;
    byDate[date] = { ...(byDate[date] ?? {}), [leadKey(leadId)]: plain(inv) };
    return;
  }
  await db.collection(COL.morningBrief).doc(date).set({ date, v3: { investigations: { data: { [leadKey(leadId)]: plain(inv) } } } }, { merge: true });
}

export interface ThemeFinding { theme: string; date: string; finding: string; evidence: string; open_questions: string }

export async function findRecentThemeFinding(date: string, theme: string): Promise<ThemeFinding | null> {
  const key = leadKey(`theme:${theme}`);
  const days = Array.from({ length: 7 }, (_, i) => shiftDate(date, -(i + 1)));
  const snaps = await Promise.all(days.map(d => db.collection(COL.morningBrief).doc(d).get().catch(() => null)));
  const dry = (flush.active()?.scratch.investigationsByDate ?? {}) as Record<string, Record<string, { finding?: Record<string, unknown> | null }>>;
  for (let i = 0; i < days.length; i++) {
    const data = (dry[days[i]] ?? snaps[i]?.get('v3.investigations.data') ?? {}) as Record<string, { finding?: Record<string, unknown> | null }>;
    const inv = data[key];
    if (inv?.finding) {
      const f = inv.finding;
      return { theme, date: days[i], finding: String(f.finding ?? ''), evidence: String(f.evidence ?? ''), open_questions: String(f.open_questions ?? '') };
    }
  }
  return null;
}
