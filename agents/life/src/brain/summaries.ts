import { confirmedWake } from '../signals/confirmed-wake';
import { proposalWording } from '../analysis/wording';
import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { randomUUID } from 'crypto';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { flush } from '../platform/flush-context';
import { lensCall } from '../platform/lens-call';
import { SignalReader } from '../signals/reader';
import { judge, CLEAN_DATA_START } from './notability';
import { getOperatorProfile, formatProfile } from '../profile/operator';
import { runScheduledAnalyses, freshAnalysisResults, formatAnalysis } from '../analysis/runner';
import { queueAnalysis, readAnalysisProposals } from '../analysis/proposals';
import { deliver } from '../comms/deliver';
import { byModel } from '../comms/made-by';
import { fmtNowET } from '../utils/date';
import { alwaysSkills, withSkills } from '../skills/always';

export type SummaryKind = 'weekly' | 'monthly';
export const SUMMARY_MODEL = 'claude-sonnet-5-5';

const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

export function summaryPeriod(kind: SummaryKind, wokenDate: string): { key: string; from: string; to: string; prevFrom: string; prevTo: string } {
  if (kind === 'weekly') {
    const to = addDays(wokenDate, -1), from = addDays(wokenDate, -7);
    return { key: `week-${from}`, from, to, prevFrom: addDays(from, -7), prevTo: addDays(from, -1) };
  }
  const [y, m] = wokenDate.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 2, 1)), last = new Date(Date.UTC(y, m - 1, 0));
  const pFirst = new Date(Date.UTC(y, m - 3, 1)), pLast = new Date(Date.UTC(y, m - 2, 0));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { key: `month-${iso(first).slice(0, 7)}`, from: iso(first), to: iso(last), prevFrom: iso(pFirst), prevTo: iso(pLast) };
}

export function dueSummaries(wokenDate: string, lastMonthlyKey: string | null): SummaryKind[] {
  const due: SummaryKind[] = [];
  if (weekday(wokenDate) === 0) due.push('weekly');
  if (summaryPeriod('monthly', wokenDate).key !== lastMonthlyKey) due.push('monthly');
  return due;
}

type DaySignal = 'sleep' | 'hrv' | 'heart-rate' | 'steps' | 'body';
const PERIOD_METRICS: { signal: DaySignal; field: string; label: string; unit: string }[] = [
  { signal: 'hrv', field: 'nightlyHrvMs', label: 'nightly HRV', unit: 'ms' },
  { signal: 'heart-rate', field: 'restingHeartRate', label: 'resting HR', unit: 'bpm' },
  { signal: 'sleep', field: 'sleepScore', label: 'sleep score', unit: '' },
  { signal: 'sleep', field: 'totalDurationMinutes', label: 'total sleep', unit: 'min' },
  { signal: 'sleep', field: 'deepMinutes', label: 'deep sleep', unit: 'min' },
  { signal: 'sleep', field: 'remMinutes', label: 'REM', unit: 'min' },
  { signal: 'steps', field: 'steps', label: 'daily steps', unit: 'steps' },
  { signal: 'body', field: 'weight_lb', label: 'weight', unit: 'lb' },
  { signal: 'body', field: 'body_fat', label: 'body fat', unit: '%' },
];
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

export interface PeriodStat { label: string; unit: string; n: number; median: number | null; prevMedian: number | null; delta: number | null; vsBaseline: string; percentile: number | null; prevN: number }

export const MIN_PERIOD_N = 5;

