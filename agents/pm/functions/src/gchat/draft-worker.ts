import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { claimOperation, getPendingMeetingById, markPendingMeetingHeld, saveDraftRecord, type PendingMeetingDoc } from '../firestore/db';
import { createOfferTimesDraft, createOutboundMeetingRescheduleDraft, type OutboundRescheduleInput } from '../gmail/drafts';
import { placeHolds } from '../calendar/holds';
import { writeSchedulingLesson } from '../calendar/scheduling-lessons';
import { sendProactiveChatMessage } from './proactive';
import { zone } from '../profile/settings';

/** Drafts asked for in chat. Chat answers at once, and Google slows a service down once it has answered, so a worker writes them. */
export const CHAT_DRAFTS = 'chatDrafts';

export type ChatDraft =
  | { kind: 'offer'; meetingId: string; slots: PendingMeetingDoc['proposedSlots'] }
  | { kind: 'reschedule'; toEmail: string; context: OutboundRescheduleInput['rescheduleContext'] };

export async function queueChatDraft(job: ChatDraft): Promise<void> {
  await db.collection(CHAT_DRAFTS).add(JSON.parse(JSON.stringify({ ...job, createdAtMs: Date.now() })));
}

/** Google can deliver one job twice. The second does nothing. */
export async function runChatDraft(id: string, job: ChatDraft): Promise<void> {
  if (!await claimOperation('chat-draft', id)) return;
  const name = job.kind === 'offer' ? (await getPendingMeetingById(job.meetingId))?.subject ?? 'that request' : job.context.meetingTitle;
  try {
    await (job.kind === 'offer' ? offerTimes(job) : askToMove(job));
  } catch (err: any) {
    logger.error('A draft asked for in chat failed', { id, kind: job.kind, err: err?.message });
    await sendProactiveChatMessage(job.kind === 'offer'
      ? `⚠️ Couldn't finish holding those times / drafting the offer for "${name}" — check the Drafts tab or try again.\nError: ${err?.message ?? 'unknown'}`
      : `⚠️ Couldn't draft the reschedule request for "${name}" — ${err?.message ?? 'unknown error'}. Try again or write it manually.`,
    ).catch(() => {});
  }
}

async function offerTimes({ meetingId, slots: chosen }: Extract<ChatDraft, { kind: 'offer' }>): Promise<void> {
  const meeting = await getPendingMeetingById(meetingId);
  if (!meeting) throw new Error('The meeting request is gone');
  const offeredSlots = [...new Set([...(meeting.offeredSlots ?? []), ...chosen.map(s => s.start)])];
  const placed = await placeHolds({
    meetingId, threadId: meeting.threadId, requesterName: meeting.fromName, slots: chosen, tz: zone,
  });
  await markPendingMeetingHeld(meetingId, placed.map(p => p.eventId), offeredSlots);

  const draft = await createOfferTimesDraft({
    toEmail: meeting.fromEmail, toName: meeting.fromName, threadId: meeting.threadId,
    messageId: meeting.messageId, subject: meeting.subject, brandId: meeting.brandId,
    slotLabels: chosen.map(s => s.label),
  });
  await saveDraftRecord({
    taskId: meetingId, taskName: meeting.subject, taskUrl: '', toEmail: meeting.fromEmail,
    toName: meeting.fromName, subject: draft.subject, draftId: draft.draftId, draftUrl: draft.draftUrl,
    triggerStatus: 'meeting_offer', body: draft.body, threadId: meeting.threadId,
  }).catch((e: any) => logger.warn('offer draft record save failed', { err: e?.message }));

  await writeSchedulingLesson({
    client: (meeting.fromEmail.split('@')[1] || '').toLowerCase(), clientEmail: meeting.fromEmail,
    requestType: meeting.requestType ?? 'general', threadId: meeting.threadId,
    decision: 'offer_times', chosenSlots: chosen.map(s => s.label),
  }).catch(() => {});

  await sendProactiveChatMessage(
    `✅ Held ${placed.length} slot(s) — ${chosen.map(s => s.label).join(', ')} — and the offer-times reply is in your Drafts for approval. The holds come off automatically when the invite lands (or say "release holds for this meeting").`,
  ).catch(() => {});
  logger.info('Offer holds + draft created', { meetingId, held: placed.length, draftId: draft.draftId });
}

async function askToMove({ toEmail, context }: Extract<ChatDraft, { kind: 'reschedule' }>): Promise<void> {
  const toName = toEmail.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const draft = await createOutboundMeetingRescheduleDraft({ toEmail, toName, rescheduleContext: context });
  await sendProactiveChatMessage(
    `✉️ Reschedule draft ready for "${context.meetingTitle}" — review and send when you're happy with it: ${draft.draftUrl}`,
  ).catch(() => {});
  logger.info('Reschedule draft created', { draftId: draft.draftId, to: toEmail });
}
