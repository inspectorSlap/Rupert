import { settings } from '../profile/settings';
import { he, him, himself, his } from '../profile/pronouns';
import { randomUUID } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { lensCall } from '../platform/lens-call';
import { runInlinePython } from '../platform/sandbox-client';
import { SignalReader } from '../signals/reader';
import { computeNotability, type MetricFlag } from '../brain/notability';
import { MINER_INTENT, MINER_MODEL, MINER_SURFACE } from './miner';

export const TODAY_VERSION = 'miner-today-v1';

export const TODAY_HISTORY_FROM = settings.nextRingFrom;
const SCRIPTS = ['hrv-analysis', 'sleep-quality', 'daily-metrics', 'body-data', 'weather-check'];

export interface TodayInputs {
  date: string;
  hrv: { sevenDayAvgMs: number | null; thirtyDayAvgMs: number | null; weekVsMonthPct: number | null; dataDate: string | null } | null;
  restingHr: number | null;
  sleep: Record<string, unknown> | null;
  thresholds: { script: string; rules: { rule: string; condition: string; state: string }[]; values: Record<string, unknown> }[];
  notability: { metric: string; value: unknown; verdict: string; percentile: number | null; yourMedian: number | null; days: number | null }[];
  workYesterday: Record<string, unknown> | null;
  calendarToday: Record<string, unknown> | null;
  weatherYesterday: Record<string, unknown> | null;
}

export async function gatherToday(date: string): Promise<TodayInputs> {
  const yday = new Date(`${date}T12:00:00Z`); yday.setUTCDate(yday.getUTCDate() - 1);
  const y = yday.toISOString().slice(0, 10);
  const [hrv, hr, sleep, flags, scriptDocs, work, cal, weather] = await Promise.all([
    SignalReader.day('hrv', date), SignalReader.day('heart-rate', date), SignalReader.day('sleep', date),
    computeNotability(date, ['HRV', 'heart rate', 'sleep score', 'total sleep', 'deep sleep', 'REM']),
    db.collection(COL.scripts).where('functionName', 'in', SCRIPTS).where('enabled', '==', true).get(),
    SignalReader.daily('work-activity', { from: y, to: y }), SignalReader.daily('calendar', { from: date, to: date }),
    SignalReader.daily('weather', { from: y, to: y }),
  ]);
  const s: any = sleep?.value ?? null;

  const latest = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  for (const d of scriptDocs.docs) {
    const k = d.get('functionName'); const cur = latest.get(k);
    if (!cur || String(d.get('lastRunAt')?.toDate?.()?.toISOString?.() ?? '') > String(cur.get('lastRunAt')?.toDate?.()?.toISOString?.() ?? '')) latest.set(k, d);
  }
  const thresholds = [...latest.values()].map(d => {
    const state = d.get('currentState') ?? {};
    return {
      script: d.get('functionName'),
      rules: (d.get('thresholds') ?? []).map((r: any) => ({ rule: r.id, condition: `${r.dataPoint} ${r.fireWhen} ${r.fireValue}`, state: String(state?.[r.id]?.state ?? 'armed') })),
      values: d.get('lastResult') ?? {},
    };
  });
  return {
    date,
    hrv: hrv ? { sevenDayAvgMs: hrv.value.sevenDayBaselineMs ?? null, thirtyDayAvgMs: hrv.value.thirtyDayBaselineMs ?? null, weekVsMonthPct: hrv.value.weekVsMonthPct ?? null, dataDate: hrv.value.dataDate ?? null } : null,
    restingHr: hr?.value.restingHeartRate ?? null,
    sleep: s ? { score: s.sleepScore, totalMinutes: s.totalDurationMinutes, deepMinutes: s.deepMinutes, remMinutes: s.remMinutes, efficiencyPct: s.efficiencyPct,
      restlessness: s.tossTurns, scoreTrend: s.scoreTrend, contributors: (s.scoreContributors ?? []).map((c: any) => `${c.title}: ${c.state}`) } : null,
    thresholds,
    notability: flags.map((f: MetricFlag) => ({ metric: f.label, value: f.value, verdict: f.level, percentile: f.percentile, yourMedian: f.baseline?.median ?? null, days: f.baseline?.n ?? null })),
    workYesterday: work[0]?.value ? { date: y, ...work[0].value } : null,
    calendarToday: cal[0]?.value ?? null,
    weatherYesterday: weather[0]?.value ? { date: y, ...weather[0].value } : null,
  };
}

