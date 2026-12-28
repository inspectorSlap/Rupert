import { confirmedWake } from '../signals/confirmed-wake';
import { settings as installation } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import { flush } from '../platform/flush-context';
import * as logger from 'firebase-functions/logger';
import { createHash, randomUUID } from 'crypto';
import { lensCall } from '../platform/lens-call';

import { fireResearchAlert } from './alerts';
import { updateHypothesis, listHypotheses, type HypothesisDoc } from './projects';
import { assembleResearchContext } from '../brain/context';
import { claimOperation } from '../firestore/db';

import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';
import { scrubStoredRuleText, resolveRuleTokens } from '../scripts/threshold-render';
import { loadSolarRules } from './solar-overnight-store';
import { HERE } from '../platform/here';
import { localIso } from '../platform/local-time';
import { daysAgo, localDate } from '../utils/date';
export interface AiFindings {
  summary:        string;
  hypothesisResults: { label: string; verdict: 'supports' | 'contradicts' | 'inconclusive'; reasoning: string }[];
  novelPatterns:  string[];
  dataQuality:    'good' | 'partial' | 'poor';
}

export interface ResearchSnapshot {
  programId: string;
  date: string;
  correlations: Record<string, number>;
  anomalies: string[];
  alertsFired: string[];
  contextValues: Record<string, number | null>;
  aiFindings?:   AiFindings | null;

  overnightSolar?: {
    window: { start: string; end: string } | null;
    dayWindow?: { start: string; end: string } | null;
    rules: Record<string, any>;
    forecast?: { peakKp24h: number; issuedAt: string | null; day: string | null } | null;
  } | null;
}

export function pairedSeries(history: any[], primaryPath: string, predictorPath: string): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  for (const snap of history) {
    const pVal = snap?.contextValues?.[primaryPath];
    const predVal = snap?.contextValues?.[predictorPath];
    if (typeof pVal === 'number' && typeof predVal === 'number') pairs.push([pVal, predVal]);
  }
  return pairs;
}

export function buildCorrelationSection(correlations: Record<string, number>, history: any[], primaryPath: string): string {
  if (!Object.keys(correlations).length) {
    return `\n\n(Not enough paired history yet for correlations — fewer than 7 days on this axis. Collecting.)`;
  }
  const windowDays = new Set(history.map((h: any) => h?.date).filter(Boolean)).size;
  const lines = Object.entries(correlations).map(([k, r]) =>
    `- ${k}: r=${(r as number).toFixed(3)} (n=${pairedSeries(history, primaryPath, k).length})`);
  return `\n\nComputed Pearson correlations, HRV [${primaryPath}] vs each predictor, over a ${windowDays}-day window. Each r is computed only over the nights with BOTH values present; n is that paired-night count (it can be smaller than the window when nights lack HRV or the predictor):\n${lines.join('\n')}`;
}

export function pearsonR(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n === 0) return 0;

  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let num = 0;
  let denomX = 0;
  let denomY = 0;

  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denomX += dx * dx;
    denomY += dy * dy;
  }

  const denom = Math.sqrt(denomX * denomY);
  return denom === 0 ? 0 : num / denom;
}

export function extractContextValue(path: string, context: any): number | null {
  if (path.startsWith('env.')) {
    const parts = path.split('.');
    const adapterId = parts[1];
    const field = parts.slice(2).join('.');

    const envArray: any[] = context?.environment ?? [];
    const entry = envArray.find((e: any) => e.adapterId === adapterId);
    if (!entry) return null;

    const val = field.split('.').reduce((obj: any, key: string) => obj?.[key], entry);
    return typeof val === 'number' ? val : null;
  }

  const val = path.split('.').reduce((obj: any, key: string) => obj?.[key], context);
  return typeof val === 'number' ? val : null;
}

async function getHistoricalSnapshots(programId: string, windowDays: number): Promise<ResearchSnapshot[]> {
  const sinceStr = daysAgo(windowDays);

  const snap = await db
    .collection(COL.researchSnapshots)
    .where('programId', '==', programId)
    .where('date', '>=', sinceStr)
    .orderBy('date', 'asc')
    .get();

  return snap.docs.map(d => d.data() as ResearchSnapshot);
}

