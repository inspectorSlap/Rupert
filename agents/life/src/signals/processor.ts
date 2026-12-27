import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { createHash, randomUUID } from 'crypto';
import { lensCall } from '../platform/lens-call';
import { assembleResearchContext } from '../brain/context';
import { deliver } from '../comms/deliver';
import { byModel } from '../comms/made-by';
import { queueBriefingItem } from '../firestore/db';
import { deriveProvenance } from '../brain/freshness';
import { writeQueueItem, QueueItemCategory } from '../brain/queue';
import { Signal, SignalOutput } from './schema';
import { listActiveSignals, getSignalsDue, markSignalRan, saveSignalResult } from './store';
import { getScriptsByOwner, executeScript, updateScriptState } from '../scripts/executor';
import { runThresholdEngine } from './threshold';
import { thresholdEvents } from './threshold-events';
import { SIGNALS, SIGNAL_IDS, type SignalDef } from './registry';
import { publishSignalOutput } from './outputs';
import { deriveHysteresis } from './derive/environment';
import { readAdapterReadings } from './raw-read';
import { renderThresholds } from '../scripts/threshold-render';
import { admin, db } from '../firestore/admin';
import { BRIEF_DEDUP_MS } from '../utils/constants';

import { COL } from '../firestore/collections';
import { replacing } from '../firestore/replace';
import { strictTool } from '../platform/strict-tools';
const HEALTH_SOURCES = new Set(['sleep', 'hrv', 'daily', 'body-data']);

function inferCategory(signal: Signal): QueueItemCategory {
  return (signal.dataSources ?? []).some(s => HEALTH_SOURCES.has(s)) ? 'health' : 'environment';
}

const SIGNAL_LEASE_TTL_MS = 90_000;

async function acquireSignalLease(runId: string): Promise<boolean> {
  const ref = db.collection(COL.locks).doc('signal-processor');
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const heldUntilMs = snap.exists ? Number(snap.data()?.heldUntilMs ?? 0) : 0;
      if (heldUntilMs > Date.now()) return false;
      tx.set(ref, {
        holder:      runId,
        heldUntilMs: Date.now() + SIGNAL_LEASE_TTL_MS,
        acquiredAt:  admin.firestore.FieldValue.serverTimestamp(),
      });
      return true;
    });
  } catch (err: any) {
    logger.warn('signalProcessor: lease acquire errored — proceeding (fail-open)', { err: err?.message });
    return true;
  }
}

async function releaseSignalLease(runId: string): Promise<void> {
  try {
    await db.runTransaction(async (tx) => {
      const ref  = db.collection(COL.locks).doc('signal-processor');
      const snap = await tx.get(ref);
      if (snap.exists && snap.data()?.holder === runId) {
        tx.set(ref, { holder: null, heldUntilMs: 0 }, { merge: true });
      }
    });
  } catch { /* best-effort — TTL expiry is the backstop */ }
}

export async function runSignalProcessor(opts: { force?: boolean; scriptOnly?: boolean } = {}): Promise<{ ran: number; skipped: number }> {
  const runId = randomUUID();
  if (!(await acquireSignalLease(runId))) {
    logger.info('signalProcessor: another pass holds the lease — skipping (rate-limited)', { force: opts.force ?? false });
    return { ran: 0, skipped: 0 };
  }

  try {
    const signals = opts.force
      ? await listActiveSignals()
      : await getSignalsDue();

    const overdue = opts.scriptOnly
      ? signals.filter(s => s.scriptIds?.length)
      : signals;
    if (!overdue.length) {
      logger.info('signalProcessor: nothing due');
      return { ran: 0, skipped: 0 };
    }

    logger.info(`signalProcessor: ${overdue.length} signal(s) due`, {
      signals: overdue.map(s => ({ id: s.id, name: s.name })),
      force: opts.force ?? false,
    });

    let ran = 0;
    for (const signal of overdue) {
      try {
        if (signal.scriptIds?.length) {
          await runScriptBasedSignal(signal);
        } else {
          await runClaudeSignal(signal);
        }
        ran++;
      } catch (err: any) {
        logger.error('signalProcessor: signal run failed', { id: signal.id, name: signal.name, err: err?.message });
      }
    }

    return { ran, skipped: overdue.length - ran };
  } finally {
    await releaseSignalLease(runId);
  }
}

