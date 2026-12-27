import { settings } from '../profile/settings';
import { capital, he, himself } from '../profile/pronouns';
import { createHash, randomUUID } from 'crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { lensCall } from '../platform/lens-call';
import { runInlinePython } from '../platform/sandbox-client';
import { buildFeatureMatrix, matrixCoverage, MATRIX_COLUMNS, SAMSUNG_RING_START, SAMSUNG_RING_END, UH_CLEAN_HRV_FROM, type MatrixRow } from '../analysis/feature-matrix';
import { SignalReader } from '../signals/reader';

export const MINER_INTENT = 'life-insight-miner';
export const MINER_VERSION = 'miner-v1';
export const MINER_MODEL = 'claude-opus-5-5';
export const MINER_SURFACE = 'life.insight-miner-v1';

export interface MinedInsight {
  title: string; claim: string; domains: string[]; kind: string;
  evidence: { method: string; n: string; effect: string; uncertainty: string; code_turn: number };
  robustness: string; confounders: string; refutation: string;
  prediction: { statement: string; horizon_days: number; metric: string };
  actionability: string; novelty: string; confidence: 'low' | 'medium' | 'high';
}

export interface MinerRun {
  version: string; model: string; asOf: string; includeLifeEvents: boolean; startedAt: string; durationMs: number;
  matrix: { rows: number; first: string | null; last: string | null; sha: string };
  insights: MinedInsight[]; finishSummary: string | null;
  turns: { turn: number; tool: string; input: unknown; output: string; ms: number }[];
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; calls: number };
  correlationIds: string[]; stopReason: 'finished' | 'turn-budget' | 'error'; error?: string;
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'run_python',
    description: 'Run Python in the sandbox. A pandas DataFrame `df` (index = date, one row per day, columns per the data dictionary) is preloaded, plus numpy as np, pandas as pd, scipy.stats as stats, statsmodels.api as sm. Print what you need (output is truncated to ~6,000 chars). Each call starts fresh — re-derive anything you need.',
    input_schema: { type: 'object', properties: {
      purpose: { type: 'string', description: 'the hypothesis or check this code tests' },
      code: { type: 'string' } }, required: ['purpose', 'code'] },
  },
  {
    name: 'record_insight',
    description: `Record ONE insight that survived testing. Only things ${settings.operatorName} would not see by scanning ${settings.possessivePronoun} apps. Every number must come from code you ran this session.`,
    input_schema: { type: 'object', properties: {
      title: { type: 'string' }, claim: { type: 'string', description: 'one or two plain sentences, natural units' },
      domains: { type: 'array', items: { type: 'string' }, description: 'e.g. work, sleep, hrv, activity, weather, solar, location, body' },
      kind: { type: 'string', enum: ['lagged-effect', 'threshold', 'interaction', 'regime-change', 'anomaly-in-context', 'precursor', 'other'] },
      evidence: { type: 'object', properties: {
        method: { type: 'string' }, n: { type: 'string' }, effect: { type: 'string' }, uncertainty: { type: 'string' },
        code_turn: { type: 'integer', description: 'the run_python turn number whose output supports this' } },
        required: ['method', 'n', 'effect', 'uncertainty', 'code_turn'] },
      robustness: { type: 'string', description: 'which checks it survived (era split, weekday control, leave-one-out, permutation, FDR…)' },
      confounders: { type: 'string' }, refutation: { type: 'string', description: 'what result would show this is wrong' },
      prediction: { type: 'object', properties: { statement: { type: 'string' }, horizon_days: { type: 'integer' }, metric: { type: 'string' } },
        required: ['statement', 'horizon_days', 'metric'] },
      actionability: { type: 'string' }, novelty: { type: 'string', description: `why ${settings.operatorName} would not see this ${himself}` },
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] } },
      required: ['title', 'claim', 'domains', 'kind', 'evidence', 'robustness', 'confounders', 'refutation', 'prediction', 'actionability', 'novelty', 'confidence'] },
  },
  {
    name: 'finish',
    description: 'End the session: a short summary of what you tested, what held up, and what needs more data.',
    input_schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
  },
];