function dedupeByDate<T extends { date?: string }>(snaps: T[]): T[] {
  const ms = (r: any) => r?.createdAt?.toMillis?.() ?? (r?.createdAt?._seconds != null ? r.createdAt._seconds * 1000 : (r?.createdAt ? new Date(r.createdAt).getTime() : 0));
  const byDate = new Map<string, T>();
  for (const s of snaps) {
    const d = s.date; if (!d) continue;
    const cur = byDate.get(d);
    if (!cur || ms(s) >= ms(cur)) byDate.set(d, s);
  }
  return Array.from(byDate.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

async function getRecentSignalEvents(windowHours: number): Promise<any[]> {
  const since = admin.firestore.Timestamp.fromDate(
    new Date(Date.now() - windowHours * 60 * 60 * 1000)
  );
  const snap = await db.collection(COL.signalResults)
    .where('createdAt', '>=', since)
    .orderBy('createdAt', 'asc')
    .get();
  return snap.docs.map(d => {
    const data = d.data();
    return {
      signalName:  data.signalName,
      triggered:   data.triggered,
      firedAt:     localIso(data.createdAt, HERE) || null,
    };
  });
}

function detectAnomalies(
  key: string,
  currentValue: number,
  historicalValues: number[]
): string | null {
  if (historicalValues.length < 7) return null;

  const mean = historicalValues.reduce((a, b) => a + b, 0) / historicalValues.length;
  const variance =
    historicalValues.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / historicalValues.length;
  const std = Math.sqrt(variance);

  if (std === 0) return null;

  const zScore = Math.abs(currentValue - mean) / std;
  if (zScore > 2) {
    const direction = currentValue > mean ? 'above' : 'below';
    return `${key} is ${zScore.toFixed(1)} std deviations ${direction} 30-day mean (current=${currentValue.toFixed(2)}, mean=${mean.toFixed(2)})`;
  }

  return null;
}

function evaluateTrigger(
  trigger: string,
  contextValues: Record<string, number | null>
): boolean {
  try {
    const parts = trigger.split('&&').map(s => s.trim());
    return parts.every(part => {
      const match = part.match(/^([\w.\-]+)\s*(>=|<=|>|<|==)\s*([\d.]+)$/);
      if (!match) return false;
      const [, key, op, rawVal] = match;
      const val = contextValues[key];
      if (val === null || val === undefined) return false;
      const threshold = parseFloat(rawVal);
      switch (op) {
        case '>=': return val >= threshold;
        case '<=': return val <= threshold;
        case '>': return val > threshold;
        case '<': return val < threshold;
        case '==': return val === threshold;
        default: return false;
      }
    });
  } catch {
    return false;
  }
}

export const AI_ANALYSIS_TOOL = {
  name: 'research_findings',
  description: 'Report structured findings from this research session.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      summary: {
        type: 'string',
        description: 'One or two sentences summarising the session — what stood out.',
      },
      hypothesisResults: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label:     { type: 'string', description: 'e.g. "H1" or "H2"' },
            verdict:   { type: 'string', enum: ['supports', 'contradicts', 'inconclusive'] },
            reasoning: { type: 'string' },
          },
          required: ['label', 'verdict', 'reasoning'],
        },
      },
      novelPatterns: {
        type: 'array',
        items: { type: 'string' },
        description: 'Any unexpected correlations or patterns found outside the stated hypotheses.',
      },
      dataQuality: {
        type: 'string',
        enum: ['good', 'partial', 'poor'],
        description: 'good = all required data present; partial = some gaps; poor = insufficient data.',
      },
    },
    required: ['summary', 'hypothesisResults', 'novelPatterns', 'dataQuality'],
  },
};