async function runScriptBasedSignal(signal: Signal & { id: string }): Promise<void> {
  const scripts = await getScriptsByOwner(signal.id);
  if (!scripts.length) {
    logger.warn('signalProcessor: signal has scriptIds but no enabled scripts found', { signalId: signal.id });
    await markSignalRan(signal.id);
    return;
  }

  let anyFired = false;

  for (const script of scripts) {
    const execResult = await executeScript(script);
    if (!execResult.ok || !execResult.result) {
      const consecutiveFailures = (Number((script as any).health?.consecutiveFailures) || 0) + 1;
      const failed = { health: { ok: false, consecutiveFailures, lastError: execResult.error ?? 'unknown', lastErrorAt: new Date().toISOString() } };
      await db.collection(COL.scripts).doc(script.id).set(failed, replacing(failed)).catch(() => {});
      if (consecutiveFailures >= 3) {
        logger.error('signalProcessor: signal script failing repeatedly', {
          signalId: signal.id, scriptId: script.id, name: script.name, consecutiveFailures, error: execResult.error,
        });
      }
      continue;
    }

    const evaluatedAt = new Date();
    const { fired, nextState } = runThresholdEngine(
      execResult.result,
      script.thresholds,
      script.currentState ?? {},
      script.cooldownMinutes,
      signal.triggerType === 'event',
      evaluatedAt,
    );

    const thresholdRecord = thresholdEvents(script.thresholds, script.currentState ?? {}, nextState, execResult.result, evaluatedAt);
    if (thresholdRecord.length) {
      const batch = db.batch();
      for (const e of thresholdRecord) {
        batch.set(db.collection(COL.signalThresholdEvents).doc(), {
          ...e,
          at:         admin.firestore.Timestamp.fromDate(evaluatedAt),
          signalId:   signal.id,
          signalName: signal.name,
          scriptId:   script.id,
          source:     'live',
        });
      }
      await batch.commit().catch((err: any) => logger.warn('signalThresholdEvents write failed', { signalId: signal.id, err: err?.message }));
    }

    await updateScriptState(script.id, {
      lastRunAt:    admin.firestore.FieldValue.serverTimestamp(),
      lastResult:   execResult.result,
      currentState: nextState,
    });

    const owner = SIGNAL_IDS.find(id => (SIGNALS[id] as SignalDef).kind === 'hysteresis' && (SIGNALS[id] as SignalDef).script === (script as any).functionName);
    if (owner === 'solar') {
      const readings = await readAdapterReadings((SIGNALS.solar as SignalDef).adapters ?? []).catch(() => undefined);
      await publishSignalOutput('solar', 'current', deriveHysteresis(script.thresholds, nextState, execResult.result, evaluatedAt, readings), {
        from: [`scripts/${script.id}`, 'signalThresholdEvents'], sources: [...((SIGNALS.solar as SignalDef).adapters ?? [])],
      }).catch((err: any) => logger.error('hysteresis signal publish failed — output stale', { signal: owner, err: err?.message }));
    }

    if ((script as any).health && (script as any).health.ok === false) {
      const recovered = { health: { ok: true, consecutiveFailures: 0, recoveredAt: new Date().toISOString() } };
      await db.collection(COL.scripts).doc(script.id).set(recovered, replacing(recovered)).catch(() => {});
    }

    const tiers = Object.fromEntries((script.thresholds ?? []).map((r: any) => [r.id, { tier: r.tier, escalationGroup: r.escalationGroup }]));
    const decision = episodeDecision((script as any).episode ?? null, fired, nextState, signal.triggerType === 'event', evaluatedAt, tiers);
    if (decision.episode !== undefined) {
      await db.collection(COL.scripts).doc(script.id).set({ episode: decision.episode }, { merge: true }).catch(() => {});
    }
    if (decision.suppressed.length) {
      logger.info('signalProcessor: fire absorbed into open episode (no escalation)', { signalId: signal.id, rules: decision.suppressed.map(f => f.ruleId) });
    }
    for (const group of decision.announce) {
      anyFired = true;
      const f = group.reduce((m, x) => (SEVERITY_RANK[x.severity] > SEVERITY_RANK[m.severity] ? x : m), group[0]);
      await writeQueueItem({
        source: {
          type:  'signal_anomaly',
          id:    signal.id,
          runId: script.id,
        },
        category:  inferCategory(signal),
        severity:  f.severity as any,
        summary:   `${signal.name}: ${group.map(g => `${g.label} (${g.dataPoint} = ${g.value})`).join('; ')}`,
        batchKey:  undefined,
        payload: {
          signalId:   signal.id,
          signalName: signal.name,
          scriptId:   script.id,
          ruleId:     f.ruleId,
          label:      f.label,
          dataPoint:  f.dataPoint,
          value:      f.value,
          firedRules: group.map(g => ({ ruleId: g.ruleId, label: g.label, dataPoint: g.dataPoint, value: g.value, severity: g.severity })),
          episode:    decision.episodeKey ? { key: decision.episodeKey, escalation: decision.escalation } : null,
          fullResult: execResult.result,
          activeThresholds: renderThresholds(script.thresholds),
          wakeTriggered: signal.triggerType === 'event'
            && Array.isArray((signal as any).eventTriggers)
            && (signal as any).eventTriggers.includes('wake_detected'),
        },
      });

      logger.info('signalProcessor: anomaly queued', {
        signalId:  signal.id,
        rules:     group.map(g => g.ruleId),
        severity:  f.severity,
        escalation: decision.escalation,
      });
    }
  }

  await markSignalRan(signal.id, {
    summary:   anyFired ? `Script thresholds fired` : `Scripts ran, no thresholds fired`,
    triggered: anyFired,
  });
}

