import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { getConfig } from '../firestore/config';
import {
  upsertAttentionFinding, readOpenFindings, setFindingStatus, seenVerdict, findingExists, markSeen,
  type AttentionReport, type AttentionItem, type AttentionFinding,
} from './schema';
import type { Detector, SweepContext, AttentionCandidate, ClassRow } from './types';
import { importanceDetector } from './detectors/importance';
import { followthroughDetector, checkResolution } from './detectors/followthrough';
import { settledAlready } from './settle';
import { zone } from '../profile/settings';
import { localDay } from '../platform/local-time';

export const DETECTORS: Detector[] = [importanceDetector, followthroughDetector];

const CACHE_DOC = () => db.collection('swarm').doc('attention');
export const MAX_REPORT_AGE_MS = 60 * 60_000;

const localDate = (d: Date): string => localDay(d, zone);

async function fetchRecentClassifications(windowStartMs: number): Promise<ClassRow[]> {
  const since = admin.firestore.Timestamp.fromMillis(windowStartMs);
  const snap  = await db.collection('classifications').where('timestamp', '>=', since).get();
  const rows: ClassRow[] = [];
  for (const doc of snap.docs) {
    const d = doc.data() as any;
    if (d.dryRun) continue;
    rows.push({
      id:          doc.id,
      threadId:    d.threadId  ?? '',
      messageId:   d.messageId ?? '',
      subject:     d.subject   ?? '',
      fromEmail:   d.fromEmail ?? '',
      fromName:    d.from      ?? '',
      brand:       d.brand     ?? '',
      action:      d.action    ?? '',
      urgencyTier: d.urgencyTier ?? null,
      reasoning:   d.reasoning ?? '',
      taskId:      d.taskId    ?? null,
      taskUrl:     d.taskUrl   ?? null,
      atMs:        d.timestamp?.toMillis?.() ?? 0,
    });
  }
  return rows;
}

async function reconcileOpenFindings(now: Date, open: AttentionFinding[]): Promise<void> {
  for (const f of open) {
    if (!f.id) continue;
    try {
      if (f.needleType === 'important-meeting' && f.when && Date.parse(f.when) < now.getTime()) {
        await setFindingStatus(f.id, 'auto-resolved');
        continue;
      }
      if ((f.needleType === 'commitment-dropped' || f.needleType === 'buried-request') && f.threadId) {
        const r = await checkResolution(f.threadId);
        if (r.state === 'ticketed') await setFindingStatus(f.id, 'auto-resolved');
      }
    } catch (err: any) {
      logger.warn('attention: reconcile of a finding failed — leaving it open', { id: f.id, err: err?.message });
    }
  }
}

const toItem = (f: AttentionFinding): AttentionItem => ({
  findingId:       f.id!,
  needleType:      f.needleType,
  severity:        f.severity,
  confidence:      f.confidence,
  subject:         f.subject,
  senderEmail:     f.senderEmail,
  brandId:         f.brandId,
  when:            f.when ?? null,
  evidence:        f.evidence,
  category:        f.category,
  resolutionState: f.resolutionState,
  links:           f.links,
  detectedAt:      f.detectedAt.toDate().toISOString(),
});

function buildReport(now: Date, lookaheadDays: number, open: AttentionFinding[]): AttentionReport {
  const byWhen = (a: AttentionItem, b: AttentionItem) => (Date.parse(a.when ?? '') || 0) - (Date.parse(b.when ?? '') || 0);
  const meetings     = open.filter(f => f.needleType === 'important-meeting').map(toItem).sort(byWhen);
  const bigEmails    = open.filter(f => f.needleType === 'big-email').map(toItem);
  const droppedBalls = open.filter(f => f.needleType === 'commitment-dropped' || f.needleType === 'buried-request').map(toItem);
  return {
    computedAt: now.toISOString(),
    windowDate: localDate(now),
    lookaheadDays,
    upcomingMeetings: meetings,
    bigEmails,
    droppedBalls,
    counts: { meetings: meetings.length, bigEmails: bigEmails.length, droppedBalls: droppedBalls.length },
    error: null,
  };
}

