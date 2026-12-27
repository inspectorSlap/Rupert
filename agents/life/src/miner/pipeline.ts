import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { claimOperation, clearPendingBriefing } from '../firestore/db';
import { flush } from '../platform/flush-context';
import { SignalReader } from '../signals/reader';
import { deliverBriefCard } from '../brain/brief-delivery';
import { gather, type Gathered } from './gather';
import { findLeads, loadSeries, dataGaps, type Lead } from './leads';
import { readDayLoad, formatDayLoad } from './day-load';
import { runInvestigations } from './investigate-phase';
import { writeCard, type Card } from './writer';
import { runPhase, savePhase } from './record';
import type { Investigation } from './investigate';

export const BRIEF_V3 = 'v3';

export const WRITER_RESERVE_MS = 150_000;

export interface PipelineResult { date: string; card: Card; delivered: boolean; deliverReason: string; failures: string[]; durationMs: number }

const emptyGathered = (date: string, reason: string): Gathered => ({
  date, asOf: new Date().toISOString(), sleep: null, hrv: null, heart: null, recovery: null, steps: { yesterday: null, today: null }, body: null,
  scripts: [], notability: [], weather: null, calendar: null, household: null, work: null, workload: null, claudePlan: null, location: null, recentVisits: null, profile: null,
  lifeEvents: [], recentQuestions: [], analysis: [], solar: null, feeds: [], overnight: { items: [], clearIds: [] }, errors: [{ input: 'everything', error: reason }],
});

export async function runBriefPipeline(date: string, opts: { deadlineMs: number; runMode?: 'eval' | 'production'; deliver?: boolean }): Promise<PipelineResult> {
  const started = Date.now();
  const runMode = opts.runMode ?? 'production';
  const failures: string[] = [];

  const gp = await runPhase(date, 'gather', () => gather(date, { runWakeAnalyses: runMode === 'production' }));
  if (!gp.ok) failures.push(`reading this morning's data failed: ${gp.error}`);
  const g = gp.data ?? emptyGathered(date, gp.error ?? 'gather failed');

  const lp = await runPhase(date, 'leads', async () => {
    const series = await loadSeries(date).catch(e => { failures.push(`history for records/trends unavailable: ${String(e?.message ?? e).slice(0, 160)}`); return {}; });
    return findLeads(g, series, { rulesCurrent: true });
  });
  if (!lp.ok) failures.push(`finding leads failed: ${lp.error}`);
  const leads: Lead[] = lp.data ?? [];

  let investigations: Investigation[] = [];
  let overCap: Lead[] = [];
  const ip = await runPhase(date, 'investigate', async () => {
    const dayLoad = formatDayLoad(readDayLoad(date, g.workload?.workDay, g.work, g.calendar?.today ?? []));
    const r = await runInvestigations(date, leads, { deadlineMs: opts.deadlineMs - WRITER_RESERVE_MS, runMode, dayLoad, recentVisits: g.recentVisits });
    investigations = r.investigations;
    overCap = leads.filter(l => r.phase.overCap.includes(l.id));
    return r.phase;
  });
  if (!ip.ok) failures.push(`the investigations failed: ${ip.error}`);

  const partial = dataGaps(g);
  const wp = await runPhase(date, 'write', async () => writeCard({ gathered: g, leads, investigations, overCap, partial, failures: [...failures], recentVisits: g.recentVisits },
    { runMode, timeoutMs: Math.max(30_000, Math.min(150_000, opts.deadlineMs - Date.now() - 15_000)) }));
  const card: Card = wp.data?.card ?? { openingLine: "Today's brief couldn't be written", body: `_${wp.error ?? 'the writer failed'}_`, questions: [], partial, failures, source: 'fallback' };

  const ss = (await SignalReader.current('sleep').catch(() => null))?.value ?? null;
  const meta = {
    done: true, version: BRIEF_V3, at: new Date().toISOString(), eventAt: ss?.wakeConfirmedEnd || ss?.endTime || new Date().toISOString(),
    openingLine: card.openingLine, body: card.body, questions: card.questions, partial: card.partial, failures: card.failures, source: card.source,
    correlationId: wp.data?.correlationId ?? null, insights: [],
  };
  if (flush.active()) flush.suppress('morningBrief.meta.set', { date, openingLine: card.openingLine });
  else await db.collection(COL.morningBrief).doc(date).set({ date, meta }, { merge: true });

  let delivered = false, deliverReason = 'not delivered (eval run)';
  if (opts.deliver !== false && runMode === 'production' && !flush.active()) {
    if (await claimOperation('morning-brief-compose-deliver', date)) {
      try {
        ({ delivered, reason: deliverReason } = await deliverBriefCard(date, card.openingLine));
        if (delivered && g.overnight.clearIds.length) await clearPendingBriefing(g.overnight.clearIds).catch(e => logger.warn('brief v3: overnight clear failed', { err: e?.message }));
      }
      catch (e: any) { deliverReason = `push threw: ${e?.message ?? e}`; logger.error('brief v3: deliver threw — surface + fix (no backstop by design)', { date, err: e?.message }); }
    } else deliverReason = 'already claimed for this day';
  }
  const deliverFailed = deliverReason === 'push not accepted' || deliverReason.startsWith('push threw');
  await savePhase(date, 'deliver', { ok: !deliverFailed, at: new Date().toISOString(), durationMs: 0, data: { delivered, reason: deliverReason }, error: delivered ? null : deliverReason });

  const res = { date, card, delivered, deliverReason, failures, durationMs: Date.now() - started };
  logger.info('brief v3: pipeline done', { date, leads: leads.length, investigated: investigations.length, source: card.source, delivered, deliverReason, failures: failures.length, ms: res.durationMs });
  return res;
}