export const SIGNAL_TOOL = strictTool({
  name: 'signal_report',
  description: 'Report what this signal found in the monitored data.',
  input_schema: {
    type: 'object' as const,
    properties: {
      triggered: { type: 'boolean' },
      summary:   { type: 'string' },
      immediate: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            message:   { type: 'string' },
            channel:   { type: 'string', enum: ['push', 'log'] },
            priority:  { type: 'string', enum: ['URGENT', 'HIGH', 'MEDIUM', 'LOW'] },
            reasoning: { type: 'string' },
          },
          required: ['message', 'channel', 'priority', 'reasoning'],
        },
      },
      brief: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            message:   { type: 'string' },
            category:  { type: 'string' },
            reasoning: { type: 'string' },
          },
          required: ['message', 'category', 'reasoning'],
        },
      },
    },
    required: ['triggered', 'summary'],
  },
});

export const SEVERITY_RANK: Record<string, number> = { info: 0, warning: 1, critical: 2 };
type Fire = { ruleId: string; label: string; dataPoint: string; value: unknown; severity: string };
export interface SignalEpisode { key: string; startedAt: string; announcedSeverity: string; announcedTiers?: Record<string, number> }
type TierInfo = { tier?: number; escalationGroup?: string };

export function episodeDecision(
  episode: SignalEpisode | null, fired: Fire[], nextState: Record<string, { state?: string }>, perFire: boolean, now: Date,
  tiers: Record<string, TierInfo> = {},
): { announce: Fire[][]; suppressed: Fire[]; episode?: SignalEpisode | null; episodeKey: string | null; escalation: boolean } {
  if (perFire) return { announce: fired.map(f => [f]), suppressed: [], episodeKey: null, escalation: false };
  const open = Object.values(nextState).some(s => s?.state === 'firing' || s?.state === 'cooling');
  if (!fired.length) return { announce: [], suppressed: [], episode: open ? undefined : (episode ? null : undefined), episodeKey: episode?.key ?? null, escalation: false };
  const rankOf = (fs: Fire[]) => fs.reduce((m, f) => Math.max(m, SEVERITY_RANK[f.severity] ?? 0), 0);
  const nameOf = (r: number) => Object.keys(SEVERITY_RANK).find(k => SEVERITY_RANK[k] === r) ?? 'warning';
  const tierOf = (f: Fire) => { const t = tiers[f.ruleId]; return typeof t?.tier === 'number' ? { tier: t.tier, group: t.escalationGroup ?? 'default' } : null; };

  const announcedTiers = { ...(episode?.announcedTiers ?? {}) };
  const tieredOut: Fire[] = [], tieredIn: Fire[] = [];
  for (const f of fired) {
    const t = tierOf(f); if (!t) continue;
    if (t.tier > (announcedTiers[t.group] ?? 0)) { tieredOut.push(f); announcedTiers[t.group] = t.tier; } else tieredIn.push(f);
  }
  const untiered = fired.filter(f => !tierOf(f));
  let untieredOut: Fire[] = [], untieredIn: Fire[] = [], announcedSeverity = episode?.announcedSeverity ?? 'info';
  if (untiered.length) {
    const top = rankOf(untiered);
    if (!episode || top > (SEVERITY_RANK[episode.announcedSeverity] ?? 0)) { untieredOut = untiered; announcedSeverity = nameOf(Math.max(top, SEVERITY_RANK[announcedSeverity] ?? 0)); }
    else untieredIn = untiered;
  }
  const out = [...untieredOut, ...tieredOut], suppressed = [...untieredIn, ...tieredIn];
  if (out.length && !untieredOut.length && !episode) announcedSeverity = nameOf(rankOf(out));
  if (!episode) {
    const key = `ep-${now.toISOString()}`;
    return { announce: out.length ? [out] : [], suppressed, episode: { key, startedAt: now.toISOString(), announcedSeverity, announcedTiers }, episodeKey: key, escalation: false };
  }
  if (!out.length) return { announce: [], suppressed, episode: undefined, episodeKey: episode.key, escalation: false };
  return { announce: [out], suppressed, episode: { ...episode, announcedSeverity, announcedTiers }, episodeKey: episode.key, escalation: true };
}