export interface ScanResult { ok: boolean; skipped?: boolean; error: string | null; judged: number; created: number; counts?: AttentionReport['counts']; }

export async function runAttentionScan(now = new Date()): Promise<ScanResult> {
  const cfg = await getConfig();
  if (!cfg.attentionScanEnabled) {
    logger.info('attention: scan disabled (attentionScanEnabled=false) — skipping');
    return { ok: true, skipped: true, error: null, judged: 0, created: 0 };
  }

  const model = cfg.chatModel ?? 'claude-sonnet-5';
  const windowStartMs = now.getTime() - cfg.attentionWindowDays * 24 * 60 * 60_000;
  let judged = 0, created = 0;

  try {
    const ctx: SweepContext = {
      now,
      windowDate:    localDate(now),
      windowStartMs,
      lookaheadDays:  cfg.attentionLookaheadDays,
      graceHours:     cfg.attentionGraceHours,
      candidateCap:   cfg.attentionCandidateCap,
      devTeamAddresses: cfg.devTeamAddresses ?? [],
      model,
      recentClassifications: await fetchRecentClassifications(windowStartMs),
    };

    await reconcileOpenFindings(now, await readOpenFindings());

    for (const det of DETECTORS) {
      let candidates: AttentionCandidate[];
      try {
        candidates = await det.selectCandidates(ctx);
      } catch (err: any) {
        logger.warn('attention: selectCandidates failed — skipping detector this sweep', { detector: det.id, err: err?.message });
        continue;
      }
      for (const c of candidates.slice(0, ctx.candidateCap)) {
        const seenKey = c.seenKey ?? c.dedupKey;
        try {
          const seen = await seenVerdict(seenKey);
          if (seen === 'not' || (seen === 'needle' && await findingExists(c.dedupKey))) continue;
          const { verdict, correlationId } = await det.judge(c, model);
          judged++;
          if (verdict.isNeedle) {
            const { id, created: isNew } = await upsertAttentionFinding(det.verdictToFinding(c, verdict, correlationId, ctx.windowDate));
            if (isNew && !await settledAlready(id)) created++;
          }
          await markSeen(seenKey, verdict.isNeedle ? 'needle' : 'not');
        } catch (err: any) {
          logger.warn('attention: candidate judge failed — skipping', { detector: det.id, dedupKey: c.dedupKey, err: err?.message });
        }
      }
    }

    const report = buildReport(now, ctx.lookaheadDays, await readOpenFindings());
    await CACHE_DOC().set({ report: JSON.parse(JSON.stringify(report)), error: null, attemptedAt: now.toISOString() });
    logger.info('attention: sweep complete', { judged, created, ...report.counts });
    return { ok: true, error: null, judged, created, counts: report.counts };
  } catch (err: any) {
    const error = String(err?.message ?? err).slice(0, 200);
    await CACHE_DOC().set({ error, attemptedAt: now.toISOString() }, { merge: true }).catch(() => undefined);
    logger.error('attention: sweep failed', { error });
    return { ok: false, error, judged, created };
  }
}

export function usableReport(report: AttentionReport | undefined, now: Date): AttentionReport | null {
  if (!report) return null;
  return localDate(new Date(report.computedAt)) === localDate(now) && now.getTime() - Date.parse(report.computedAt) < MAX_REPORT_AGE_MS
    ? report : null;
}

export async function readAttentionReport(now = new Date()): Promise<{ report: AttentionReport | null; error: string | null }> {
  try {
    const d = (await CACHE_DOC().get()).data() as { report?: AttentionReport; error?: string | null } | undefined;
    return { report: usableReport(d?.report, now), error: d?.error ?? null };
  } catch (err: any) {
    return { report: null, error: String(err?.message ?? err).slice(0, 200) };
  }
}
