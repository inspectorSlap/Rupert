import * as logger from 'firebase-functions/logger';
import { getEventsBetween } from '../../calendar/reader';
import { excludeCalendars } from '../../swarm/work-day';
import { db } from '../../firestore/admin';
import { swarmLLM, anthropicModelToCanonical } from '../../platform/swarm-llm';
import { newCorrelationId } from '../../platform/context';
import { buildImportanceMeetingPrompt, buildImportanceEmailPrompt } from '../prompts';
import { parseVerdict } from '../verdict';
import type { Detector, SweepContext, AttentionCandidate, NeedleVerdict } from '../types';
import type { NewFinding, Severity } from '../schema';
import { zone } from '../../profile/settings';

const DETECTOR_ID = 'importance';

const fmtLocal = (iso: string): string => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(iso));
  } catch { return iso; }
};

async function excludedCalendarNames(): Promise<string[]> {
  try {
    const cfg = await db.collection('config').doc('calendar_settings').get();
    return (cfg.get('workDayExcludedCalendars') as string[] | undefined) ?? [];
  } catch { return []; }
}

async function meetingCandidates(ctx: SweepContext): Promise<AttentionCandidate[]> {
  const from = ctx.now;
  const to   = new Date(ctx.now.getTime() + ctx.lookaheadDays * 24 * 60 * 60_000);
  let events;
  try {
    events = excludeCalendars(await getEventsBetween(from, to, 250), await excludedCalendarNames());
  } catch (err: any) {
    logger.warn('attention/importance: calendar fetch failed — no meeting candidates this sweep', { err: err?.message });
    return [];
  }
  const out: AttentionCandidate[] = [];
  for (const e of events) {
    if (e.isAllDay || e.isRupertHold || e.isFreebusy || !e.start) continue;
    const startMs = Date.parse(e.start);
    if (isNaN(startMs) || startMs < ctx.now.getTime()) continue;
    const { system, user } = buildImportanceMeetingPrompt({
      title: e.title, startLocal: fmtLocal(e.start), attendees: e.attendees,
      organizerEmail: e.organizerEmail, description: e.description, calendarName: e.calendarName,
    });
    out.push({
      id: e.id,
      dedupKey: `${DETECTOR_ID}:evt:${e.id}`,
      selectionReason: `upcoming work-calendar meeting on ${e.calendarName} within ${ctx.lookaheadDays}d`,
      defaultNeedleType: 'important-meeting',
      subject: e.title,
      when: e.start,
      eventId: e.id,
      resolution: { state: 'n/a' },
      system, user,
    });
  }
  return out;
}

function emailCandidates(ctx: SweepContext): AttentionCandidate[] {
  const out: AttentionCandidate[] = [];
  for (const r of ctx.recentClassifications) {
    if ((r.urgencyTier ?? '').toLowerCase() !== 'high') continue;
    const { system, user } = buildImportanceEmailPrompt({
      subject: r.subject, fromName: r.fromName, fromEmail: r.fromEmail, brand: r.brand,
      receivedLocal: fmtLocal(new Date(r.atMs).toISOString()), reasoning: r.reasoning, action: r.action, urgencyTier: r.urgencyTier,
    });
    out.push({
      id: r.id,
      dedupKey: `${DETECTOR_ID}:msg:${r.messageId || r.id}`,
      selectionReason: `classified ${r.action} with urgencyTier=high within ${ctx.lookaheadDays}d window`,
      defaultNeedleType: 'big-email',
      subject: r.subject, senderEmail: r.fromEmail, brandId: r.brand,
      when: new Date(r.atMs).toISOString(),
      threadId: r.threadId, messageId: r.messageId, taskId: r.taskId ?? undefined,
      links: r.taskUrl ? { ticket: r.taskUrl } : undefined,
      resolution: { state: 'n/a' },
      system, user,
    });
  }
  return out;
}

export const importanceDetector: Detector = {
  id: DETECTOR_ID,
  intent: 'attention-importance',
  surfaceId: 'pm.attention-importance-v1',

  async selectCandidates(ctx: SweepContext): Promise<AttentionCandidate[]> {
    const [meetings, emails] = [await meetingCandidates(ctx), emailCandidates(ctx)];
    logger.info('attention/importance: candidates selected', { meetings: meetings.length, emails: emails.length });
    return [...meetings, ...emails];
  },

  async judge(c: AttentionCandidate, model: string): Promise<{ verdict: NeedleVerdict; correlationId: string }> {
    const correlationId = newCorrelationId('attn-importance');
    const response = await swarmLLM({
      intent:    'attention-importance',
      surfaceId: 'pm.attention-importance-v1',
      system:    c.system,
      user:      c.user,
      model:     anthropicModelToCanonical(model),
      pinModel:  true,
      maxTokens: 512,
      correlationId,
      substrate: { 'attention.detector': DETECTOR_ID, 'attention.candidate': c.defaultNeedleType },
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
      threadId: c.threadId, messageId: c.messageId, eventId: c.eventId, taskId: c.taskId,
      subject: c.subject, brandId: c.brandId, senderEmail: c.senderEmail, when: c.when ?? null,
      evidence: v.evidence,
      category: v.category,
      expected: undefined,
      resolutionState: 'n/a',
      selectionReason: c.selectionReason,
      correlationId,
      links: c.links,
      dedupKey: c.dedupKey,
      windowDate,
    };
  },
};