export async function periodStats(p: { from: string; to: string; prevFrom: string; prevTo: string }): Promise<PeriodStat[]> {
  const bySignal = new Map<DaySignal, { key: string; value: any }[]>();
  for (const s of new Set(PERIOD_METRICS.map(m => m.signal))) {
    const rows = await SignalReader.series(s, { from: CLEAN_DATA_START < p.prevFrom ? CLEAN_DATA_START : p.prevFrom, to: p.to }).catch(() => []);
    bySignal.set(s, rows.map(v => ({ key: v.key, value: v.value as any })));
  }
  return PERIOD_METRICS.map(m => {
    const rows = bySignal.get(m.signal) ?? [];
    const val = (r: { value: any }) => (typeof r.value?.[m.field] === 'number' ? r.value[m.field] as number : null);
    const clean = (d: string) => (d < CLEAN_DATA_START ? CLEAN_DATA_START : d);
    const inRange = (a: string, b: string) => b < CLEAN_DATA_START ? []
      : rows.filter(r => r.key >= clean(a) && r.key <= b).map(val).filter((x): x is number => x != null);
    const cur = inRange(p.from, p.to), prev = inRange(p.prevFrom, p.prevTo);
    const baseline = rows.filter(r => r.key >= CLEAN_DATA_START && r.key < p.from).map(val).filter((x): x is number => x != null);
    const med = cur.length >= MIN_PERIOD_N ? median(cur) : null;
    const pmed = prev.length >= MIN_PERIOD_N ? median(prev) : null;
    const v = judge(med, baseline);
    return { label: m.label, unit: m.unit, n: cur.length, median: r1(med), prevMedian: r1(pmed), delta: med != null && pmed != null ? r1(med - pmed) : null,
      vsBaseline: v.level, percentile: v.percentile, prevN: prev.length };
  });
}

export function formatPeriodStats(kind: SummaryKind, p: { from: string; to: string }, stats: PeriodStat[]): string {
  return `[${kind.toUpperCase()} TRAJECTORY ${p.from} → ${p.to} — computed in code: period median vs the previous ${kind === 'weekly' ? 'week' : 'month'}, and the median's place in ${settings.operatorName}'s own clean baseline]\n` +
    stats.map(s => s.median == null ? `- ${s.label}: too little clean data this period (n=${s.n})`
      : `- ${s.label}: median ${s.median}${s.unit ? ' ' + s.unit : ''} (n=${s.n})${s.delta != null ? `, ${s.delta >= 0 ? '+' : ''}${s.delta} vs previous` : ', no clean comparison period yet'} — ${s.vsBaseline}${s.percentile != null ? ` (p${s.percentile})` : ''}`).join('\n')
    + `\n(Clean-data gate: only days from ${CLEAN_DATA_START} count. Never compare against or describe anything before that date.)`;
}

export const summaryTool = () => ({
  name: 'report_summary', description: 'The composed summary, plus at most one new analysis worth proposing.', strict: true,
  input_schema: { type: 'object' as const, additionalProperties: false, properties: {
    title: { type: 'string' },
    sections: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { heading: { type: 'string' }, body: { type: 'string' } }, required: ['heading', 'body'] } },
    script_proposal: { type: 'object', additionalProperties: false, description: `At most ONE new analysis worth proposing (or all fields empty strings for none). ${proposalWording().summaryField}`, properties: {
      id: { type: 'string', description: 'a few words naming it, or "" for none' },
      description: { type: 'string', description: `the question it answers about ${settings.operatorName}` },
      why: { type: 'string', description: 'what this period showed that the library cannot answer yet, and what the answer would tell the brief' },
      code: { type: 'string', description: `optional: a short sketch of the method, a starting point for ${settings.analysisReviewer} (not code to ship)` },
      data_sources: { type: 'string', description: 'comma-separated signal ids (sleep, steps, heart-rate, hrv, recovery, body, location, daily)' } },
      required: ['id', 'description', 'why', 'code', 'data_sources'] },
  }, required: ['title', 'sections', 'script_proposal'] },
});

