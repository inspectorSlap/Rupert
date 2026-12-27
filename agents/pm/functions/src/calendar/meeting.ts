import * as logger from 'firebase-functions/logger';
import { getUpcomingEvents, findAvailableSlots, AvailableSlot } from './reader';
import { scoreSlots, selectWithSpread } from './scorer';
import { decideScheduling, filterHardBlocked } from './scheduling-producer';
import { getSchedulingLessons } from './scheduling-lessons';
import { parseDateConstraintWithFallback, toStoredDateRange } from './date-parser';
import { MeetingRequest } from '../classifier/classify';
import { ParsedEmail } from '../gmail/reader';
import { savePendingMeeting, getHeldMeetings, getPendingMeetings, getSenderDoc, getActivePendingPreviewFact, saveMeetingReply } from '../firestore/db';
import { stripQuotedTail } from '../gmail/thread-compaction';
import { sendProactiveChatMessage, purgeStaleProposalsFromChatHistory } from '../gchat/proactive';
import { getConfig } from '../firestore/config';
import { PreferenceStore, getSchedulePreferences } from '../preferences/store';
import { ClientMeetingPreferencesSchema } from '../preferences/schema';
import { op, zone } from '../profile/settings';

export async function handleMeetingRequest(
  email: ParsedEmail,
  meetingReq: MeetingRequest,
  ticketTaskUrl?: string | null,
): Promise<void> {
  logger.info('Handling meeting request', {
    messageId:       email.messageId,
    from:            email.fromEmail,
    durationMinutes: meetingReq.durationMinutes,
    dateConstraints: meetingReq.dateConstraints,
  });

  const pendingStack = await getPendingMeetings();

  await purgeStaleProposalsFromChatHistory();

  const cfg = await getConfig();

  const [userPrefs, senderDoc] = await Promise.all([
    getSchedulePreferences(),
    getSenderDoc(email.fromEmail).catch(() => null),
  ]);

  const prefsResult = ClientMeetingPreferencesSchema.safeParse(senderDoc?.meetingPreferences ?? undefined);
  const clientPrefs = prefsResult.success ? (prefsResult.data ?? null) : null;
  if (!prefsResult.success) {
    logger.warn('handleMeetingRequest: invalid client meeting preferences — using none', {
      fromEmail: email.fromEmail,
      error:     prefsResult.error.flatten(),
    });
  }

  const parsedDate = await parseDateConstraintWithFallback(meetingReq.dateConstraints, new Date(), zone, userPrefs.workingDays);
  const { searchFrom, searchDays, workdayStart, workdayEnd } = parsedDate;

  const daysToSearchEnd = Math.ceil(
    (searchFrom.getTime() + searchDays * 86_400_000 - Date.now()) / 86_400_000
  ) + 2;
  const eventFetchDays  = Math.max(cfg.calendarDaysSlotFinder, daysToSearchEnd);

  const events = await getUpcomingEvents(eventFetchDays, cfg.calendarMaxResultsSlots);

  const rawSlots = findAvailableSlots(events, {
    durationMinutes: meetingReq.durationMinutes,
    days:            searchDays,
    startAfter:      searchFrom,
    workdayStart:    workdayStart ?? cfg.workdayStartHour,
    workdayEnd:      workdayEnd   ?? cfg.workdayEndHour,
    timeZone:        zone,
    workingDays:     userPrefs.workingDays,
    maxSlots:        20,
  });

  const cleanPool = filterHardBlocked(rawSlots, userPrefs, zone);
  let slotsInWindow: AvailableSlot[];
  const activePreview = await getActivePendingPreviewFact();
  const decision = await decideScheduling({
    email, meetingReq, events, cleanPool, resolved: parsedDate,
    userPrefs, clientPrefs, pendingStack, activePreview, now: new Date(), tz: zone,
  });

  if (decision === null) {
    const scored = scoreSlots(cleanPool, userPrefs, clientPrefs ?? undefined, zone);
    slotsInWindow = selectWithSpread(scored, 5);
    logger.info('handleMeetingRequest: producer returned null — deterministic fallback', {
      from: email.fromEmail, rawCount: rawSlots.length, selectedCount: slotsInWindow.length,
      topSlots: slotsInWindow.map(s => s.label), clientPrefs: clientPrefs ?? 'none',
    });
  } else if (decision.surfaceNow === false || decision.intent === 'hold') {
    logger.info('handleMeetingRequest: producer held — no proposal sent', {
      from: email.fromEmail, intent: decision.intent, surfaceNow: decision.surfaceNow,
      targetMeetingId: decision.targetMeetingId, rationale: decision.rationale.slice(0, 160),
    });
    return;
  } else if (decision.intent === 'confirm_booking') {
    logger.info('handleMeetingRequest: producer intent=confirm_booking — no handler action', {
      from: email.fromEmail, targetMeetingId: decision.targetMeetingId,
    });
    return;
  } else if (decision.intent === 'ask_clarification') {
    await sendProactiveChatMessage(
      `📅 Meeting Request — ${email.from} (${email.fromEmail})\n` +
      `Subject: "${email.subject}"\n` +
      `They want: ${meetingReq.durationMinutes}-min · ${meetingReq.dateConstraints}\n\n` +
      `I need a steer before proposing times: ${decision.rationale}\n` +
      `Reply with how you'd like to handle it.`,
      { recordInHistory: true },
    );
    logger.info(`handleMeetingRequest: producer asked for clarification — surfaced to ${op.name}`, {
      from: email.fromEmail, rationale: decision.rationale.slice(0, 160),
    });
    return;
  } else {
    slotsInWindow = decision.proposedSlots;
    logger.info('handleMeetingRequest: on-lens producer decided', {
      from: email.fromEmail, intent: decision.intent, selectedCount: slotsInWindow.length,
      targetMeetingId: decision.targetMeetingId, rationale: decision.rationale.slice(0, 160),
    });
  }

  if (slotsInWindow.length > 0) {
    const meetingId = await savePendingMeeting({
      messageId:       email.messageId,
      threadId:        email.threadId,
      fromEmail:       email.fromEmail,
      fromName:        email.from,
      subject:         email.subject,
      durationMinutes: meetingReq.durationMinutes,
      dateConstraints: meetingReq.dateConstraints,
      notes:           meetingReq.notes,
      proposedSlots:   slotsInWindow,
      status:          'pending',
      requestType:     decision?.requestType ?? 'general',
      ticketTaskUrl:   ticketTaskUrl ?? null,
      parsedDateRange: toStoredDateRange(parsedDate),
      brandId:         email.sender.brand,
    });

    PreferenceStore.recordEvent('calendar', 'slots_proposed', {
      clientEmail:     email.fromEmail,
      slots:           slotsInWindow.map(s => ({ label: s.label, start: s.start })),
      dateConstraints: meetingReq.dateConstraints,
    }).catch(() => {});

    const slotList = slotsInWindow.map((s, i) => `  ${i + 1}. ${s.label}`).join('\n');

    const dayKey = (d: Date) => d.toLocaleDateString('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const requestedDayStr = searchFrom.toLocaleDateString('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' });
    const dateMismatchLine = (searchDays === 1 && dayKey(new Date(slotsInWindow[0].start)) !== dayKey(searchFrom))
      ? `\n⚠️ No availability on ${requestedDayStr} — showing next open slots instead.\n`
      : '';

    const requestType = decision?.requestType ?? 'general';
    const client      = (email.fromEmail.split('@')[1] || '').toLowerCase();
    const priorLessons = client ? await getSchedulingLessons(client, requestType) : [];
    const priorLine = priorLessons.length
      ? `↳ prior: ${priorLessons.length} past ${requestType} for ${client} — most recently you ` +
        `${priorLessons[0].decision === 'offer_times' ? 'offered times' : 'sent the invite'}\n`
      : '';

    await sendProactiveChatMessage(
      `📅 ${email.from} (${email.fromEmail}) asked for time — "${meetingReq.dateConstraints}"\n` +
      `Request type: ${requestType}\n` +
      `${dateMismatchLine}` +
      `You're free:\n${slotList}\n` +
      `${priorLine}\n` +
      `How do you want to handle it?\n` +
      ` • Offer times (they send the invite) → I hold the slot(s) + reply offering them.  e.g. "offer 1"  ·  "offer both"\n` +
      ` • Send an invite (you host) → e.g. "invite 2"\n` +
      ` • "skip"\n` +
      `Meeting ID: ${meetingId}`,
      { recordInHistory: true },
    );

    logger.info('Meeting a/b card sent via proactive DM', { meetingId, slots: slotsInWindow.length, requestType, priors: priorLessons.length });

  } else {
    const rawFallback    = findAvailableSlots(events, { durationMinutes: meetingReq.durationMinutes, days: 14, timeZone: zone, workingDays: userPrefs.workingDays, maxSlots: 20 });
    const scoredFallback = scoreSlots(rawFallback, userPrefs, clientPrefs ?? undefined, zone);
    const fallbackSlots  = selectWithSpread(scoredFallback, 5);

    const meetingId = await savePendingMeeting({
      messageId:       email.messageId,
      threadId:        email.threadId,
      fromEmail:       email.fromEmail,
      fromName:        email.from,
      subject:         email.subject,
      durationMinutes: meetingReq.durationMinutes,
      dateConstraints: meetingReq.dateConstraints,
      notes:           meetingReq.notes,
      proposedSlots:   fallbackSlots,
      status:          'conflict',
      ticketTaskUrl:   ticketTaskUrl ?? null,
      parsedDateRange: toStoredDateRange(parsedDate),
      brandId:         email.sender.brand,
    });

    const altText = fallbackSlots.length
      ? fallbackSlots.map((s, i) => `  ${i + 1}. ${s.label}`).join('\n')
      : '  No open slots in the next 2 weeks.';
    await sendProactiveChatMessage(
      `⚠️ Meeting Conflict — ${email.from} (${email.fromEmail})\n` +
      `Subject: "${email.subject}"\n` +
      `They want: ${meetingReq.durationMinutes}-min · ${meetingReq.dateConstraints}\n\n` +
      `Your calendar has no open slots matching "${meetingReq.dateConstraints}".\n\n` +
      `Next available slots (outside their requested window):\n${altText}\n\n` +
      `Reply "book [slot #]" to propose an alternative, or tell me how to respond.\n` +
      `Meeting ID: ${meetingId}`,
      { recordInHistory: true },
    );

    logger.info('Meeting conflict notified via proactive DM', {
      meetingId,
      requestedWindow: meetingReq.dateConstraints,
      alternatives:    fallbackSlots.length,
    });
  }
}

/** An answer in a thread where times were offered and are still held. The operator hears of it with the times ready to book. */
export async function handleOfferReply(email: ParsedEmail): Promise<void> {
  const held = (await getHeldMeetings()).find(m => m.threadId === email.threadId);
  if (!held) return;
  const open = held.proposedSlots
    .map((slot, i) => ({ ...slot, number: i + 1 }))
    .filter(slot => held.offeredSlots?.includes(slot.start) && Date.parse(slot.start) > Date.now());
  if (!open.length) return;

  const text = stripQuotedTail(email.body ?? '', 'balanced').text.trim();
  await saveMeetingReply(held.id, text);
  await sendProactiveChatMessage(
    `📅 ${email.from} (${email.fromEmail}) answered your offer\n` +
    `"${text}"\n\n` +
    `On hold:\n${open.map(slot => `  ${slot.number}. ${slot.label}`).join('\n')}\n\n` +
    ` • Send the invite → "invite ${open[0].number}"\n` +
    ` • Drop it → "release holds for this meeting"\n` +
    `Meeting ID: ${held.id}`,
    { recordInHistory: true },
  );
  logger.info('Reply to offered times sent to chat', { meetingId: held.id, messageId: email.messageId, slots: open.length });
}
