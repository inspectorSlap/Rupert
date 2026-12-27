import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { getConfig } from '../firestore/config';
import { getClickUpListsList } from '../firestore/db';
import { zone } from '../profile/settings';
import { WisprNotConnected } from '../wispr/auth';
import { recordingForCalendarEvent, withWispr, type CalendarRecording } from '../wispr/meetings';
import { MEETING_CHECKS, type MeetingCheck, type MeetingOutcome, type EnqueueCheck } from './calendar-watch';
import { createSummaryDraft, summarySubject } from './summary-draft';
import { triageMeeting, type TriageVerdict } from './triage';

export interface CheckTask { key: string; endMs: number; attempt: number }

export interface CheckDeps {
  enqueue:   EnqueueCheck;
  notify:    (text: string, opts?: { recordInHistory?: boolean }) => Promise<void>;
  recording: (eventId: string) => Promise<CalendarRecording>;
  draft:     (to: string[], subject: string, summary: string) => Promise<string>;
  triage:    typeof triageMeeting;
}

export const defaultCheckDeps = (enqueue: EnqueueCheck, notify: CheckDeps['notify']): CheckDeps => ({
  enqueue, notify,
  recording: eventId => withWispr(client => recordingForCalendarEvent(client, eventId)),
  draft: createSummaryDraft,
  triage: triageMeeting,
});

function when(startMs: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(startMs));
}

export type CheckResult = 'stale' | 'disabled' | 'requeued' | 'not-recorded' | 'no-summary' | 'done' | 'error';

export async function runMeetingCheck(task: CheckTask, deps: CheckDeps): Promise<CheckResult> {
  const cfg = await getConfig();
  if (!cfg.meetingChecksEnabled) return 'disabled';
  const ref = db.collection(MEETING_CHECKS).doc(task.key);
  const meeting = (await ref.get()).data() as MeetingCheck | undefined;
  if (!meeting || meeting.status === 'cancelled' || meeting.status === 'done' || meeting.endMs !== task.endMs) return 'stale';

  const delays = cfg.meetingCheckDelaysMinutes?.length ? cfg.meetingCheckDelaysMinutes : [20, 60, 180];
  const last = task.attempt >= delays.length;
  const label = `"${meeting.title}" (${when(meeting.startMs, zone)})`;
  const requeue = async () => {
    await deps.enqueue(task.key, task.endMs, task.attempt + 1, meeting.endMs + delays[task.attempt] * 60_000);
    return 'requeued' as const;
  };
  const finish = async (outcome: Omit<MeetingOutcome, 'checkedAtMs'>, wisprMeetingId: string | null = null) => {
    await ref.update({ status: 'done', outcome: { ...outcome, checkedAtMs: Date.now() }, wisprMeetingId, updatedAtMs: Date.now() });
  };

  let rec: CalendarRecording;
  try {
    rec = await deps.recording(meeting.eventId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Meeting check: Wispr read failed', { key: task.key, attempt: task.attempt, message });
    if (!last) return requeue();
    const signedOut = err instanceof WisprNotConnected;
    if (!signedOut) await deps.notify(`⚠️ Couldn't check Wispr for ${label}: ${message.slice(0, 200)}`);
    await finish({ recorded: false, summary: false, transcript: false, note: `Wispr read failed: ${message.slice(0, 300)}` });
    return 'error';
  }

  if (!rec.recorded) {
    if (!last) return requeue();
    await deps.notify(`🎙️ No Wispr recording for ${label}.`);
    await finish({ recorded: false, summary: false, transcript: false, note: 'not recorded' });
    return 'not-recorded';
  }
  if (!rec.finalized || !rec.summary.trim()) {
    if (!last) return requeue();
    await deps.notify(`🎙️ Wispr recorded ${label}, but its summary still wasn't finished ${delays[delays.length - 1]} minutes after the meeting.`);
    await finish({ recorded: true, summary: false, transcript: rec.hasTranscript, note: 'summary unfinished' }, rec.meetingId);
    return 'no-summary';
  }

  let draftId: string | null = null, draftError: string | null = null;
  if (cfg.meetingSummaryDraftsEnabled) {
    const claimed = await db.runTransaction(async tx => {
      const cur = (await tx.get(ref)).data() as MeetingCheck & { draftClaimedAtMs?: number };
      if (cur.draftClaimedAtMs) return false;
      tx.update(ref, { draftClaimedAtMs: Date.now() });
      return true;
    });
    if (claimed) {
      try {
        draftId = await deps.draft(meeting.attendees.map(a => a.email), summarySubject(meeting.title, meeting.startMs, zone), rec.summary);
      } catch (err) {
        draftError = err instanceof Error ? err.message : String(err);
        logger.error('Meeting summary draft failed', { key: task.key, draftError });
        await deps.notify(`⚠️ The summary draft for ${label} wasn't created: ${draftError.slice(0, 200)}`);
      }
    } else {
      draftError = 'an earlier check already started this draft; check Gmail drafts';
    }
  }

  let triage: TriageVerdict | null = null, triageError: string | null = null;
  if (cfg.meetingTriageEnabled) {
    try {
      const lists = (await getClickUpListsList()).map(l => ({ listKey: l.id, listName: l.displayName, description: l.promptDescription ?? '' }));
      triage = await deps.triage({ title: meeting.title, attendees: meeting.attendees.map(a => a.name || a.email), summary: rec.summary }, lists);
      if (triage.ticketWorthy) {
        const names = triage.lists.map(k => lists.find(l => l.listKey === k)?.listName ?? k).join(', ');
        await deps.notify(
          `📝 ${label} looks like it has ClickUp work for ${names}: ${triage.reason}\n` +
          `Say "pull tickets from ${meeting.title}" and I'll run the transcript for your review.`,
          { recordInHistory: true },
        );
      }
    } catch (err) {
      triageError = err instanceof Error ? err.message : String(err);
      logger.warn('Meeting triage failed', { key: task.key, triageError });
    }
  }

  if (!rec.hasTranscript) await deps.notify(`🎙️ Wispr summarized ${label} but has no transcript for it.`);
  await finish({
    recorded: true, summary: true, transcript: rec.hasTranscript, draftId, draftError,
    triage: triage ? { ticketWorthy: triage.ticketWorthy, reason: triage.reason, lists: triage.lists } : null, triageError,
  }, rec.meetingId);
  return 'done';
}