export async function runAiAnalysis(program: any, context: any, signalEvents: any[], correlations: Record<string, number> = {}, history: any[] = []): Promise<AiFindings | null> {
  try {
    const rawHyps: string[] = program.hypotheses ?? (program.hypothesis ? [program.hypothesis] : []);
    const hypotheses = rawHyps.some(h => /\{fire:/i.test(String(h))) ? (rules => rawHyps.map(h => resolveRuleTokens(h, rules)))(await loadSolarRules()) : rawHyps;

    const dataSnapshot = {
      sleep: context.sleep ? {
        score:        context.sleep.sleepScore ?? null,
        durationMin:  context.sleep.totalDurationMinutes ?? context.sleep.durationMinutes ?? null,
        stages:       context.sleep.stages ?? [],
      } : null,
      hrv:  { nightly: context.hrv?.nightly ?? null, source: context.hrv?.nightly != null ? 'nightly_sleep_hrv' : 'no_data' },
      overnightSolar: context.solar ? { sleepWindow: context.solarWindow, dayBeforeWindow: context.solarDayWindow ?? null, rules: context.solar, kpForecast: context.solarForecast ?? null } : null,
    };

    const triggeredEvents = signalEvents.filter(e => e.triggered);
    const signalHistorySection = triggeredEvents.length
      ? `\n\nSignals that fired in the window (${triggeredEvents.length} — names + times only; do NOT read any values into these):\n${
          triggeredEvents.map(e => `- [${e.firedAt ?? '?'}] ${e.signalName}`).join('\n')
        }`
      : '\n\nNo signal thresholds fired during this window.';

    const systemPrompt = `You are a research analyst for ${installation.researchName}'s personal health study.
Program: "${program.title}"
Description: ${program.description ?? 'Correlating HRV with solar/geomagnetic conditions.'}
SOLAR PREDICTORS: each solar.<rule>.firingMin is the number of minutes the Solar Storm signal's rule was FIRING during that night's sleep window, under the rule's own hysteresis (fire / clear / sustain / cooldown — limits listed in overnightSolar). 0 means the condition never met its fire rule that night; it is NOT a measurement of the raw value. Read them as "how long the night was under that condition", and compare nights with vs without firing — most nights are 0.
Each solar.<rule>.dayFiringMin is the same count over the DAY BEFORE the sleep (the previous wake to sleep start, overnightSolar.dayBeforeWindow; the times of that day's fires are in each rule's dayFiredAt). An alert that fired in the preceding day belongs to the following sleep: never call a rule inactive for a night when it fired the day before — say it fired before sleep, when, and that it was clear during sleep. Null means the day before is unknown, not 0.
solarForecast.peakKp24h is the highest Kp the NOAA forecast predicted for the 24 h after the day before's last poll (overnightSolar.kpForecast, issued near bedtime): a storm on the way, which may bear on that night's sleep. It is a forecast, not an observation.
Be precise and specific. Only claim "supports" or "contradicts" when the data clearly shows it; default to "inconclusive" WITH a one-line reason when data is sparse — an honest "inconclusive" is a correct answer, never a failure.

novelPatterns discipline (W1-4' #4b, 2026-09-06): report a pattern ONLY when a QUANTITATIVE comparison across MULTIPLE days in the window supports it (e.g. "occurred on 4 of 6 nights vs a baseline of X"). Do NOT infer causal mechanisms, do NOT narrate a single night's reading as a "signature", "pattern", or "reliable" finding, and never present speculation as observation. If nothing clears that bar, return an empty novelPatterns array — that is the correct, honest output.

dataQuality: rate honestly against the window — "good" ONLY with >=7 paired days on the tested axis; "partial" when some paired data exists but fewer than 7 days; "poor" when correlations rest on <3 paired days or the predictor (e.g. Bz polarity) is unlogged for most of the window. Do not inflate.

HRV GROUNDING (${installation.operatorName}, ${installation.cleanStart}): the ONLY valid HRV values are the nightly HRV series and today's snapshot below (the grounded nightly sleep-HRV). Any number that appears anywhere else — a signal name, prior narration, your own memory — is NOT HRV data and must never be cited as an HRV value or baseline. ${installation.operatorName}'s nightly HRV baseline sits in the ~70–100 ms range; a "baseline" far outside that is a data error, never a real reading.`;
    const primaryPath = program.variables?.primary ?? 'hrv.nightly';
    const predictorPaths: string[] = program.variables?.predictors ?? [];
    const corrSection = buildCorrelationSection(correlations, history, primaryPath);
    const nightRows = history
      .filter((h: any) => typeof h?.contextValues?.[primaryPath] === 'number')
      .map((h: any) => `${h.date} | ${h.contextValues[primaryPath]} | ${predictorPaths.map(p => h.contextValues?.[p] ?? '–').join(' | ')}`);
    const nightTable = nightRows.length
      ? `\n\nPer-night series over the window (${nightRows.length} nights; date | ${primaryPath} | ${predictorPaths.join(' | ')}):\n${nightRows.join('\n')}`
      : '';
    const userMsg = `Hypotheses to test:\n${hypotheses.map((h: string, i: number) => `${i + 1}. ${h}`).join('\n')}${corrSection}${nightTable}\n\nToday's snapshot:\n${JSON.stringify(dataSnapshot, null, 2)}${signalHistorySection}\n\nTest EACH hypothesis against the multi-day CORRELATIONS + the per-night series above (the real signal) — not just today's snapshot. Return a hypothesisResults entry for EVERY listed hypothesis (H1, H2, H3, H-auto) with a verdict (supports/contradicts/inconclusive) and reasoning. Use "inconclusive" when the correlation is weak (|r|<0.2) or the window is short — but always return one entry per hypothesis, never an empty array.`;

    const lensResult = await lensCall('life.research-analysis-v1', {
      intent:        'life-research-analysis',
      system:        systemPrompt,
      user:          userMsg,
      tools:         [AI_ANALYSIS_TOOL],
      toolChoice:    { type: 'any' },
      model:         'claude-sonnet-5-5',
      maxTokens:     2048,
      correlationId: `research-${program.id}-${randomUUID().slice(0, 8)}`,
      substrate: {
        'prompt_versions.research_analysis': createHash('sha1').update(systemPrompt).digest('hex'),
        'research.program_id':               String(program.id),
        'research.hypothesis_count':         hypotheses.length,
        'research.signal_event_count':       triggeredEvents.length,
        'research.window_days':              program.windowDays ?? 30,
        'research.program_version':          createHash('sha1')
          .update(JSON.stringify({ h: hypotheses, t: program.title ?? '', d: program.description ?? '' }))
          .digest('hex').slice(0, 16),
        'grounding.hrv_source':  context?.hrv?.nightly != null ? 'nightly_sleep_hrv' : 'no_data',
        'grounding.hrv_value_ms': String(context?.hrv?.nightly ?? ''),
        'swarm.trigger_kind':                'scheduled',
      },
    });
    const parseInput = (r: any): any | null => {
      const tu = (r?.content ?? []).find((b: any) => b.type === 'tool_use');
      return (tu && tu.type === 'tool_use') ? (tu.input as any) : null;
    };
    const isEmpty = (x: any) => !x || !Array.isArray(x.hypothesisResults) || x.hypothesisResults.length === 0;

    let input = parseInput(lensResult);

    if (hypotheses.length > 0 && isEmpty(input)) {
      logger.warn('runAiAnalysis: empty hypothesisResults — retrying once', { programId: program.id });
      const retry = await lensCall('life.research-analysis-v1', {
        intent:        'life-research-analysis',
        system:        systemPrompt,
        user:          `${userMsg}\n\nYOUR PREVIOUS RESPONSE OMITTED hypothesisResults, which is REQUIRED. Call research_findings now with a hypothesisResults array of exactly ${hypotheses.length} entries — one per listed hypothesis, each with its exact H-label, a verdict (supports/contradicts/inconclusive), and reasoning. An empty array is unacceptable here: the data above IS analyzable.`,
        tools:         [AI_ANALYSIS_TOOL],
        toolChoice:    { type: 'any' },
        model:         'claude-sonnet-5-5',
        maxTokens:     2048,
        correlationId: `research-${program.id}-${randomUUID().slice(0, 8)}-retry`,
        substrate: {
          'grounding.hrv_source':   context?.hrv?.nightly != null ? 'nightly_sleep_hrv' : 'no_data',
          'grounding.hrv_value_ms': String(context?.hrv?.nightly ?? ''),
          'research.program_id':    String(program.id),
          'research.retry':         'true',
          'swarm.trigger_kind':     'scheduled',
        },
      });
      const retryInput = parseInput(retry);
      if (!isEmpty(retryInput)) input = retryInput;
    }

    if (!input) return null;
    if (hypotheses.length > 0 && isEmpty(input)) {
      logger.error('runAiAnalysis: hypothesisResults STILL empty after retry — producer non-compliance', { programId: program.id });
    }
    return {
      summary:           input.summary,
      hypothesisResults: input.hypothesisResults ?? [],
      novelPatterns:     input.novelPatterns ?? [],
      dataQuality:       input.dataQuality ?? 'poor',
    };
  } catch (err: any) {
    logger.warn('runAiAnalysis failed', { err: err?.message });
    return null;
  }
}

const VERDICT_TO_STATUS: Record<string, HypothesisDoc['status']> = {
  supports: 'supported', contradicts: 'contradicted', inconclusive: 'inconclusive',
};

async function applyVerdictsToCardProject(
  projectId: string,
  results: AiFindings['hypothesisResults'],
  dataQuality?: string,
): Promise<number> {
  const hyps = await listHypotheses(projectId);
  const byLabel = new Map((results ?? []).map(r => [r.label, r]));
  const today = localDate(Date.now());
  let written = 0;
  for (const h of hyps) {
    const r = byLabel.get(h.label);
    const status = r ? (VERDICT_TO_STATUS[r.verdict] ?? 'inconclusive') : 'inconclusive';
    const note = r
      ? `[${today}] ${r.verdict}: ${r.reasoning}`
      : `[${today}] inconclusive — collecting; insufficient paired history on the nightly HRV axis yet (dataQuality: ${dataQuality ?? 'poor'}).`;
    await updateHypothesis(projectId, h.id, { status, notes: [note] });
    written++;
  }
  return written;
}

export async function runProgram(program: any, context: any): Promise<ResearchSnapshot> {
  const today = String(context?.sleep?.sessionDate ?? localDate(Date.now()));
  const programId: string = program.id ?? program.title;

  const primaryPath: string = program.variables.primary;
  const primaryValue = extractContextValue(primaryPath, context);

  if (primaryValue == null) {
    logger.info('runProgram: skipping — primary datum absent, no snapshot stored', { programId, primaryPath });
    return { programId, date: today, correlations: {}, anomalies: [], alertsFired: [], contextValues: { [primaryPath]: null }, aiFindings: null };
  }

  const predictorPaths: string[] = program.variables.predictors ?? [];
  const contextValues: Record<string, number | null> = { [primaryPath]: primaryValue };
  for (const path of predictorPaths) {
    contextValues[path] = extractContextValue(path, context);
  }

  const windowHours = (program.windowDays ?? 30) * 24;
  const [rawHistory, signalEvents] = await Promise.all([
    getHistoricalSnapshots(programId, program.windowDays ?? 30),
    getRecentSignalEvents(Math.min(windowHours, 168)),
  ]);
  const history = dedupeByDate(rawHistory);

  const correlations: Record<string, number> = {};
  for (const predictor of predictorPaths) {
    const pairs = pairedSeries(history, primaryPath, predictor);

    if (pairs.length >= 7) {
      const xs = pairs.map(p => p[0]);
      const ys = pairs.map(p => p[1]);
      correlations[predictor] = pearsonR(xs, ys);
    }
  }

  const anomalies: string[] = [];
  const allKeys = [primaryPath, ...predictorPaths];

  for (const key of allKeys) {
    const current = contextValues[key];
    if (current === null || current === undefined) continue;

    const historicalValues = history
      .map(s => s.contextValues?.[key])
      .filter((v): v is number => typeof v === 'number');

    const anomaly = detectAnomalies(key, current, historicalValues);
    if (anomaly) anomalies.push(anomaly);
  }

  const alertsFired: string[] = [];
  const alertConditions: any[] = program.alertConditions ?? [];

  for (const condition of alertConditions) {
    if (evaluateTrigger(condition.trigger, contextValues)) {
      await fireResearchAlert(program, condition, contextValues);
      alertsFired.push(condition.id);
    }
  }

  const aiFindings = await runAiAnalysis(program, context, signalEvents, correlations, history);

  if (program.linkedProjectId && !flush.suppress('applyVerdictsToCardProject', { projectId: program.linkedProjectId })) {
    await applyVerdictsToCardProject(program.linkedProjectId, aiFindings?.hypothesisResults ?? [], aiFindings?.dataQuality)
      .then(n => logger.info('W5a verdict writeback', { projectId: program.linkedProjectId, written: n }))
      .catch((err: any) => logger.warn('W5a verdict writeback failed', { err: err?.message }));
  }

  const snapshot: ResearchSnapshot = {
    programId,
    date: today,
    correlations,
    anomalies,
    alertsFired,
    contextValues,
    aiFindings,
    overnightSolar: context?.solar ? { window: context.solarWindow ?? null, dayWindow: context.solarDayWindow ?? null, rules: context.solar, forecast: context.solarForecast ?? null } : null,
  };

  if (flush.suppress('researchSnapshots.add', { programId, date: today })) return snapshot;
  await db.collection(COL.researchSnapshots).add({
    ...snapshot,
    createdAt: admin.firestore.Timestamp.now(),
  });

  logger.info('runProgram: snapshot saved', { programId, date: today, alertsFired });

  return snapshot;
}

export async function triggerSleepCompletePrograms(sessionDate: string): Promise<void> {
  const snap = await db.collection(COL.researchPrograms)
    .where('trigger', '==', 'sleep_complete')
    .where('status', 'in', ['active', 'waiting_for_data'])
    .get();
  if (snap.empty) return;
  logger.info('triggerSleepCompletePrograms: running', { count: snap.size, sessionDate });
  for (const doc of snap.docs) {
    const program = { id: doc.id, ...doc.data() };
    try {
      const ctx = await assembleResearchContext({ dataSources: (program as any).dataSources ?? [] }, { sessionDate });
      await runProgram(program, ctx);
    } catch (err: any) {
      logger.error('sleep-triggered research run failed', { programId: doc.id, err: err?.message });
    }
  }
}

export async function maybeRunSleepResearch(): Promise<void> {
  const sleepV = await SignalReader.current('sleep');
  if (!sleepV) return;
  const s = sleepV.value;
  const sessionDate = String(s.sessionDate ?? sleepV.key);
  if ((await confirmedWake())?.date !== sessionDate) return;

  const hrvV = await SignalReader.day('hrv', sessionDate);
  const nightly = hrvV?.value.nightlyHrvMs;
  if (typeof nightly !== 'number') return;

  if (!(await claimOperation('sleep-research', sessionDate))) return;
  logger.info('maybeRunSleepResearch: night complete + HRV present — running research', { sessionDate, avgSleepHrv: nightly });
  await triggerSleepCompletePrograms(sessionDate);
}

export async function rerenderProgramAssessments(programId: string, onlyDate?: string): Promise<{ rerendered: number; skipped: number }> {
  const progDoc = await db.collection(COL.researchPrograms).doc(programId).get();
  if (!progDoc.exists) return { rerendered: 0, skipped: 0 };
  const program: any = { id: progDoc.id, ...progDoc.data() };
  const primaryPath: string = program.variables?.primary ?? 'hrv.nightly';
  const predictorPaths: string[] = program.variables?.predictors ?? [];

  const docs = (await db.collection(COL.researchSnapshots).where('programId', '==', programId).orderBy('date', 'asc').get()).docs;
  const perDay = dedupeByDate(docs.map(d => ({ id: d.id, ref: d.ref, ...(d.data() as any) })) as any[]);

  let rerendered = 0, skipped = 0;
  for (const snap of perDay) {
    if (onlyDate && (snap as any).date !== onlyDate) continue;
    const hrv = (snap as any).contextValues?.[primaryPath];
    if (typeof hrv !== 'number') { skipped++; continue; }
    const asOf = perDay.filter(s => String((s as any).date) <= String((snap as any).date));
    const correlations: Record<string, number> = {};
    for (const predictor of predictorPaths) {
      const pairs = pairedSeries(asOf, primaryPath, predictor);
      if (pairs.length >= 7) correlations[predictor] = pearsonR(pairs.map(p => p[0]), pairs.map(p => p[1]));
    }
    const overnight = (snap as any).overnightSolar;
    const solarRules = overnight?.rules
      ? Object.fromEntries(Object.entries(overnight.rules as Record<string, Record<string, unknown>>).map(([id, r]) => [id, scrubStoredRuleText({ ruleId: id, ...r })]))
      : null;
    const context = { sleep: null, hrv: { nightly: hrv }, solar: solarRules, solarWindow: overnight?.window ?? null,
      solarDayWindow: overnight?.dayWindow ?? null, solarForecast: overnight?.forecast ?? null };
    try {
      const findings = await runAiAnalysis(program, context, [], correlations, asOf);
      if (findings) { await (snap as any).ref.update({ aiFindings: findings, correlations, aiFindingsRerenderedAt: admin.firestore.Timestamp.now() }); rerendered++; }
      else skipped++;
    } catch (err: any) { logger.error('rerender: day failed', { date: (snap as any).date, err: err?.message }); skipped++; }
  }
  logger.info('rerenderProgramAssessments done', { programId, rerendered, skipped });
  return { rerendered, skipped };
}