export async function todayHistory(date: string): Promise<Record<string, unknown>[]> {
  const w = { from: TODAY_HISTORY_FROM, to: date };
  const [hrv, hr, sleep, steps, body, work, weather] = await Promise.all([
    SignalReader.series('hrv', w), SignalReader.series('heart-rate', w), SignalReader.series('sleep', w), SignalReader.series('steps', w),
    SignalReader.series('body', w), SignalReader.daily('work-activity', w), SignalReader.daily('weather', w),
  ]);
  const rows = new Map<string, Record<string, unknown>>();
  const r = (d: string) => { let x = rows.get(d); if (!x) { x = { date: d }; rows.set(d, x); } return x; };
  for (const v of hrv) if (v.key >= settings.cleanStart) Object.assign(r(v.key), { hrv_7d_avg: v.value.sevenDayBaselineMs ?? null, hrv_30d_avg: v.value.thirtyDayBaselineMs ?? null, hrv_week_vs_month_pct: v.value.weekVsMonthPct ?? null });
  for (const v of hr) r(v.key).resting_hr = v.value.restingHeartRate;
  for (const v of sleep) { const s: any = v.value; Object.assign(r(v.key), { sleep_score: s.sleepScore ?? null, sleep_min: s.totalDurationMinutes ?? null, deep_min: s.deepMinutes ?? null, rem_min: s.remMinutes ?? null, efficiency: s.efficiencyPct ?? null }); }
  for (const v of steps) r(v.key).steps = v.value.steps;
  for (const v of body) Object.assign(r(v.key), { weight_lb: v.value.weight_lb, weight_change_lb: v.value.deltaLb });
  for (const v of work) Object.assign(r(v.key), { commits: v.value.commits, last_commit_min: v.value.lastCommitMinute, late_commits: v.value.lateNightCommits });
  for (const v of weather) Object.assign(r(v.key), { temp_mean_f: v.value.tempMeanF, pressure_hpa: v.value.pressureMeanHpa });
  return [...rows.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

const TOOLS: Anthropic.Tool[] = [
  { name: 'run_python',
    description: `Check a hypothesis against ${settings.operatorName}\'s Ultrahuman-era history. A pandas DataFrame \`df\` (index = date) holds ONLY ${his} signals\' authoritative series: hrv_7d_avg, hrv_30d_avg, hrv_week_vs_month_pct (from 2026-09-15), resting_hr, sleep_score, sleep_min, deep_min, rem_min, efficiency, steps, weight_lb, weight_change_lb, commits, last_commit_min (minutes after the work day\'s midnight; >1440 = after midnight), late_commits, temp_mean_f, pressure_hpa. Print what you need.`,
    input_schema: { type: 'object', properties: { purpose: { type: 'string' }, code: { type: 'string' } }, required: ['purpose', 'code'] } },
  { name: 'report_today',
    description: 'The finished read for this morning.',
    input_schema: { type: 'object', properties: {
      headline: { type: 'string', description: 'one sentence: the single most useful thing about today' },
      whats_different: { type: 'array', items: { type: 'string' }, description: `what is actually different from ${his} normal, per ${his} signals (averages, threshold states, notability) — empty if nothing is` },
      why: { type: 'array', items: { type: 'object', properties: { explanation: { type: 'string' }, evidence: { type: 'string', description: 'the numbers, from the inputs or code you ran' }, confidence: { type: 'string', enum: ['low', 'medium', 'high'] } }, required: ['explanation', 'evidence', 'confidence'] } },
      today: { type: 'string', description: `what it means for today, tied to ${his} calendar / work / plans` },
      not_enough_data: { type: 'string', description: 'what you could not tell yet, and what would settle it' } },
      required: ['headline', 'whats_different', 'why', 'today', 'not_enough_data'] } },
];

export function todaySystem(inputs: TodayInputs, historyDays: number, maxTurns: number): string {
  return `You are Rupert, ${settings.operatorName}'s personal assistant. It is the morning of ${inputs.date}. ${settings.operatorName} has already looked at ${his} ring app: ${he('knows')} last night's sleep score, stages, HRV and heart rate. Do not repeat those back to ${him}.

YOUR JOB: tell ${him} what ${he()} can't see on ${his} own.
1. Is anything actually different from ${his} normal? Judge that ONLY from ${his} own system's outputs below: the HRV signal's 7-day and 30-day AVERAGES, the threshold scripts' rule STATES, and the NOTABILITY verdicts (computed against ${his} own baselines). If nothing is firing and nothing is notable, say so plainly. A normal night is a valid answer.
2. If something moved, or a pattern is building over the last days, say WHY, connecting domains ${he()} wouldn't connect ${himself}: yesterday's work (commits, how late), activity, weight change, weather, sleep timing.
3. Say what it means for TODAY, using ${his} calendar and work.

RULES
- Use only the values given here, or ones you compute from the history table. Never use or invent a single-night HRV reading. Never build your own HRV baseline: ${his} system's 7-day/30-day averages ARE the baseline.
- History (${historyDays} days, Ultrahuman era) is evidence for today's read only. Use it to check whether something today has happened before and what followed. Do not go exploring it for its own sake.
- Say how much history backs each claim (e.g. "3 of the last 4 times…"). If the history is too thin, say "not enough data yet".
- Plain language. ${settings.operatorName} reads this at ${settings.readTime}.
- Up to ${maxTurns} run_python checks, then call report_today exactly once.

THIS MORNING'S INPUTS (authoritative outputs of ${his} signals):
${JSON.stringify(inputs, null, 1)}`;
}

export interface TodayRun {
  version: string; date: string; model: string; durationMs: number; inputs: TodayInputs;
  report: Record<string, unknown> | null; turns: { turn: number; tool: string; purpose?: string; output: string }[];
  usage: { input_tokens: number; output_tokens: number; calls: number }; correlationIds: string[]; error?: string;
}

export async function runToday(opts: { date: string; maxTurns?: number; model?: string; runMode?: 'eval' | 'production' }): Promise<TodayRun> {
  const started = Date.now(); const maxTurns = opts.maxTurns ?? 6; const model = opts.model ?? MINER_MODEL;
  const [inputs, history] = await Promise.all([gatherToday(opts.date), todayHistory(opts.date)]);
  const cols = [...new Set(history.flatMap(r => Object.keys(r)))];
  const histJson = JSON.stringify({ columns: cols, data: history.map(r => cols.map(c => (r as any)[c] ?? null)) });
  const prelude = `import json as _j, numpy as np, pandas as pd\nfrom scipy import stats\n_M=inputs["matrix"]\ndf=pd.DataFrame(_M["data"],columns=_M["columns"]);df["date"]=pd.to_datetime(df["date"]);df=df.set_index("date").sort_index()\n`;
  const system = todaySystem(inputs, history.length, maxTurns);
  const run: TodayRun = { version: TODAY_VERSION, date: opts.date, model, durationMs: 0, inputs, report: null, turns: [], usage: { input_tokens: 0, output_tokens: 0, calls: 0 }, correlationIds: [] };
  const session = `today-${opts.date}-${randomUUID().slice(0, 8)}`;
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `Give me this morning's read for ${opts.date}.` }];
  let checks = 0;
  try {
    for (let call = 0; call < maxTurns + 3 && !run.report; call++) {
      const res = await lensCall(MINER_SURFACE, { intent: MINER_INTENT, system, messages, tools: TOOLS, model, maxTokens: 16000, timeoutMs: 240_000,
        correlationId: `${session}-${call}`, runMode: opts.runMode ?? 'eval', billingIntent: 'personal-research',
        substrate: { 'cohort.miner_version': TODAY_VERSION, 'grounding.as_of': opts.date, 'grounding.miner_session': session, 'grounding.turn': call, 'swarm.trigger_kind': 'event' } });
      run.usage.calls++; run.correlationIds.push(res.correlationId);
      run.usage.input_tokens += res.usage?.input_tokens ?? 0; run.usage.output_tokens += res.usage?.output_tokens ?? 0;
      if (!res.ok) throw new Error(res.lensError ?? 'LLM call failed');
      const content = res.content as Anthropic.ContentBlock[];
      messages.push({ role: 'assistant', content: content as any });
      const uses = content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (!uses.length) { messages.push({ role: 'user', content: 'Call report_today now.' }); continue; }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        const input: any = u.input ?? {}; let out: string;
        if (u.name === 'report_today') { run.report = input; out = 'done'; }
        else if (u.name === 'run_python') {
          checks++;
          if (checks > maxTurns) out = 'Check budget spent — call report_today now.';
          else {
            const r = await runInlinePython(prelude + String(input.code ?? ''), {matrix:JSON.parse(histJson)}, 90, {surface:MINER_SURFACE, turn:`${session}-${call}`}).catch((e: any) => ({ ok: false, logs: [], result: null, durationMs: 0, error: String(e?.message ?? e) }));
            out = (r.ok ? (r.logs ?? []).join('\n') || '(no output)' : `ERROR: ${r.error}\n${(r.logs ?? []).slice(-10).join('\n')}`).slice(0, 5000);
          }
        } else out = `unknown tool ${u.name}`;
        run.turns.push({ turn: run.turns.length + 1, tool: u.name, purpose: input.purpose, output: out });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: out });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e: any) { run.error = String(e?.message ?? e).slice(0, 400); }
  run.durationMs = Date.now() - started;
  return run;
}