export function minerSystem(ctx: {
  asOf: string; coverage: ReturnType<typeof matrixCoverage>; rows: number; maxTurns: number;
  lifeEvents: { kind: string; label: string; start: string; end: string | null }[] | null;
}): string {
  const dict = Object.entries(MATRIX_COLUMNS)
    .map(([k, d]) => { const c = ctx.coverage[k]; return `- ${k}: ${d}${c ? ` [${c.n} days${c.first ? `, ${c.first} → ${c.last}` : ''}]` : ''}`; }).join('\n');
  const events = ctx.lifeEvents == null ? 'Hidden for this run (blind replay).'
    : ctx.lifeEvents.length ? ctx.lifeEvents.map(e => `- ${e.start}${e.end ? ` → ${e.end}` : ' → ongoing'}: [${e.kind}] ${e.label}`).join('\n') : '- none labelled yet';
  return `You are Rupert's INSIGHT MINER. Rupert is ${settings.operatorName}'s personal assistant. ${settings.operatorName} is one person; below is ${ctx.rows} days of ${settings.possessivePronoun} life as one table. Today is ${ctx.asOf} — you see nothing after it.

${settings.minerContext}Your job is to be MORE AWARE than ${he('is')}: find relationships ${settings.subjectPronoun} cannot see by looking at one app on one morning — across domains, across lags, in thresholds and interactions, regime changes, anomalies that only make sense in context, early precursors. Big-data crunching, not parroting.

NOT INSIGHTS: restating a metric or a trend ${settings.subjectPronoun} can see in the app; generic wellness advice; a correlation with no lag/threshold/context that any chart would show; anything the data cannot support.

METHOD — for every idea: hypothesize → test it with code → stress it → record it only if it survives.
- Prefer within-person designs: event studies ("the nights after ${settings.possessivePronoun} top-10% commit days vs all other nights"), matched comparisons, lagged regressions with weekday controls — over raw correlations on tiny n.
- Lags: work day D (05:00 rollover) → the night that ENDS on D+1 (sleep/ring metrics are keyed by WAKE day). State the lag you tested.
- DEVICE ERAS: ring metrics (sleep_*, bed/wake) came from a Samsung Galaxy Ring (${SAMSUNG_RING_START} → ${SAMSUNG_RING_END}) and then an Ultrahuman ring (HRV usable from ${UH_CLEAN_HRV_FROM}). ${capital(he())} never wore both. Standardize within era (z-score per era) or analyse eras separately — a level difference between eras is the DEVICE, never a change in ${settings.operatorName}.
- Coverage differs by column (see the dictionary). Many cross-domain joins only exist Apr–Oct 2026; say the n you actually had.
- Multiple comparisons: if you scan many pairs, correct (Benjamini–Hochberg) or report how many you tried. A single p<0.05 among dozens is noise.
- Report effect sizes in natural units with n and uncertainty (e.g. "nights after ≥100-commit days: sleeping HRV 9 ms lower, n=21 vs 88, bootstrap 95% CI 3–15 ms").
- Missing values are NO DATA, never zero. Never invent a number — every figure must come from code you ran.
- "Not enough data yet" is an honest, useful answer: say what would settle it.

DATA DICTIONARY (column: meaning [coverage]):
${dict}

${settings.operatorName.toUpperCase()}'S LABELLED EVENTS (ground truth ${settings.subjectPronoun} provided):
${events}

BUDGET: up to ${ctx.maxTurns} tool calls. Spend most of them testing. Record 0–5 insights (quality over quantity; zero is acceptable if nothing survives), then call finish. Start by profiling the data, then go hunting.`;
}

const PRELUDE = `import json as _json, numpy as np, pandas as pd
from scipy import stats
try:
    import statsmodels.api as sm
except Exception:
    sm = None
_M = inputs["matrix"]
df = pd.DataFrame(_M["data"], columns=_M["columns"])
df["date"] = pd.to_datetime(df["date"])
df = df.set_index("date").sort_index()
`;

const clip = (s: string, n = 6000) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s);

