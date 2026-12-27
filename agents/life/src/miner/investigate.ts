import { settings } from '../profile/settings';
import { he } from '../profile/pronouns';
import { randomUUID } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { lensCall } from '../platform/lens-call';
import { runInlinePython } from '../platform/sandbox-client';
import { SignalReader } from '../signals/reader';
import { MINER_INTENT, MINER_MODEL, MINER_SURFACE } from './miner';
import { themeOf, type Lead } from './leads';
import { getOperatorProfile, formatProfile } from '../profile/operator';
import { costUsd, type Budget } from './budget';
import { formatRecentVisits, type RecentVisits } from './recent-visits';
import { cap } from './writer';
import { FAMILY_IDENTITY } from '../otto/person-title';
import { findRecentThemeFinding, type ThemeFinding } from './record';

export const INVESTIGATOR_VERSION = 'miner-investigator-v3';

export const LLM_RETRIES = 2;
export const RETRY_WAIT_MS = [2_000, 6_000];

export async function authoritativeSeries(date: string): Promise<Record<string, unknown>[]> {
  const uh = { from: settings.nextRingFrom, to: date };
  const [hrv, hr, sleep, steps, body, sam, work, weather, cal] = await Promise.all([
    SignalReader.series('hrv', { from: settings.cleanStart, to: date }), SignalReader.series('heart-rate', uh), SignalReader.series('sleep', uh),
    SignalReader.series('steps', { from: settings.phoneStepsFrom, to: date }), SignalReader.series('body', { from: settings.historyFrom, to: date }),
    SignalReader.series('samsung-health', { from: settings.historyFrom, to: date }),
    SignalReader.daily('work-activity', { from: settings.workFrom, to: date }), SignalReader.daily('weather', { from: settings.phoneStepsFrom, to: date }),
    SignalReader.daily('calendar', { from: settings.calendarFrom, to: date }),
  ]);
  const rows = new Map<string, Record<string, unknown>>();
  const r = (d: string) => { let x = rows.get(d); if (!x) { x = { date: d }; rows.set(d, x); } return x; };
  for (const v of sam) if (v.value.weightLb != null) Object.assign(r(v.key), { weight_lb: v.value.weightLb, weight_source: 'samsung-health' });
  for (const v of body) Object.assign(r(v.key), { weight_lb: v.value.weight_lb ?? (r(v.key).weight_lb as any) ?? null, body_fat_pct: v.value.body_fat, weight_change_lb: v.value.deltaLb, weight_source: 'scale' });
  for (const v of hrv) Object.assign(r(v.key), { hrv_nightly: v.value.nightlyHrvMs ?? null, hrv_7d_avg: v.value.sevenDayBaselineMs ?? null, hrv_30d_avg: v.value.thirtyDayBaselineMs ?? null, hrv_week_vs_month_pct: v.value.weekVsMonthPct ?? null });
  for (const v of hr) r(v.key).resting_hr = v.value.restingHeartRate;
  for (const v of sleep) {
    const s: any = v.value; const e = s.hoursEdited;
    Object.assign(r(v.key), { sleep_score: s.sleepScore ?? null, sleep_min: s.totalDurationMinutes ?? null, deep_min: s.deepMinutes ?? null, rem_min: s.remMinutes ?? null,
      sleep_hours_edited: e ? [e.start && 'start', e.end && 'end'].filter(Boolean).join('+') : null });
  }
  for (const v of steps) r(v.key).steps = v.value.steps;
  for (const v of sam) if (v.key < settings.phoneStepsFrom && v.value.steps != null) r(v.key).steps = v.value.steps;
  for (const v of work) Object.assign(r(v.key), { commits: v.value.commits, last_commit_min: v.value.lastCommitMinute, late_commits: v.value.lateNightCommits });
  for (const v of weather) Object.assign(r(v.key), { temp_mean_f: v.value.tempMeanF });
  for (const v of cal) Object.assign(r(v.key), { calendar_events: v.value.events, calendar_min: v.value.timedMinutes });
  return [...rows.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

const COLUMNS_HELP = settings.seriesHelp;

const TOOLS: Anthropic.Tool[] = [
  { name: 'get_series', description: `Daily values of chosen metrics over a date range (compact table). Metrics: ${COLUMNS_HELP}.`,
    input_schema: { type: 'object', properties: { metrics: { type: 'array', items: { type: 'string' } }, from: { type: 'string' }, to: { type: 'string' } }, required: ['metrics', 'from', 'to'] } },
  { name: 'get_life_events', description: `Things ${settings.operatorName} has told Rupert happened (illness, pain, travel, work crunch…), with dates.`,
    input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'run_python', description: `Test a hypothesis. A pandas DataFrame \`df\` (index = date) holds the same series (${COLUMNS_HELP}); numpy as np, scipy.stats as stats. Print what you need.`,
    input_schema: { type: 'object', properties: { purpose: { type: 'string' }, code: { type: 'string' } }, required: ['purpose', 'code'] } },
  { name: 'finish', description: 'Your finding for this lead.',
    input_schema: { type: 'object', properties: {
      finding: { type: 'string', description: 'plain language: what is going on, and whether it matters' },
      evidence: { type: 'string', description: 'the numbers behind it, and how many past cases support it' },
      today: { type: 'string', description: `what it means for ${settings.operatorName} today / this week` },
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
      open_questions: { type: 'string', description: 'what the data cannot explain yet — for the record; it is NOT asked' },
      [settings.operatorQuestionKey]: { type: ['string', 'null'] as any, description: `null unless ${settings.possessivePronoun} answer would change what ${settings.subjectPronoun} should do TODAY and nothing in ${settings.possessivePronoun} data can settle it — then the one short question. Never to confirm your hypothesis.` } },
      required: ['finding', 'evidence', 'today', 'confidence', 'open_questions', settings.operatorQuestionKey] } },
];

export interface FollowUp { previousFinding: Record<string, unknown>; operatorAnswer: string }

export function investigatorSystem(lead: Lead, date: string, ctx: { profile: string; lifeEvents: string; dayLoad?: string; recentVisits?: RecentVisits | null; followUp?: FollowUp; priorFinding?: ThemeFinding | null } = { profile: '', lifeEvents: '' }): string {
  const follow = ctx.followUp ? `

FOLLOW-UP: you investigated this lead earlier and asked ${settings.operatorName} questions. Your earlier finding:
${JSON.stringify(ctx.followUp.previousFinding, null, 1)}

${settings.operatorName.toUpperCase()}'S ANSWER (${settings.possessivePronoun} own words):
"${ctx.followUp.operatorAnswer}"

Finish the analysis with ${settings.possessivePronoun} answer: check what it explains in the data, revise your finding where it changes, and say plainly what is now explained and what is still open.` : '';
  const prior = ctx.priorFinding ? `

PRIOR FINDING for this theme, from ${ctx.priorFinding.date}:
Finding: ${ctx.priorFinding.finding}
Evidence: ${ctx.priorFinding.evidence}
Open questions: ${ctx.priorFinding.open_questions}

Say plainly what has changed in the data since ${ctx.priorFinding.date}, whether this finding still holds, and keep its open questions alive — carry them forward rather than dropping them.` : '';
  return `You are Rupert, ${settings.operatorName}'s personal assistant, investigating one thing in ${settings.possessivePronoun} data on the morning of ${date}:

LEAD: ${lead.summary}
(${JSON.stringify(lead.facts)})

What ${settings.operatorName} wants from you: understand it. Is this meaningful or noise? What is driving it? What does it connect to — yesterday's work (load, how late), activity, sleep, weight trend, weather, calendar, things ${he('has')} told you (life events)? What does it mean for ${settings.objectPronoun} today and this week? Every metric ${settings.subjectPronoun} already saw this morning is fair evidence — use it.

Ground truth is ${settings.possessivePronoun} own system: the signal averages, threshold states and notability values. Use ${settings.possessivePronoun} history to see whether this has happened before, how fast it is moving, and what followed. Dig until you can explain it, then COMMIT: your best explanation and how sure you are, and name plainly what is still unexplained. Don't hand the conclusion back as a question — ${settings.operatorQuestionKey} stays null unless ${settings.possessivePronoun} answer would change what ${settings.subjectPronoun} should do today and nothing in ${settings.possessivePronoun} data can settle it.

How hard ${settings.subjectPronoun} worked is a cause to weigh, not a footnote: YESTERDAY'S LOAD below sums every kind of work (meetings, client comms, tickets, code); a lot of one kind is still a full day, and pushed commits alone never say a day was light. A reading inside ${settings.possessivePronoun} normal range is not a finding — say so in a sentence and finish.

${FAMILY_IDENTITY}

Speak plainly; ${he('reads')} this at ${settings.briefReadTime}. When you're done, call finish.

WHO ${settings.operatorName.toUpperCase()} IS (${settings.possessivePronoun} profile — ${settings.possessivePronoun} goals and patterns decide what matters):
${ctx.profile}

WHAT ${he('has').toUpperCase()} TOLD YOU HAPPENED (life events, dates approximate where noted):
${ctx.lifeEvents}

${ctx.dayLoad ?? "YESTERDAY'S LOAD: not available."}

${formatRecentVisits(ctx.recentVisits)}${follow}${prior}`;
}

export interface Investigation {
  version: string; date: string; lead: Lead; model: string; durationMs: number;
  finding: Record<string, unknown> | null; turns: { turn: number; tool: string; input: unknown; output: string }[];
  usage: { input_tokens: number; output_tokens: number; calls: number }; costUsd: number;
  retries: number; stoppedBy?: 'budget' | 'deadline'; error?: string;

  theme: string;

  priorFindingDate: string | null;
}

export interface InvestigateOpts {
  date: string; maxCalls?: number; model?: string; runMode?: 'eval' | 'production'; followUp?: FollowUp;

  budget?: Budget;

  deadlineMs?: number;

  sleep?: (ms: number) => Promise<void>;

  rows?: Record<string, unknown>[];

  dayLoad?: string;

  recentVisits?: RecentVisits | null;

  priorFinding?: ThemeFinding | null;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function investigate(lead: Lead, opts: InvestigateOpts): Promise<Investigation> {
  const started = Date.now(); const model = opts.model ?? MINER_MODEL; const maxCalls = opts.maxCalls ?? 12;
  const rows = opts.rows ?? await authoritativeSeries(opts.date);
  const cols = [...new Set(rows.flatMap(x => Object.keys(x)))];
  const json = JSON.stringify({ columns: cols, data: rows.map(x => cols.map(c => (x as any)[c] ?? null)) });
  const prelude = `import json as _j, numpy as np, pandas as pd\nfrom scipy import stats\n_M=inputs["matrix"]\ndf=pd.DataFrame(_M["data"],columns=_M["columns"]);df["date"]=pd.to_datetime(df["date"]);df=df.set_index("date").sort_index()\n`;
  const theme = typeof (lead.facts as any)?.theme === 'string' ? (lead.facts as any).theme as string : themeOf(lead);
  const priorFinding = opts.priorFinding !== undefined ? opts.priorFinding : await findRecentThemeFinding(opts.date, theme).catch(() => null);
  const out: Investigation = { version: INVESTIGATOR_VERSION, date: opts.date, lead, model, durationMs: 0, finding: null, turns: [], usage: { input_tokens: 0, output_tokens: 0, calls: 0 }, costUsd: 0, retries: 0, theme, priorFindingDate: priorFinding?.date ?? null };
  const session = `invest-${opts.date}-${randomUUID().slice(0, 8)}`;
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: 'Investigate this lead.' }];
  const [profile, events] = await Promise.all([getOperatorProfile(), SignalReader.current('life-events').catch(() => null)]);
  const lifeEvents = (events?.value.events ?? []).filter(e => e.start <= opts.date)
    .map(e => `- ${e.start}${e.end ? ` → ${e.end}` : ' → ongoing'} [${e.kind}${e.severity ? `, severity ${e.severity}` : ''}] ${e.label}${e.note ? ` (${e.note})` : ''}`).join('\n') || '- none';
  const system = investigatorSystem(lead, opts.date, { profile: formatProfile(profile), lifeEvents, dayLoad: opts.dayLoad, recentVisits: opts.recentVisits, followUp: opts.followUp, priorFinding });
  try {
    for (let call = 0; call < maxCalls && !out.finding; call++) {
      const left = opts.deadlineMs != null ? opts.deadlineMs - Date.now() : Infinity;
      const wrap = call === maxCalls - 1 ? 'turns' : opts.budget?.exhausted ? 'budget' : left < 75_000 ? 'deadline' : null;
      const last = wrap != null;
      if (wrap === 'budget' || wrap === 'deadline') out.stoppedBy = wrap;
      if (last) {
        const text = wrap === 'budget' ? "Today's investigation budget is spent — call finish now with what you have." : 'Out of time — call finish now with what you have.';
        const tail = messages[messages.length - 1];
        if (tail.role === 'user' && Array.isArray(tail.content)) (tail.content as any[]).push({ type: 'text', text });
        else if (tail.role === 'user') tail.content = `${tail.content}\n\n${text}`;
        else messages.push({ role: 'user', content: text });
      }
      const timeoutMs = Math.max(20_000, Math.min(240_000, left - 5_000));
      let res: Awaited<ReturnType<typeof lensCall>> | null = null;
      for (let attempt = 0; attempt <= LLM_RETRIES; attempt++) {
        res = await lensCall(MINER_SURFACE, { intent: MINER_INTENT, system, messages, tools: TOOLS, model, maxTokens: 16000, timeoutMs,
          correlationId: `${session}-${call}${attempt ? `-r${attempt}` : ''}`, runMode: opts.runMode ?? 'eval', billingIntent: 'personal-research',
          substrate: { 'cohort.miner_version': INVESTIGATOR_VERSION, 'grounding.as_of': opts.date, 'grounding.miner_session': session, 'grounding.turn': call, 'grounding.lead': lead.id, 'grounding.theme': theme, ...(priorFinding ? { 'grounding.prior_finding_date': priorFinding.date } : {}), 'grounding.recent_visits': cap(formatRecentVisits(opts.recentVisits), 1500), 'swarm.trigger_kind': 'event' } })
          .catch((e: any) => ({ ok: false, lensError: String(e?.message ?? e), content: [], usage: { input_tokens: 0, output_tokens: 0 } } as any));
        const c = costUsd(res!.usage ?? {});
        out.costUsd += c; opts.budget?.add(c);
        out.usage.calls++; out.usage.input_tokens += res!.usage?.input_tokens ?? 0; out.usage.output_tokens += res!.usage?.output_tokens ?? 0;
        if (res!.ok || attempt === LLM_RETRIES || (opts.deadlineMs != null && opts.deadlineMs - Date.now() < 30_000)) break;
        out.retries++;
        await (opts.sleep ?? sleep)(RETRY_WAIT_MS[attempt] ?? 6_000);
      }
      if (!res!.ok) throw new Error(`${res!.lensError ?? 'LLM call failed'} (after ${out.retries} retr${out.retries === 1 ? 'y' : 'ies'})`);
      const content = res!.content as Anthropic.ContentBlock[];
      messages.push({ role: 'assistant', content: content as any });
      const uses = content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (!uses.length) { if (!last) messages.push({ role: 'user', content: 'Keep digging with a tool, or call finish.' }); continue; }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        const input: any = u.input ?? {}; let o: string;
        if (u.name === 'finish') { out.finding = input; o = 'done'; }
        else if (u.name === 'get_series') {
          const ms: string[] = (input.metrics ?? []).filter((m: string) => cols.includes(m));
          const sel = rows.filter(x => String(x.date) >= String(input.from) && String(x.date) <= String(input.to)).filter(x => ms.some(m => x[m] != null));
          o = sel.length ? ['date,' + ms.join(','), ...sel.map(x => [x.date, ...ms.map(m => x[m] ?? '')].join(','))].join('\n').slice(0, 6000) : '(no values in that range)';
        } else if (u.name === 'get_life_events') {
          o = JSON.stringify((await SignalReader.current('life-events').catch(() => null))?.value.events ?? []) || '[]';
          if (o === '[]') o = 'none logged yet';
        } else if (u.name === 'run_python') {
          const r = await runInlinePython(prelude + String(input.code ?? ''), {matrix:JSON.parse(json)}, 90, {surface:MINER_SURFACE, turn:`${session}-${call}`}).catch((e: any) => ({ ok: false, logs: [], result: null, durationMs: 0, error: String(e?.message ?? e) }));
          o = (r.ok ? (r.logs ?? []).join('\n') || '(no output)' : `ERROR: ${r.error}\n${(r.logs ?? []).slice(-10).join('\n')}`).slice(0, 5000);
        } else o = `unknown tool ${u.name}`;
        out.turns.push({ turn: out.turns.length + 1, tool: u.name, input, output: o });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: o });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e: any) { out.error = String(e?.message ?? e).slice(0, 400); }
  out.durationMs = Date.now() - started;
  return out;
}
