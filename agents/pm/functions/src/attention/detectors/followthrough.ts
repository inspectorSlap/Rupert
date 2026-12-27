import * as logger from 'firebase-functions/logger';
import { getExistingTaskForThread, getThreadContextState } from '../../firestore/db';
import { fetchPriorThreadContext } from '../../gmail/reader';
import { swarmLLM, anthropicModelToCanonical } from '../../platform/swarm-llm';
import { newCorrelationId } from '../../platform/context';
import { buildFollowthroughPrompt } from '../prompts';
import { parseVerdict } from '../verdict';
import { seenVerdict, findingExists } from '../schema';
import type { Detector, SweepContext, AttentionCandidate, NeedleVerdict, Resolution, ClassRow } from '../types';
import type { NewFinding, Severity } from '../schema';
import { zone } from '../../profile/settings';

const DETECTOR_ID = 'followthrough';

const fmtLocal = (ms: number): string => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(ms));
  } catch { return new Date(ms).toISOString(); }
};

export async function checkResolution(threadId: string): Promise<Resolution> {
  const expected = 'a linked ClickUp task on the thread (v1 predicate; dev-team-forward + tier rules plug in here)';
  try {
    const task = await getExistingTaskForThread(threadId);
    if (task?.taskId) return { state: 'ticketed', detail: `ClickUp task ${task.taskId} linked to thread`, expected };
    const tcs = await getThreadContextState(threadId);
    if (tcs?.latestTaskId) return { state: 'ticketed', detail: `thread latest task ${tcs.latestTaskId} (${tcs.latestTaskStatus})`, expected };
    return { state: 'unresolved', detail: 'no linked ClickUp task; no dev-team-forward signal (v1)', expected };
  } catch (err: any) {
    return { state: 'other', detail: `resolution check failed: ${String(err?.message ?? err).slice(0, 120)}`, expected };
  }
}

export function latestRowPerThread(rows: ClassRow[]): Map<string, ClassRow> {
  const m = new Map<string, ClassRow>();
  for (const r of rows) {
    if (!r.threadId) continue;
    const cur = m.get(r.threadId);
    if (!cur || r.atMs > cur.atMs) m.set(r.threadId, r);
  }
  return m;
}

export const followthroughDetector: Detector = {
  id: DETECTOR_ID,
  intent: 'attention-followthrough',
  surfaceId: 'pm.attention-followthrough-v1',

  async selectCandidates(ctx: SweepContext): Promise<AttentionCandidate[]> {
    const graceMs = ctx.graceHours * 60 * 60_000;
    const out: AttentionCandidate[] = [];
    let aged = 0, tracked = 0, seen = 0, noHistory = 0;

    for (const [threadId, row] of latestRowPerThread(ctx.recentClassifications)) {
      if (out.length >= ctx.candidateCap) break;
      if (ctx.now.getTime() - row.atMs < graceMs) { aged++; continue; }

      const resolution = await checkResolution(threadId);
      if (resolution.state !== 'unresolved') { tracked++; continue; }

      const seenKey = `${DETECTOR_ID}:${threadId}:${row.messageId || row.id}`;
      const verdict = await seenVerdict(seenKey);
      if (verdict === 'not' || (verdict === 'needle' && await findingExists(`${DETECTOR_ID}:thread:${threadId}`))) { seen++; continue; }

      const turns = await fetchPriorThreadContext(threadId, '');
      if (!turns.length) { noHistory++; continue; }

      const { system, user } = buildFollowthroughPrompt({
        subject: row.subject, clientEmail: row.fromEmail, brand: row.brand, lastActivityLocal: fmtLocal(row.atMs), turns,
      });
      out.push({
        id: threadId,
        dedupKey: `${DETECTOR_ID}:thread:${threadId}`,
        seenKey,
        selectionReason: `client thread aged >${ctx.graceHours}h with no linked ClickUp task`,
        defaultNeedleType: 'buried-request',
        subject: row.subject, senderEmail: row.fromEmail, brandId: row.brand,
        when: new Date(row.atMs).toISOString(),
        threadId, messageId: row.messageId,
        resolution, system, user,
      });
    }
    logger.info('attention/followthrough: candidates selected', { selected: out.length, skippedFresh: aged, skippedTracked: tracked, skippedSeen: seen, skippedNoHistory: noHistory });
    return out;
  },

  async judge(c: AttentionCandidate, model: string): Promise<{ verdict: NeedleVerdict; correlationId: string }> {
    const correlationId = newCorrelationId('attn-followthrough');
    const response = await swarmLLM({
      intent:    'attention-followthrough',
      surfaceId: 'pm.attention-followthrough-v1',
      system:    c.system,
      user:      c.user,
      model:     anthropicModelToCanonical(model),
      pinModel:  true,
      maxTokens: 512,
      correlationId,
      substrate: { 'attention.detector': DETECTOR_ID, 'attention.resolution_state': c.resolution.state },
    });
    return { verdict: parseVerdict(response.content), correlationId: response.correlationId };
  },

  verdictToFinding(c: AttentionCandidate, v: NeedleVerdict, correlationId: string, windowDate: string): NewFinding {
    const needleType = v.needleType ?? c.defaultNeedleType;
    const severity: Severity = v.severity ?? 'medium';
    return {
      detectorId: DETECTOR_ID,
      needleType,
      severity,
      confidence: v.confidence,
      threadId: c.threadId, messageId: c.messageId,
      subject: c.subject, brandId: c.brandId, senderEmail: c.senderEmail, when: c.when ?? null,
      evidence: v.evidence,
      expected: c.resolution.expected,
      resolutionState: c.resolution.state,
      resolutionDetail: c.resolution.detail,
      selectionReason: c.selectionReason,
      correlationId,
      links: c.links,
      dedupKey: c.dedupKey,
      windowDate,
    };
  },
};