export async function composeSummary(kind: SummaryKind, wokenDate: string, runMode: 'production' | 'eval' = 'production') {
  const p = summaryPeriod(kind, wokenDate);
  if (kind === 'weekly') await runScheduledAnalyses('weekly').catch(e => logger.warn('summary: weekly analyses failed', { err: e?.message }));
  const [stats, analysis, profile, proposed] = await Promise.all([
    periodStats(p), freshAnalysisResults(kind === 'weekly' ? 24 * 8 : 24 * 32).catch(() => []), getOperatorProfile(),
    readAnalysisProposals().then(s => s.docs.map(d => d.data()).filter((b: any) => !['trashed', 'done'].includes(b.state))).catch(() => [] as any[]),
  ]);
  const system = `You are Rupert, ${settings.operatorName}'s personal assistant, writing ${settings.possessivePronoun} ${kind} summary for ${p.from} → ${p.to}. The reader is ${settings.operatorName} ("you"); you are Rupert — never call ${settings.objectPronoun} Rupert.
Current ${settings.timeZoneLabel} time: ${fmtNowET()}.
What a good ${kind} summary is:
- ${settings.possessivePronoun[0].toUpperCase() + settings.possessivePronoun.slice(1)} TRAJECTORY: what moved, in which direction, and whether it matters for ${settings.objectPronoun.toUpperCase()} — using the computed trajectory (period vs previous, and vs ${settings.possessivePronoun} own baseline). Never recompute those verdicts; "normal for you" movement is context, not news.
- What the ANALYSIS LIBRARY found that holds over the period (moderate/strong findings only; weak ones are not news). Say plainly when nothing stands out.
- What changed, and one or two concrete, grounded suggestions for the ${kind === 'weekly' ? 'week' : 'month'} ahead tied to ${settings.possessivePronoun} priorities. No generic wellness advice.
- Short sections, plain language, every number from the inputs. Honest about thin data (small n).
- Never infer what the data cannot show (e.g. lean-mass changes from scale weight alone).
NEW ANALYSIS: if this period raised ONE question about ${settings.operatorName} that the analysis library can't answer yet AND signal outputs could, propose it in script_proposal: what it answers, why, and which signals it reads. ${proposalWording().summaryPrompt} Don't repeat one already proposed (listed below). Otherwise leave every script_proposal field "".

${formatProfile(profile)}

${formatPeriodStats(kind, p, stats)}

${formatAnalysis(analysis)}

${proposalWording().summaryHeading}
${proposed.length ? proposed.map((b: any) => `- ${b.title}: ${b.proposal?.question ?? ''}`).join('\n') : '- (none)'}`;
  const res = await lensCall(kind === 'weekly' ? 'life.weekly-summary-v1' : 'life.monthly-summary-v1', {
    intent: kind === 'weekly' ? 'life-weekly-summary' : 'life-monthly-summary', system: withSkills(system, await alwaysSkills()), user: `Write the ${kind} summary.`,
    tools: [summaryTool() as any], toolChoice: { type: 'tool', name: 'report_summary' }, model: SUMMARY_MODEL, maxTokens: 3000,
    correlationId: `${kind}-summary-${p.key}-${randomUUID().slice(0, 8)}`, runMode,
    substrate: { 'swarm.trigger_kind': 'event', 'cohort.summary_kind': kind, 'grounding.period': `${p.from}..${p.to}`,
      'grounding.trajectory': stats.filter(s => s.median != null).map(s => `${s.label} ${s.median}${s.delta != null ? ` (${s.delta >= 0 ? '+' : ''}${s.delta})` : ''} ${s.vsBaseline}`).join('; ') || 'no data',
      'grounding.analysis_findings': analysis.flatMap(r => r.findings.filter(f => f.strength !== 'weak').map(f => f.text)).join(' | ') || 'none',
      'grounding.reader_name': settings.operatorName },
  });
  const tu: any = (res.content as any[]).find(b => b?.type === 'tool_use' && b?.name === 'report_summary');
  return { period: p, stats, summary: tu?.input ?? null, correlationId: res.correlationId };
}