export async function runMiner(opts: {
  asOf: string; maxTurns?: number; model?: string; includeLifeEvents?: boolean; runMode?: 'eval' | 'production' | 'replay';
  onTurn?: (t: MinerRun['turns'][number]) => void;
  llm?: (req: Parameters<typeof lensCall>[1]) => ReturnType<typeof lensCall>; python?: typeof runInlinePython; matrix?: MatrixRow[];

  sleep?: (ms: number) => Promise<void>;
}): Promise<MinerRun> {
  const wait = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const started = Date.now();
  const maxTurns = opts.maxTurns ?? 20;
  const model = opts.model ?? MINER_MODEL;
  const llm = opts.llm ?? (async (req) => await lensCall(MINER_SURFACE, { ...req, callSiteDepth: 1 })), python = opts.python ?? runInlinePython;
  const includeLifeEvents = opts.includeLifeEvents ?? true;
  const rows = opts.matrix ?? await buildFeatureMatrix({ asOf: opts.asOf, includeLifeEvents });
  const columns = Object.keys(MATRIX_COLUMNS);
  const matrixJson = JSON.stringify({ columns, data: rows.map(r => columns.map(c => r[c] ?? null)) });
  const sha = createHash('sha256').update(matrixJson).digest('hex').slice(0, 16);
  const lifeEvents = includeLifeEvents
    ? ((await SignalReader.current('life-events').catch(() => null))?.value.events ?? []).filter(e => e.start <= opts.asOf).map(e => ({ kind: e.kind, label: e.label, start: e.start, end: e.end }))
    : null;
  const system = minerSystem({ asOf: opts.asOf, coverage: matrixCoverage(rows), rows: rows.length, maxTurns, lifeEvents });

  const run: MinerRun = {
    version: MINER_VERSION, model, asOf: opts.asOf, includeLifeEvents, startedAt: new Date(started).toISOString(), durationMs: 0,
    matrix: { rows: rows.length, first: (rows[0]?.date as string) ?? null, last: (rows[rows.length - 1]?.date as string) ?? null, sha },
    insights: [], finishSummary: null, turns: [], usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, calls: 0 },
    correlationIds: [], stopReason: 'turn-budget',
  };
  const sessionId = `miner-${opts.asOf}-${randomUUID().slice(0, 8)}`;
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `Mine ${settings.operatorName}'s data as of ${opts.asOf}. Begin.` }];
  let toolCalls = 0;

  try {
    for (let call = 0; call < maxTurns + 4 && run.stopReason !== 'finished'; call++) {
      const ask = () => llm({
        intent: MINER_INTENT, system, messages, tools: TOOLS, model, maxTokens: 16000, timeoutMs: 240_000,
        correlationId: `${sessionId}-${call}`, runMode: opts.runMode ?? 'eval', billingIntent: 'personal-research',
        substrate: {
          'cohort.miner_version': MINER_VERSION, 'grounding.as_of': opts.asOf, 'grounding.miner_session': sessionId,
          'grounding.matrix_sha': sha, 'grounding.matrix_rows': rows.length, 'grounding.turn': call,
          'cohort.life_events_visible': String(includeLifeEvents), 'swarm.trigger_kind': 'event',
        },
      });
      let res = await ask().catch(async (e: any) => { await wait(5000); return ask().catch(() => { throw e; }); });
      if (!res.ok) { await wait(5000); res = await ask(); }
      run.usage.calls++; run.correlationIds.push(res.correlationId);
      run.usage.input_tokens += res.usage?.input_tokens ?? 0; run.usage.output_tokens += res.usage?.output_tokens ?? 0;
      run.usage.cache_read_input_tokens += res.usage?.cache_read_input_tokens ?? 0;
      if (!res.ok) throw new Error(`miner LLM call failed: ${res.lensError ?? 'unknown'}`);
      const content = res.content as Anthropic.ContentBlock[];
      messages.push({ role: 'assistant', content: content as any });
      const uses = content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (!uses.length) { messages.push({ role: 'user', content: 'Continue: test a hypothesis with run_python, record what survives, or call finish.' }); continue; }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        const t0 = Date.now(); let out = '';
        const input: any = u.input ?? {};
        if (u.name === 'run_python') {
          toolCalls++;
          if (toolCalls > maxTurns) out = 'Tool budget spent — record what survived and call finish now.';
          else {
            const exec = () => python(PRELUDE + String(input.code ?? ''), {matrix:JSON.parse(matrixJson)}, 120, {surface:MINER_SURFACE, turn:`${sessionId}-${call}`});
            const r = await exec().catch(async () => { await wait(3000); return exec(); })
              .catch((e: any) => ({ ok: false, result: null, logs: [], durationMs: 0, error: `sandbox unreachable: ${e?.message ?? e} — simplify or retry` }));
            out = r.ok ? clip([...(r.logs ?? []), r.result != null ? `result = ${JSON.stringify(r.result)}` : ''].filter(Boolean).join('\n') || '(no output — print what you need)')
              : clip(`ERROR: ${r.error ?? 'sandbox error'}\n${(r.logs ?? []).slice(-20).join('\n')}`);
          }
        } else if (u.name === 'record_insight') {
          run.insights.push(input as MinedInsight); out = `recorded insight #${run.insights.length}`;
        } else if (u.name === 'finish') {
          run.finishSummary = String(input.summary ?? ''); run.stopReason = 'finished'; out = 'session closed';
        } else out = `unknown tool ${u.name}`;
        const turn = { turn: run.turns.length + 1, tool: u.name, input, output: out, ms: Date.now() - t0 };
        run.turns.push(turn); opts.onTurn?.(turn);
        results.push({ type: 'tool_result', tool_use_id: u.id, content: u.name === 'run_python' ? `[turn ${turn.turn}]\n${out}` : out });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e: any) {
    run.stopReason = 'error'; run.error = String(e?.message ?? e).slice(0, 500);
  }
  run.durationMs = Date.now() - started;
  return run;
}