export function bodyTrend(history: { date: string; weight_lb?: number | null; body_fat?: number | null }[], days: number) {
  const rows = history.filter(r => r?.date && typeof r.weight_lb === 'number').sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (rows.length < 2) return null;
  const to = rows[0];
  const cutoff = new Date(`${to.date}T12:00:00Z`); cutoff.setUTCDate(cutoff.getUTCDate() - days);
  const from = rows.find(r => String(r.date) <= cutoff.toISOString().slice(0, 10));
  if (!from) return null;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return {
    from: { date: from.date, weight_lb: from.weight_lb, body_fat: from.body_fat ?? null },
    to:   { date: to.date, weight_lb: to.weight_lb, body_fat: to.body_fat ?? null },
    weightChangeLb: r1((to.weight_lb as number) - (from.weight_lb as number)),
    bodyFatChangePct: typeof to.body_fat === 'number' && typeof from.body_fat === 'number' ? r1(to.body_fat - from.body_fat) : null,
  };
}

export async function runSignal(signal: Signal & { id: string }, opts: { force?: boolean } = {}): Promise<void> {
  if ((signal as any).scriptIds?.length) {
    return runScriptBasedSignal(signal);
  }
  return runClaudeSignal(signal, opts);
}

async function runClaudeSignal(signal: Signal & { id: string }, opts: { force?: boolean } = {}): Promise<void> {
  const startMs = Date.now();

  const ctx = await assembleResearchContext({ dataSources: signal.dataSources });

  const contextSummary = JSON.stringify({
    now: ctx.now,
    environment: (ctx.environment ?? []).map((e: any) => ({
      id: e.adapterId, value: e.value, unit: e.unit, label: e.label,
      metadata: e.metadata ?? undefined,
    })),
    hrv:          ctx.hrv,
    sleep:        ctx.sleep ? { score: ctx.sleep.sleepScore, durationMin: ctx.sleep.totalDurationMinutes } : null,
    dailyMetrics: ctx.dailyMetrics ? { steps: ctx.dailyMetrics.steps, restingHR: ctx.dailyMetrics.restingHeartRate } : null,
    bodyData:     ctx.bodyData ? { weight_lb: ctx.bodyData.weight_lb, body_fat: ctx.bodyData.body_fat, date: ctx.bodyData.date } : null,
    bodyHistory:  ctx.bodyHistory?.length
      ? ctx.bodyHistory.map((r: any) => ({ date: r.date, weight_lb: r.weight_lb, body_fat: r.body_fat }))
      : undefined,
    bodyTrend7d:  bodyTrend(ctx.bodyHistory ?? [], 7),
  });

  const lastBriefedAt    = (signal as any).lastBriefedAt;
  const trendRule = ctx.bodyHistory?.length
    ? '\nBODY CHANGES: any weight / body-fat change you state MUST come from bodyTrend7d (computed in code: newest weigh-in vs the newest one at least 7 days earlier). Never compute a change yourself or quote a value not present in bodyHistory.'
    : '';
  const briefedRecently  = !opts.force && lastBriefedAt &&
    (Date.now() - (lastBriefedAt.toMillis?.() ?? new Date(lastBriefedAt).getTime())) < BRIEF_DEDUP_MS;

  const signalSystemPrompt = `You are a focused signal monitor for ${settings.operatorName}. Signal: "${signal.name}". ${signal.description}
Only flag things that are genuinely notable for this specific signal. Be concise and specific.${trendRule}${signal.alertConditions?.length ? '\nAlert conditions:\n' + signal.alertConditions.map(a => `- ${a.channel}: ${a.description}`).join('\n') : ''}

TEMPORAL RULES — follow these strictly:
- Space weather (Kp, Bz, solar wind, X-ray): Only set triggered=true if the peak/current reading is from the LAST 24 HOURS relative to the 'now' timestamp.
- Weather: Use 'description' for current sky conditions. Only say it's raining if the current hour pop>40%.
- Never flag something as immediate or brief if it represents a past event that is no longer happening.`;

  const signalUserPrompt = `Current data for signal "${signal.name}":\n${contextSummary}\n\n${signal.prompt}`;

  const lensResult = await lensCall('life.signal-alert-v1', {
    intent:        'life-signal-alert',
    system:        signalSystemPrompt,
    user:          signalUserPrompt,
    tools:         [SIGNAL_TOOL],
    toolChoice:    { type: 'any' },
    model:         'claude-sonnet-5-5',
    maxTokens:     2048,

    correlationId: `signal-${signal.id}-${randomUUID()}`,
    substrate: {
      'prompt_versions.signal_alert':     createHash('sha1').update(signalSystemPrompt).digest('hex'),
      'firestore_versions.signal_config': createHash('sha1').update(JSON.stringify({
        name: signal.name, description: signal.description, prompt: signal.prompt,
        alertConditions: signal.alertConditions, dataSources: signal.dataSources,
      })).digest('hex'),
      'signal.window_hours':              24,
      'context_values_present':           [ctx.hrv, ctx.sleep, ctx.dailyMetrics, ctx.bodyData].filter(Boolean).length,
      'signal.name':                      signal.name,
      'swarm.trigger_kind':               'schedule',
    },
  });
  const response = {
    content: lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage: lensResult.usage,
  };

  const toolUse = response.content.find(b => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    logger.warn('signal: no tool_use in response', { signalId: signal.id });
    return;
  }

  const output     = toolUse.input as SignalOutput;
  const durationMs = Date.now() - startMs;

  logger.info('signal result', { signalId: signal.id, name: signal.name, triggered: output.triggered, summary: output.summary, durationMs });

  if (output.immediate?.length) {
    const source = inferCategory(signal) === 'health' ? 'health-signal' : 'weather-signal';
    const PRIO: Record<string, number> = { URGENT: 1, HIGH: 2, MEDIUM: 2, LOW: 5 };
    const prios = output.immediate.map(item => (item.channel === 'log' ? 5 : (PRIO[item.priority] ?? 3)));
    await deliver({
      madeBy: byModel('life.signal-alert-v1'),
      source,
      title:    signal.name,
      body:     output.immediate.map(item => item.message).join('\n\n'),
      category: inferCategory(signal),
      priority: Math.min(...prios),
      trace:    { trigger: `signal:${signal.id}`, signalIds: [signal.id], queueItemIds: [] },
    });
  }

  const hadBriefItems = (output.brief?.length ?? 0) > 0;
  if (hadBriefItems && !briefedRecently) {
    const provCtx = { sleep: ctx.sleep, nowIso: new Date().toISOString() };
    await Promise.allSettled(output.brief!.map(item =>
      queueBriefingItem({ ...item, provenance: deriveProvenance(item.category, provCtx) })));
  } else if (hadBriefItems && briefedRecently) {
    logger.info('signal: suppressing brief items (already briefed within 12h)', { signalId: signal.id });
  }

  await Promise.allSettled([
    saveSignalResult(signal.id, signal.name, output, durationMs, contextSummary),
    markSignalRan(signal.id, { summary: output.summary, triggered: output.triggered, hadBriefItems: hadBriefItems && !briefedRecently }),
  ]);
}