async function proposeScript(sp: any, kind: SummaryKind): Promise<string | null> {
  if (!sp?.id?.trim() || !sp?.description?.trim() || !sp?.why?.trim()) return null;
  if (flush.suppress('queueAnalysis', { title: sp.id, kind })) return sp.id;
  const r = await queueAnalysis({ title: sp.id, question: sp.description, why: sp.why, inputs: sp.data_sources, schedule: kind === 'weekly' ? 'weekly' : 'manual', sketch: sp.code },
    kind === 'weekly' ? 'weekly-summary' : 'monthly-summary').catch((e: any) => ({ ok: false, message: String(e?.message ?? e) }));
  if (!r.ok) { logger.warn('summary: analysis proposal not queued', { title: sp.id, err: r.message }); return null; }
  return String(sp.id);
}

const LEASE_MS = 5 * 60_000;

async function takeLease(key: string): Promise<boolean> {
  const ref = db.collection(COL.summaries).doc(key);
  return db.runTransaction(async tx => {
    const s = await tx.get(ref);
    const d = s.data() ?? {};
    if (d.status === 'done' || (d.attempts ?? 0) >= 3) return false;
    if (d.status === 'running' && Date.now() - (d.startedAt?.toMillis?.() ?? 0) < LEASE_MS) return false;
    tx.set(ref, { status: 'running', startedAt: admin.firestore.Timestamp.now(), attempts: (d.attempts ?? 0) + 1 }, { merge: true });
    return true;
  });
}

export async function summariesSettled(date: string): Promise<{ settled: boolean; pending: string[] }> {
  const lastMonthly = await db.collection(COL.summaries).where('kind', '==', 'monthly').get()
    .then(s => s.docs.filter(d => d.get('status') === 'done').map(d => d.id).sort().pop() ?? null).catch(() => null);
  const pending: string[] = [];
  for (const kind of dueSummaries(date, lastMonthly)) {
    const key = summaryPeriod(kind, date).key;
    const d = (await db.collection(COL.summaries).doc(key).get()).data() ?? {};
    if (d.status !== 'done' && (d.attempts ?? 0) < 3) pending.push(key);
  }
  return { settled: pending.length === 0, pending };
}

export async function advanceSummaries(): Promise<void> {
  const wake = await confirmedWake();
  if (!wake) return;
  const { date } = wake;
  const brief = await db.collection(COL.morningBrief).doc(date).get();
  if (!brief.get('meta.done')) return;
  const lastMonthly = await db.collection(COL.summaries).where('kind', '==', 'monthly').get()
    .then(s => s.docs.filter(d => d.get('status') === 'done').map(d => d.id).sort().pop() ?? null).catch(() => null);
  for (const kind of dueSummaries(date, lastMonthly)) {
    const p = summaryPeriod(kind, date);
    if (!(await takeLease(p.key))) continue;
    const ref = db.collection(COL.summaries).doc(p.key);
    try {
      const out = await composeSummary(kind, date);
      if (!out.summary) throw new Error('no report_summary tool call');
      const proposed = await proposeScript(out.summary.script_proposal, kind);
      const body = (out.summary.sections ?? []).map((s: any) => `**${s.heading}**\n${s.body}`).join('\n\n')
        + (proposed ? `\n\n_${proposalWording().delivered(proposed)}_` : '');
      const d = await deliver({ madeBy: byModel(kind === 'weekly' ? 'life.weekly-summary-v1' : 'life.monthly-summary-v1'), source: 'summary', title: String(out.summary.title || `${kind === 'weekly' ? 'Weekly' : 'Monthly'} summary`), body,
        category: 'summary', grounding: { period: p.key, correlationId: out.correlationId } });
      await ref.set({ kind, status: 'done', period: { from: p.from, to: p.to }, title: out.summary.title ?? null, sections: out.summary.sections ?? [],
        proposedScript: proposed, feedId: d.feedId, correlationId: out.correlationId, doneAt: admin.firestore.Timestamp.now(), error: null }, { merge: true });
      logger.info('summary delivered', { kind, period: p.key, pushed: d.pushed, proposed });
    } catch (e: any) {
      await ref.set({ kind, status: 'failed', error: String(e?.message ?? e).slice(0, 500) }, { merge: true });
      logger.error('summary failed — retries next tick (max 3)', { kind, period: p.key, err: e?.message });
    }
    return;
  }
}
