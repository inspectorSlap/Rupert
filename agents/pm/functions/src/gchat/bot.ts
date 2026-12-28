import { flaggedIn, sentSince, type Flagged } from '../attention/sent-since';
import { LABELS as ATTENTION_LABELS, readClosedFindings, readOpenFindings, reviewFinding, type AttentionFinding } from '../attention/schema';
import * as logger from 'firebase-functions/logger';
import type { VerifiedChatEvent } from './access';
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'crypto';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { getUpcomingEvents, buildCalendarContext, detectConflicts, CalendarEvent, type AvailableSlot } from '../calendar/reader';
import { findOpenSlots } from '../calendar/open-slots';
import { unbackedBookingClaims, type KnownEvent } from '../calendar/booking-claims';
import { lookupContacts, contactLookupText } from '../contacts/lookup';
import { bareNumber, slotForBareNumber } from './slot-reply';
import { db, admin } from '../firestore/admin';
import { mapDocs, createReminder, findSendersByName, findKnownContactsByName, getPendingMeetings, getHeldMeetings, getPendingMeetingById, updatePendingMeetingStatus, dismissPendingMeeting, PendingMeetingDoc, getChatHistory, appendChatHistory, getClickUpListsMap, getSenderDoc, updatePendingMeetingSlots, type ChatTurn } from '../firestore/db';
import { bulkUpdateTasks, linkTasks, queryClickupTasks } from '../clickup/bulk';
import { getStatusMaps, isOpen } from '../clickup/statuses';
import { getTaskFull, getManyTasksFull, parseTaskIdFromUrl, TaskFull } from '../clickup/task-detail';
import { queryClassifications } from '../classifier/query';
import { scoreSlots, selectWithSpread } from '../calendar/scorer';
import { getSchedulePreferences } from '../preferences/store';
import { ClientMeetingPreferencesSchema } from '../preferences/schema';
import { releaseHoldsByMeeting, releaseAllHolds, releaseHoldsToday } from '../calendar/holds';
import { resolveEventTime, zoneLabel } from '../calendar/wall-time';
import { suppressConflict, isConflictSuppressed } from '../calendar/conflict-suppression';
import { GMAIL_USER } from '../config';
import { fetchEmailByMessageId } from '../gmail/reader';
import { getGmailApi } from '../gmail/auth';
import { saveRupertChatSpace } from './proactive';
import { queueChatDraft } from './draft-worker';
import { fmtDate, fmtDateTime, fmtTime, fmtNow } from '../utils/date';
import { checkWeekday } from '../calendar/weekday-guard';
import { getConfig } from '../firestore/config';
import { approveDashboardBooking, beginBookingTurn, bookingMeetingDetails, confirmChatBooking, isBookableMeeting, isPlainApproval, saveChatBookingPreview, type BookingTurn } from '../calendar/booking-consent';
import type { BookingProgress } from '../calendar/booking-operations';
import { findMeeting, startTranscriptRun, runLink } from '../meetings/runs';
import { withWispr } from '../wispr/meetings';
import { WisprNotConnected } from '../wispr/auth';
import { settings, op, org, ex, zone, isValidTimeZone } from '../profile/settings';
import { meetingService, savedMeetingService } from '../conference/services';
import { clockOf, daysBetween, fromClock, instantOf, localDay, sayWhen, zoneAt } from '../platform/local-time';

export interface ChatResponse {
  text?: string;
  cardsV2?: object[];
  hostAppDataAction?: object;
}

function textReply(text: string): ChatResponse {
  return {
    hostAppDataAction: {
      chatDataAction: {
        createMessageAction: {
          message: { text },
        },
      },
    },
  };
}

export async function handleChatEvent(event: VerifiedChatEvent): Promise<ChatResponse> {
  const reply = (text: string): ChatResponse => event.format === 'addon' ? textReply(text) : { text };
  if (event.type === 'REMOVED_FROM_SPACE') return {};
  if (event.type === 'MESSAGE' && !event.text) return {};

  await saveRupertChatSpace(event.spaceName);
  if (event.type === 'ADDED_TO_SPACE') {
    return reply("👋 Hi, I'm Rupert — your email intelligence agent. Ask me about recent client emails, ClickUp task status, or what's been actioned.");
  }

  const spaceId = event.spaceName.replace(/\//g, '_');
  const conversationKey = (event.threadName ?? event.spaceName).replace(/\//g, '_');
  const cfg = await getConfig();
  const history = await getChatHistory(spaceId, cfg.chatHistoryLimit)
    .catch(() => [] as ChatTurn[]);
  let text: string;
  try {
    const answer = await answerQuestion(event.text, history, 'gchat', conversationKey, event.userName, event.spaceName);
    text = answer.text ?? '';
  } catch (err: any) {
    logger.warn('answerQuestion failed in GChat handler', { err: err?.message });
    text = `Sorry, I ran into an error: ${err?.message ?? 'unknown error'}. Try rephrasing or ask again in a moment.`;
  }
  appendChatHistory(spaceId, [
    { role: 'user', content: event.text },
    { role: 'assistant', content: text },
  ]).catch(() => {});
  return reply(text);
}

export async function answerQuestion(
  question: string,
  history: ChatTurn[] = [],
  source: 'gchat' | 'dashboard' = 'gchat',
  conversationId?: string,
  actor?: string,
  bookingConversationId = conversationId,
): Promise<{ text: string }> {
  const bookingScope = actor && bookingConversationId ? { source, actor, conversation: bookingConversationId } : undefined;
  const explicit = /^confirm booking ([a-f0-9-]+)$/i.exec(question.trim());
  const approval = isPlainApproval(question);
  if (bookingScope && (explicit || approval)) {
    try {
      // Once a preview is booked, a "yes" repeats its result only while that booking is still the subject.
      const last = history.filter(m => m.role === 'assistant').at(-1);
      const repeat = !!explicit || !last || BOOKING_REPLY.test(last.content);
      const approved = await confirmChatBooking(bookingScope, explicit?.[1]?.toLowerCase(), { repeat });
      if (approved) return { text: bookingProgressMessage(approved) };
    } catch (err) {
      return { text: err instanceof Error ? err.message : 'The booking approval could not be verified.' };
    }
  }
  if (explicit) return { text: 'No matching active booking preview in this conversation.' };
  // A "yes" to a preview that is gone must not reach the model, which has answered it with "Done, booked".
  if (bookingScope && approval && answersBookingPreview(history)) {
    return { text: 'That booking preview is no longer active (it expired or was replaced), so no calendar event was created. Ask for the booking again and confirm the new preview.' };
  }
  const bookingTurn = bookingScope ? await beginBookingTurn(bookingScope) : undefined;
  if (bareNumber(question) !== null) {
    const open = await getPendingMeetings().catch(() => []);
    const picked = slotForBareNumber(question, history, open);
    if (picked) return { text: await offerSlots(picked.meeting, [picked.slot]) };
  }
  const cfg = await getConfig();

  const [classifications, alerts, taskResult, calendarEvents, pendingMeetings, heldMeetings, attention] = await Promise.all([
    getRecentClassifications(cfg.classificationsLimit),
    getUnresolvedAlerts(cfg.alertsLimit),
    getRecentTaskStates(cfg.tasksLimit),
    getUpcomingEvents(cfg.calendarDaysContext, cfg.calendarMaxResultsChat),
    getPendingMeetings().catch((err: any) => {
      logger.warn('getPendingMeetings failed — index may still be building', { err: err?.message });
      return [] as (PendingMeetingDoc & { id: string })[];
    }),
    getHeldMeetings().catch((err: any) => {
      logger.warn('getHeldMeetings failed', { err: err?.message });
      return [] as (PendingMeetingDoc & { id: string })[];
    }),
    attentionContext(),
  ]);

  const context = buildContext(classifications, alerts, taskResult.tasks, calendarEvents, taskResult.capped, pendingMeetings, cfg.tasksLimit, heldMeetings, attention);

  // Cards of closed requests are dropped. A held request's card stays, marked with what was offered.
  const cleanHistory = _stripStaleMeetingReferences(history, pendingMeetings.map(m => m.id), heldMeetings);

  const text = await askClaude(question, context, cleanHistory, source, cfg, conversationId, bookingTurn, calendarEvents);

  return { text };
}

/** Drops PM's messages whose Meeting IDs are all closed. A held request's card is what "send the invite for #2"
 *  refers to, so it stays, with a line saying which times were offered. */
function _stripStaleMeetingReferences(
  history: ChatTurn[],
  activeMeetingIds: string[],
  held: (PendingMeetingDoc & { id: string })[],
): ChatTurn[] {
  if (!history.length) return history;
  const activeSet = new Set([...activeMeetingIds, ...held.map(m => m.id)]);
  const ID_RE     = /Meeting ID:\s*([A-Za-z0-9_-]+)/g;

  let dropped = 0;
  const filtered = history.filter(m => {
    if (m.role !== 'assistant') return true;
    const ids = Array.from(m.content.matchAll(ID_RE), x => x[1]);
    if (!ids.length) return true;
    const anyActive = ids.some(id => activeSet.has(id));
    if (anyActive) return true;
    dropped++;
    return false;
  });

  if (dropped > 0) {
    logger.info('answerQuestion: stripped stale meeting references from history', {
      dropped,
      activeCount: activeSet.size,
    });
  }
  return filtered.map(m => {
    const card = m.role === 'assistant' ? held.find(h => m.content.includes(`Meeting ID: ${h.id}`)) : undefined;
    return card ? { ...m, content: `${m.content}\n[Since this card: ${_offeredText(card)}]` } : m;
  });
}

/** Which of a held request's times were offered, by the numbers on its card. */
function _offeredText(meeting: PendingMeetingDoc): string {
  const offered = meeting.proposedSlots
    .map((s, i) => (meeting.offeredSlots ?? []).includes(s.start) ? `#${i + 1} ${s.label}` : '')
    .filter(Boolean);
  return `${offered.join(' and ') || 'times'} offered to ${meeting.fromName} and held; ${meeting.reply ? `they answered: "${meeting.reply.text}"` : 'waiting for their invite'}.`;
}

async function getRecentClassifications(limit: number): Promise<any[]> {
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const snap = await db.collection('classifications')
    .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(since))
    .orderBy('timestamp', 'desc')
    .limit(limit)
    .get();
  return mapDocs(snap);
}

async function getUnresolvedAlerts(limit: number): Promise<any[]> {
  const snap = await db.collection('alerts')
    .where('resolved', '==', false)
    .orderBy('timestamp', 'desc')
    .limit(limit)
    .get();
  return mapDocs(snap);
}

/** For a list whose statuses nobody has explained. */
const ACTIVE_STATUSES = ['to do', 'in progress', 'open', 'in review', 'blocked'];

async function getRecentTaskStates(taskLimit: number): Promise<{ tasks: any[]; capped: boolean }> {
  const snap = await db.collection('clickupTasks')
    .orderBy('lastUpdated', 'desc')
    .limit(taskLimit)
    .get();
  const all   = snap.docs.map(d => d.data());
  const maps   = await getStatusMaps();
  const active = all.filter(t => {
    const meanings = maps.get(t.listId);
    return meanings ? isOpen(meanings, t.status, !!t.dateClosed) : ACTIVE_STATUSES.includes((t.status ?? '').toLowerCase());
  });
  const tasks  = active.length ? active : all;
  return { tasks, capped: all.length >= taskLimit };
}

function _msFromTs(ts: any): number {
  if (!ts) return 0;
  if (ts?.toDate) return ts.toDate().getTime();
  if (typeof ts === 'number') return ts;
  return new Date(ts).getTime();
}

function _daysSince(ts: any): number {
  return Math.floor((Date.now() - _msFromTs(ts)) / 86400000);
}

function _taskFlags(t: any): string {
  const flags: string[] = [];
  if (t.dueDate) {
    const late = daysBetween(localDay(t.dueDate, zone), localDay(new Date(), zone));
    if (late > 0) flags.push(`⚠️ OVERDUE ${late}d`);
  }

  const daysSinceUpdate = _daysSince(t.lastUpdated);
  if (daysSinceUpdate >= 7) flags.push(`🔁 Stagnant ${daysSinceUpdate}d`);

  return flags.length ? ` | ${flags.join(' | ')}` : '';
}

function _classSummary(classifications: any[]): string {
  const sevenDaysAgo = Date.now() - 7 * 86400000;
  const recent = classifications.filter(c => _msFromTs(c.timestamp) > sevenDaysAgo);
  const byBrand: Record<string, Record<string, number>> = {};
  for (const c of recent) {
    if (!byBrand[c.brand]) byBrand[c.brand] = {};
    byBrand[c.brand][c.action] = (byBrand[c.brand][c.action] ?? 0) + 1;
  }
  const parts = Object.entries(byBrand).map(([brand, counts]) => {
    const detail = Object.entries(counts).map(([a, n]) => `${n} ${a}`).join(', ');
    return `${brand}: ${detail}`;
  });
  const sevenDay = recent.length
    ? `7-day summary: ${recent.length} total | ${parts.join(' | ')}`
    : '7-day summary: none.';

  const byMonthBrand: Record<string, Record<string, number>> = {};
  for (const c of classifications) {
    const key = localDay(c.timestamp, zone).slice(0, 7);
    if (!key) continue;
    if (!byMonthBrand[key]) byMonthBrand[key] = {};
    byMonthBrand[key][c.brand] = (byMonthBrand[key][c.brand] ?? 0) + 1;
  }
  const monthLines = Object.keys(byMonthBrand)
    .sort()
    .map(month => {
      const total = Object.values(byMonthBrand[month]).reduce((a, b) => a + b, 0);
      const brands = Object.entries(byMonthBrand[month])
        .sort(([, a], [, b]) => b - a)
        .map(([brand, n]) => `${brand}:${n}`)
        .join(', ');
      return `  ${month}: ${total} total | ${brands}`;
    });
  const monthBlock = monthLines.length
    ? `Per-month volume (by brand):\n${monthLines.join('\n')}`
    : '';

  return [sevenDay, monthBlock].filter(Boolean).join('\n');
}

function buildContext(classifications: any[], alerts: any[], tasks: any[], calendarEvents: any[] = [], tasksCapped = false, pendingMeetings: (PendingMeetingDoc & { id: string })[] = [], taskLimit = 200, heldMeetings: (PendingMeetingDoc & { id: string })[] = [], attention = ''): string {
  const classSummary = _classSummary(classifications);
  const dayAgo = Date.now() - 24 * 3600_000;
  const class24hLines = classifications
    .filter(c => _msFromTs(c.timestamp) > dayAgo)
    .slice(0, 15)
    .map(c => `- [${fmtDate(c.timestamp)}] ${c.action.toUpperCase()} | ${c.brand} | From: ${c.fromEmail} | Subject: "${c.subject}"${c.taskUrl ? ` | ClickUp: ${c.taskUrl}` : ''}`)
    .join('\n');

  const alertLines = alerts.map(a => {
    const age = daysBetween(localDay(a.timestamp, zone), localDay(new Date(), zone));
    const ageStr = age === 0 ? 'today' : `${age}d unresolved`;
    return `- [${fmtDate(a.timestamp)}] UNRESOLVED ALERT (${ageStr}) | ${a.brand} | From: ${a.fromEmail} | Subject: "${a.subject}"`;
  }).join('\n');

  const dueMsOf = (t: any) => instantOf(t.dueDate, zone)?.getTime() ?? NaN;
  const byList: Record<string, number> = {};
  for (const t of tasks) byList[t.listName ?? 'unknown'] = (byList[t.listName ?? 'unknown'] ?? 0) + 1;
  const listCounts = Object.entries(byList).sort(([, a], [, b]) => b - a).map(([l, n]) => `${l}: ${n}`).join(' | ');
  const dueSoon = tasks
    .filter(t => { if (t.dateClosed) return false; const d = dueMsOf(t); return !isNaN(d) && d < Date.now() + 7 * 86400000; })
    .sort((a, b) => dueMsOf(a) - dueMsOf(b))
    .slice(0, 25)
    .map(t => `- "${t.taskName}" | ${t.listName} | ${t.status} | Assignees: ${(t.assignees ?? []).join(', ') || 'none'} | Due: ${sayWhen(t.dueDate, zone, 'day', 'none')}${_taskFlags(t)}`)
    .join('\n');
  const taskSummary = [
    tasks.length ? `${tasks.length} tasks in the synced cache${tasksCapped ? ` (at the ${taskLimit}-task cap — older tasks not shown; use query_clickup_tasks for the authoritative count)` : ''}. By list: ${listCounts}` : 'None synced yet.',
    dueSoon ? `Due or overdue (next 7d):\n${dueSoon}` : '',
  ].filter(Boolean).join('\n');

  const meetingLines = pendingMeetings.map(m => {
    const statusLabel = m.status === 'conflict' ? '⚠️ CONFLICT' : '📅 PENDING';
    const slotLines = m.proposedSlots.slice(0, 5)
      .map((s, i) => `    ${i + 1}. ${s.label}`)
      .join('\n');
    return [
      `- [${statusLabel}] ID:${m.id} | From: ${m.fromName} (${m.fromEmail}) | ${m.durationMinutes}min | Wants: "${m.dateConstraints}"`,
      `  Subject: "${m.subject}"`,
      m.notes ? `  Notes: ${m.notes}` : '',
      `  Proposed slots:\n${slotLines}`,
    ].filter(Boolean).join('\n');
  }).join('\n\n');

  const heldLines = heldMeetings.map(m => [
    `- ID:${m.id} | From: ${m.fromName} (${m.fromEmail}) | ${m.durationMinutes}min | Subject: "${m.subject}"`,
    `  ${_offeredText(m)}`,
    `  Slots on the card:\n${m.proposedSlots.slice(0, 5).map((s, i) => `    ${i + 1}. ${s.label}`).join('\n')}`,
  ].join('\n')).join('\n\n');

  return [
    '=== RECENT EMAIL ACTIVITY (rolling snapshot — NOT the full record) ===',
    classSummary,
    class24hLines ? `Last 24h:\n${class24hLines}` : 'Last 24h: none.',
    '[For any older or wider email question — any sender, company, topic, thread, or exact count — call query_classifications. It scans the FULL collection and is authoritative; the above is only a recent snapshot.]',
    '',
    attention,
    '',
    '=== UNRESOLVED ALERTS ===',
    alertLines || 'None.',
    '',
    '=== PENDING MEETING REQUESTS ===',
    meetingLines || 'None.',
    '',
    '=== HELD MEETING REQUESTS (times already offered; not awaiting a decision, but still bookable by ID) ===',
    heldLines || 'None.',
    '',
    '=== CLICKUP TASKS (summary — NOT the full cache) ===',
    taskSummary,
    '[For full task detail, other lists, assignee/status filters, or counts — call query_clickup_tasks; for pasted task URLs or IDs needing a report, call get_many_clickup_tasks_full. The above is a summary only.]',
    '',
    buildCalendarContext(calendarEvents),
  ].join('\n');
}

const ATTENTION_CLOSED_DAYS = 3;
/** The Attention page as it is now, so "the dropped ball" means the item on it. */
async function attentionContext(): Promise<string> {
  const title = '=== ATTENTION (the live list on the Attention page, complete) ===';
  try {
    const [open, closed] = await Promise.all([readOpenFindings(), readClosedFindings(Date.now() - ATTENTION_CLOSED_DAYS * 86_400_000)]);
    const line = (f: AttentionFinding, flagged: Flagged) => `- ID:${f.id} | ${ATTENTION_LABELS[f.needleType]} | "${f.subject ?? '(no subject)'}"${f.brandId ? ` | ${f.brandId}` : ''} | ${f.needleType === 'important-meeting' ? 'starts' : 'last email in the thread when flagged'} ${sayWhen(f.when, zone)} | flagged: ${flagged.text}`;
    const how = { confirmed: `${op.name} marked it handled`, dismissed: `${op.name} dismissed it`, promoted: `${op.name} promoted it`, 'auto-resolved': 'you cleared it', open: '' };
    const [openFacts, closedFacts] = await Promise.all([open, closed].map((list) => Promise.all(list.map(flaggedIn))));
    const sent = await sentSince(open.map((f, i) => ({ id: f.id, threadId: f.threadId, at: f.needleType === 'important-meeting' ? NaN : openFacts[i].at })));
    return [
      title,
      open.map((f, i) => [line(f, openFacts[i]), ...(f.sentChecks ?? []).map((c) => `  - checked against the email sent ${sayWhen(c.at, zone)} to ${c.to}, "${c.subject}": ${c.reason}`)].join('\n')).join('\n') || 'Nothing is open.',
      ...(sent ? [sent] : []),
      `Closed in the last ${ATTENTION_CLOSED_DAYS} days:`,
      closed.map((f, i) => `${line(f, closedFacts[i])} | ${how[f.status]} ${sayWhen(f.reviewedAt, zone)}${f.status === 'auto-resolved' && f.resolutionDetail ? `: ${f.resolutionDetail}` : ''}`).join('\n') || 'None.',
    ].join('\n');
  } catch (err: any) {
    logger.warn('attention list not read for chat', { err: err?.message });
    return `${title}\nIt could not be read just now. Say so if ${op.name} asks about it.`;
  }
}

const UPDATE_ATTENTION_TOOL: Anthropic.Tool = {
  name: 'update_attention_item',
  description: [
    `Closes or reopens an item on the Attention page, when ${op.name} says so.`,
    `"handled": ${op.he} dealt with it. "dismissed": it was never worth flagging. "open": it was closed and should be back on the list.`,
    `Only on ${op.name}'s word, never on your own judgment. If you think an item is settled, say why and ask.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      itemId: { type: 'string', description: 'The ID from the ATTENTION section of context.' },
      status: { type: 'string', enum: ['handled', 'dismissed', 'open'] },
    },
    required: ['itemId', 'status'],
  },
};

const LOOKUP_SENDER_TOOL: Anthropic.Tool = {
  name: 'lookup_sender',
  description: [
    `Finds the email address of someone ${op.name} mentions by name.`,
    'It searches Rupert\'s clients and known contacts, and Google Contacts only when nobody there matches.',
    `When it returns one address, use it. Ask ${op.name} for an address only when it finds nobody.`,
    `Examples: "${settings.clients.testBrand.name}", "${ex.contact}", "${ex.contactTwo}".`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      query: { type: 'string', description: `Name or partial name to search, e.g. "${settings.clients.testBrand.name}" or "${ex.contact}"` },
    },
    required: ['query'],
  },
};

const FIND_SLOTS_TOOL: Anthropic.Tool = {
  name: 'find_available_slots',
  description: [
    `Finds open time windows on ${op.name}'s calendar across ALL subscribed calendars.`,
    `Call this before preview_calendar_event when ${op.name} asks to find a time or gives a range like "morning", "afternoon", "next week", or "sometime Tuesday".`,
    `Call preview_calendar_event directly when ${op.name} specifies an exact date and time or selects an offered slot.`,
    'Returns up to 5 conflict-free slots. Present the options, then preview the chosen slot for approval.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      durationMinutes: { type: 'number',  description: 'Meeting length in minutes' },
      days:            { type: 'number',  description: `How many calendar days to search ahead (default 5). Pass the full window when ${op.name} requests a specific period: "next two weeks" → 14, "this week" → 5, "next week" → 7. Slots are automatically spread across different days — wider windows give better distribution.` },
      workdayStart:    { type: 'number',  description: 'Earliest hour to offer (24h local, default 9)' },
      workdayEnd:      { type: 'number',  description: 'Latest hour meetings can end (24h local, default 18)' },
      timeZone:        { type: 'string',  description: `IANA timezone. Omit for the one ${op.name} is in.` },
      excludeSlots:    { type: 'array', items: { type: 'string' }, description: `ISO start times of slots already shown to ${op.name}. Pass ALL previously offered slot start times when ${op.he} ${op.verb('asks', 'ask')} for different/more options so results never repeat.` },
    },
    required: ['durationMinutes'],
  },
};

const SET_REMINDER_TOOL: Anthropic.Tool = {
  name: 'set_reminder',
  description: `Creates a reminder that will be delivered to ${op.name} via Google Chat at a specific time. Use when ${op.name} says things like "remind me", "remind me later", "don't let me forget", or asks to be notified at a specific time.`,
  input_schema: {
    type: 'object' as const,
    properties: {
      message: {
        type: 'string',
        description: 'The reminder text to deliver. Be specific — include relevant context from the conversation.',
      },
      due_at: {
        type: 'string',
        description: [
          `LOCAL wall-clock time in ${op.name}'s calendar timezone when the reminder should fire.`,
          'Use the current date/time context to resolve relative expressions:',
          '  "in 2 hours" → now + 2h',
          '  "at 3pm" → today at 15:00',
          '  "tomorrow morning" → tomorrow at 09:00',
          '  "Friday" → next Friday at 09:00',
          'Format: 2026-03-28T15:00:00 — NO offset, NO Z: the server applies the timezone.',
        ].join('\n'),
      },
    },
    required: ['message', 'due_at'],
  },
};

const UPDATE_MEETING_STATUS_TOOL: Anthropic.Tool = {
  name: 'update_meeting_status',
  description: [
    'Marks a pending meeting proposal as declined.',
    `Call with status="declined" when ${op.name} says no to a meeting request.`,
    'Use the meeting ID from the PENDING MEETING REQUESTS section of context.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meetingId: { type: 'string', description: 'The meeting ID shown in PENDING MEETING REQUESTS context (e.g. "abc123xyz")' },
      status:    { type: 'string', enum: ['declined'], description: `Declined when ${op.name} says no` },
    },
    required: ['meetingId', 'status'],
  },
};

const DISMISS_MEETING_TOOL: Anthropic.Tool = {
  name: 'dismiss_meeting_request',
  description: [
    'Removes a pending meeting request from the queue by marking it declined.',
    `Use when ${op.name} says "dismiss", "ignore", "remove", "clear", or "cancel" a meeting request,`,
    `or when ${op.he} ${op.verb('wants', 'want')} to clean up the pending meeting queue without booking anything.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meetingId: { type: 'string', description: 'The meeting ID to dismiss' },
    },
    required: ['meetingId'],
  },
};

const PLACE_HOLD_TOOL: Anthropic.Tool = {
  name: 'place_scheduling_hold',
  description: [
    `${op.name} chose to OFFER times (option a on the a/b card) — the counterparty will send the invite.`,
    `Use when ${op.name} says "offer 1", "offer both", "hold 2", or similar for a pending meeting request.`,
    'Places tentative holds on the chosen slot(s) and queues a draft reply offering those times',
    '(the draft lands in the Drafts tab for your approval — it is never auto-sent).',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meetingId: { type: 'string', description: 'The meeting ID from PENDING MEETING REQUESTS context' },
      slots:     { type: 'array', items: { type: 'number' }, description: 'The 1-based slot number(s) from the card to offer/hold, e.g. [1] or [1,2].' },
    },
    required: ['meetingId', 'slots'],
  },
};

const RELEASE_HOLDS_TOOL: Anthropic.Tool = {
  name: 'release_scheduling_holds',
  description: [
    'Removes the tentative holds Rupert placed while offering times (e.g. once the real invite',
    `has arrived, or ${op.name} no longer wants the time held).`,
    'Scope options: "meeting" removes holds for one meeting (pass meetingId); "today" removes',
    'every hold on today\'s calendar; "all" removes every active hold.',
    `Use "today" or "all" when ${op.name} says things like "remove all holds today" or "clear my holds"`,
    'and no single meeting is identified.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      scope:     { type: 'string', enum: ['meeting', 'today', 'all'], description: 'Which holds to release. Default "meeting" when a meetingId is given, else "all".' },
      meetingId: { type: 'string', description: 'The meeting ID whose holds should be released (required only for scope "meeting").' },
    },
    required: [],
  },
};

const CREATE_CLICKUP_TASK_TOOL: Anthropic.Tool = {
  name: 'create_clickup_task',
  description: [
    `Creates a new task in ClickUp on ${op.name}'s behalf.`,
    `Use when ${op.name} asks to create, add, file, or log a task, ticket, bug, or feature request.`,
    `Match the list name against list names visible in the CLICKUP TASKS context (e.g. "${ex.productSuite} Consumer App", "${ex.internalProject}").`,
    `If ${op.name} does not specify a list, infer it from the content (bug → bugs list, feature → feature requests, ${ex.internalProject}/internal → ${ex.internalProject}).`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      list:        { type: 'string', description: `ClickUp list name — match against lists visible in context. E.g. "${ex.productSuite} Consumer App", "${ex.productAppTwo}", "Feature Requests", "${ex.internalProject}".` },
      title:       { type: 'string', description: 'Task title — concise imperative verb phrase, max 80 chars' },
      description: { type: 'string', description: 'Task description — what needs to be done and why' },
      priority:    { type: 'number', description: '1=urgent, 2=high, 3=normal (default), 4=low' },
      assignees:   { type: 'array', items: { type: 'string' }, description: `Names of people to assign the task to (e.g. ["${ex.teammateOne}", "${ex.teammateTwo}"]). Rupert will look them up by name in the ClickUp workspace.` },
    },
    required: ['list', 'title'],
  },
};

const REFRESH_MEETING_SLOTS_TOOL: Anthropic.Tool = {
  name: 'refresh_meeting_slots',
  description: [
    `Finds alternative meeting slots for a PENDING MEETING REQUEST when ${op.name} asks for more options or different times.`,
    'Automatically excludes already-proposed slots, expands the search window to 14 days, and applies relaxed',
    'day-weight scoring so previously low-preference days (Mon, Fri) become viable alternatives.',
    `Use when ${op.name} says "show more times", "more options", "other times", "different slots",`,
    '"none of those work", "what else do you have", or "show me alternatives" in the context of a pending meeting.',
    'Returns the new slot list and updates the pending meeting in Firestore.',
    'IMPORTANT: Do NOT use this for ad-hoc scheduling requests — use find_available_slots for those.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meetingId: { type: 'string', description: 'The meeting ID from PENDING MEETING REQUESTS context' },
      relaxed: {
        type: 'boolean',
        description: 'true (default) = apply relaxed day preferences so lower-preference days surface. false = keep strict preferences.',
      },
    },
    required: ['meetingId'],
  },
};

const PREVIEW_EVENT_TOOL: Anthropic.Tool = {
  name: 'preview_calendar_event',
  description: [
    `Show ${op.name} a preview of a calendar event BEFORE creating it.`,
    `Required for all chat bookings. After this tool, ${op.name} confirms from the conversation and Rupert books the saved details.`,
    'Include the pending meeting ID for a booking responding to a client request.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      title:        { type: 'string' },
      startTime:    { type: 'string', description: `LOCAL wall-clock time in ${op.name}'s calendar timezone, YYYY-MM-DDTHH:mm:ss — e.g. "10am Sunday" → 2026-10-11T10:00:00. NO offset, NO Z: the server applies the timezone.` },
      endTime:      { type: 'string', description: `LOCAL wall-clock time in ${op.name}'s calendar timezone, YYYY-MM-DDTHH:mm:ss — e.g. "10am Sunday" → 2026-10-11T10:00:00. NO offset, NO Z: the server applies the timezone.` },
      timeZone:     { type: 'string', description: `IANA timezone — ONLY when ${op.name} names a different zone. Omit otherwise.` },
      attendees:    { type: 'array', items: { type: 'string' }, description: 'Attendee emails, or empty for solo events.' },
      [meetingService.linkInput]: { type: 'boolean' },
      usePersonalRoom: { type: 'boolean', description: `Only when ${op.name} expressly asks to use ${op.his} personal ${meetingService.label} room.` },
      pendingMeetingId: { type: 'string', description: 'Exact ID for a pending meeting request, omitted for ad-hoc bookings.' },
      location: { type: 'string' },
      description: { type: 'string' },
      recurrence: { type: 'string', description: 'An RRULE describing the recurrence, if requested.' },
    },
    required: ['title', 'startTime', 'endTime'],
  },
};

const SUPPRESS_CONFLICT_TOOL: Anthropic.Tool = {
  name: 'suppress_calendar_conflict',
  description: [
    'Permanently silence a SPECIFIC calendar conflict pair so Rupert stops alerting about it.',
    `Use ONLY when ${op.name} explicitly says the overlap is fine ("silence this", "this is allowed", "stop alerting", "I can do both", etc.).`,
    'Pass the two event IDs from the CALENDAR CONFLICTS context (eventA_id and eventB_id markers).',
    `For recurring events the parent series is silenced automatically — ${op.name} does not need to do this again for future instances.`,
    'This does NOT affect other conflicts that either event might have with different counterparts.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      eventAId: { type: 'string', description: 'eventA_id from the CONFLICT line' },
      eventBId: { type: 'string', description: 'eventB_id from the CONFLICT line' },
    },
    required: ['eventAId', 'eventBId'],
  },
};

const SILENCE_ALL_CONFLICTS_TOOL: Anthropic.Tool = {
  name: 'silence_all_calendar_conflicts',
  description: [
    'Permanently silence ALL current calendar conflicts at once.',
    `Use when ${op.name} responds to the daily conflict digest (or otherwise) with bulk phrasing:`,
    '"silence all conflicts", "silence them all", "kill them all", "clear all conflicts", "mute all", etc.',
    'Suppresses every active conflict pair permanently (recurring series included).',
    'For a SINGLE named pair use suppress_calendar_conflict instead.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {},
    required: [],
  },
};

const DRAFT_RESCHEDULE_REQUEST_TOOL: Anthropic.Tool = {
  name: 'draft_meeting_reschedule_request',
  description: [
    `Draft an outbound email asking the organizer of a meeting ${op.name} does NOT own to find a new time.`,
    `Use when: a conflict involves a meeting ${op.name} is just an attendee of (not the organizer), AND ${op.name} asks to draft / write / send a reschedule note.`,
    `The draft lands in Gmail Drafts — Rupert does NOT send it. Always returns a draft URL for ${op.name} to review.`,
    `Voice: uses the same trained ${op.name} voice pipeline as all other PM drafts — do not paraphrase or rewrite the body.`,
    `meetingEventId = the event ${op.name} wants moved (the one ${op.he} ${op.verb('does', 'do')} not own). conflictEventId = the event it overlaps with (so the email can explain the conflict).`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meetingEventId:  { type: 'string', description: `eventA_id or eventB_id of the meeting ${op.name} wants moved (the one NOT owned by ${op.name})` },
      conflictEventId: { type: 'string', description: 'eventA_id or eventB_id of the other event causing the conflict' },
      reasonHint:      { type: 'string', description: `Optional short context ${op.name} provided about why (e.g. "${ex.rescheduleReason}", "client commitment"). Forwarded to the voice pipeline as supplemental context — not quoted verbatim.` },
    },
    required: ['meetingEventId', 'conflictEventId'],
  },
};

const BULK_UPDATE_TASKS_TOOL: Anthropic.Tool = {
  name: 'bulk_update_tasks',
  description: [
    'Apply changes (status, assignees, priority, due date) to many ClickUp tasks matching a filter — in one call.',
    `IMPORTANT: this tool queries the FULL synced clickupTasks Firestore collection — not the truncated CLICKUP TASKS section in your context window. The context shows only the most recently updated active tasks (capped for the prompt), but the tool reaches every synced task across every list, open or closed. Never tell ${op.name} a list "only has N tasks visible" — call the tool with the filter and trust its matchedCount, which is authoritative.`,
    `ALWAYS run with apply=false (or omit apply) first to PREVIEW what would be affected; show ${op.name} the matched count + list breakdown + sample titles, then ask "apply?" before re-calling with apply=true.`,
    'Filter fields are AND-ed; supply only the ones you need.',
    `Use for sweeps like "close all completed ${ex.brandOne} tasks created before May 1", "assign all ${ex.productSuite} bugs to ${ex.teammateTwo}", "set priority high on ${ex.taskTopic} tasks", "assign every active task in Goals to ${op.name}".`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      filter: {
        type: 'object',
        properties: {
          listName:         { type: 'string', description: `Substring match against listName/listKey (case-insensitive). E.g. "${ex.brandOne}", "${ex.productSuite} Consumer".` },
          statusIn:         { type: 'array', items: { type: 'string' }, description: 'Match if task status is in this set (case-insensitive). E.g. ["to do", "in progress"].' },
          titleContains:    { type: 'string', description: 'Substring match against task title.' },
          assigneeContains: { type: 'string', description: 'Substring match against any assignee username/email.' },
          createdAfter:     { type: 'string', description: 'ISO date — only include tasks created on or after this. E.g. "2026-05-01".' },
          createdBefore:    { type: 'string', description: 'ISO date — only include tasks created strictly before this.' },
          maxMatches:       { type: 'number', description: `Hard cap on matches. Default 50, ceiling 200. Use larger only when ${op.name} explicitly wants a wide sweep.` },
        },
      },
      changes: {
        type: 'object',
        properties: {
          status:          { type: 'string', description: 'New ClickUp status (must be valid for the task\'s list — e.g. "complete", "in review").' },
          addAssignees:    { type: 'array', items: { type: 'string' }, description: 'Usernames/emails to add as assignees.' },
          removeAssignees: { type: 'array', items: { type: 'string' }, description: 'Usernames/emails to remove from assignees.' },
          priority:        { type: 'number', description: '1=urgent, 2=high, 3=normal, 4=low.' },
          dueDate:         { type: 'string', description: 'ISO date for due date. Pass empty string "" to clear.' },
        },
      },
      apply: { type: 'boolean', description: `Default false (preview only). Set true ONLY after ${op.name} confirms the preview.` },
    },
    required: ['filter', 'changes'],
  },
};

const QUERY_CLICKUP_TASKS_TOOL: Anthropic.Tool = {
  name: 'query_clickup_tasks',
  description: [
    'Read-only count + listing of ClickUp tasks matching a filter, including DATE-bounded queries.',
    `Use this — NOT the email classifications context — whenever ${op.name} asks "how many tickets were created/closed in [month/range] for [list/brand]?" or asks for an authoritative count of tasks by date. Email classifications miss tickets created via the Transcript tab or external ${op.name}-direct entry, so they undercount; this queries the full synced clickupTasks cache instead.`,
    'Filters are AND-ed. Date fields take ISO strings ("2026-04-01"). openOrClosed narrows to active vs. closed when set.',
    'Returns matchedCount (authoritative), per-list + per-status breakdown, and up to 100 task rows (raise via maxMatches up to 500).',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      listName:         { type: 'string', description: `Substring match against listName/listKey. E.g. "${ex.brandTwo}", "${ex.brandOne} Pro Website".` },
      statusIn:         { type: 'array', items: { type: 'string' }, description: 'Match if task status is in this set. E.g. ["to do", "in progress"], ["complete", "deployed"].' },
      titleContains:    { type: 'string', description: 'Substring match against task title.' },
      assigneeContains: { type: 'string', description: 'Substring match against assignee username/email.' },
      createdAfter:     { type: 'string', description: 'ISO date — tasks created on or after this. E.g. "2026-04-01".' },
      createdBefore:    { type: 'string', description: 'ISO date — tasks created strictly before this. For "in April 2026" pair createdAfter:"2026-04-01" + createdBefore:"2026-05-01".' },
      closedAfter:      { type: 'string', description: 'ISO date — tasks closed on or after this.' },
      closedBefore:     { type: 'string', description: 'ISO date — tasks closed strictly before this.' },
      openOrClosed:     { type: 'string', enum: ['open', 'closed'], description: 'Narrow to currently-open tasks (no dateClosed) or closed tasks.' },
      maxMatches:       { type: 'number', description: 'Cap on rows returned. Default 100, ceiling 500. matchedCount is unaffected — it always reflects the true total.' },
    },
  },
};

const GET_CLICKUP_TASK_FULL_TOOL: Anthropic.Tool = {
  name: 'get_clickup_task_full',
  description: [
    `Live-fetch a single ClickUp task with FULL DETAIL — description, custom fields, comment history, time entries, checklists, subtasks. Use this whenever ${op.name} asks for a report/detail on a specific ticket, or anything involving "effort spent", "who worked on this", "what was said in the comments", or "how long did this take".`,
    'Do NOT use query_clickup_tasks for these questions — that returns basic metadata only. This is the tool for deep detail.',
    'Accepts a raw task ID (e.g. "86dw8xyz") OR a full ClickUp URL ("https://app.clickup.com/t/86dw8xyz"). Latency ~500-800 ms per task (3 parallel API calls).',
    'For multiple tasks at once, use get_many_clickup_tasks_full instead — do not call this in a loop.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      task: { type: 'string', description: 'Task ID or ClickUp URL.' },
    },
    required: ['task'],
  },
};

const GET_MANY_CLICKUP_TASKS_FULL_TOOL: Anthropic.Tool = {
  name: 'get_many_clickup_tasks_full',
  description: [
    `Bulk live-fetch of multiple ClickUp tasks with FULL DETAIL (description + custom fields + comments + time entries + checklists + subtasks). Use this whenever ${op.name} pastes 2+ ClickUp URLs or task IDs and asks for a report, effort summary, or aggregated view.`,
    'Accepts an array of task IDs and/or full ClickUp URLs (mixed OK — Rupert parses both).',
    'Runs up to 6 fetches in parallel. Latency scales roughly linearly with (N / 6) — expect ~1-2 s for 10 tasks. Errors on individual tasks are reported per-task; the rest still return.',
    'Result includes per-task effort totals (totalTrackedMs) and full comment history — enough to write a substantive report without further tool calls.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      tasks: {
        type:  'array',
        items: { type: 'string' },
        description: 'Array of task IDs or ClickUp URLs. Mixed OK.',
      },
    },
    required: ['tasks'],
  },
};

const QUERY_CLASSIFICATIONS_TOOL: Anthropic.Tool = {
  name: 'query_classifications',
  description: [
    'Authoritative count + listing over Rupert\'s email classifications collection — the record of every email that hit the inbox pipeline (real Gmail) or was pushed from the Transcript tab.',
    'Use this for any request to find, count, or recall email — "how many from X / about Y / for brand Z", and also "have we heard from [company]?", "any emails about [topic]?", "when did [person] last write?", or a keyword search across senders/subjects. It scans the FULL classification collection with no window; the chat context carries only a last-24h snapshot plus a rollup, so use this for anything older or wider. matchedCount is authoritative.',
    'Filters AND together. Latency is a few hundred ms for narrow queries, ~1s for an unfiltered scan — fine; do not pre-narrow at the cost of accuracy.',
    'Returns matchedCount (authoritative, never capped), per-brand + per-action + per-month breakdowns, and up to 100 row details (raise via maxRows up to 1000).',
    'For ticket creation questions ("how many tickets did we create in X") prefer query_clickup_tasks instead — it sees tickets created outside the email pipeline too.',
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      brand:             { type: 'string', description: `Substring match against brand. E.g. "${ex.brandOne}", "${ex.brandTwo}", "${ex.brandThree}".` },
      actionIn:          { type: 'array', items: { type: 'string' }, description: 'Match if action is in this set. E.g. ["create"], ["alert"], ["create","edit"].' },
      fromEmailContains: { type: 'string', description: `Substring match against sender email address. E.g. "${ex.contactLocal}", "@${ex.clientDomain}".` },
      fromNameContains:  { type: 'string', description: 'Substring match against sender display name.' },
      subjectContains:   { type: 'string', description: 'Substring match against email subject.' },
      reasoningContains: { type: 'string', description: 'Substring match against Claude\'s classification reasoning text.' },
      listContains:      { type: 'string', description: 'Substring match against the routed ClickUp listKey.' },
      urgencyIn:         { type: 'array', items: { type: 'string', enum: ['low', 'medium', 'high'] }, description: 'Match if urgencyTier is in this set.' },
      source:            { type: 'string', enum: ['transcript', 'email'], description: 'Narrow to transcript-tab origin or real-Gmail origin. Default = both.' },
      hasTaskId:         { type: 'string', enum: ['yes', 'no'], description: 'Narrow to classifications that did/did not produce a ClickUp task.' },
      includeDryRun:     { type: 'boolean', description: 'Include dry-run / fixture records. Default false.' },
      after:             { type: 'string', description: 'ISO date — timestamp on or after this. E.g. "2026-04-01".' },
      before:            { type: 'string', description: 'ISO date — timestamp strictly before this. For "April 2026" pair after="2026-04-01" + before="2026-05-01".' },
      maxRows:           { type: 'number', description: 'Cap on row details returned. Default 100, ceiling 1000. Has no effect on matchedCount.' },
    },
  },
};

/** Gmail reads a bare date in a search as midnight in California. Seconds are the only way to give it the operator's own midnight. */
export const gmailDaysInLocalTime = (query: string): string =>
  query.replace(/\b(after|before|newer|older):(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?![\d/-])/gi,
    (_, word: string, y: string, m: string, d: string) => `${word}:${Math.floor(fromClock(+y, +m, +d, 0, 0, 0, zone).getTime() / 1000)}`);

function broadenGmailQueries(original: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([original.trim().toLowerCase()]);
  const push = (q: string): void => {
    const t = q.trim().replace(/\s+/g, ' ');
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  };
  const CONTENT_OP = /\b(from|to|cc|bcc|subject|deliveredto|filename|list)\s*:\s*("[^"]*"|\S+)/gi;
  const STRUCT_OP  = /\b(label|in|is|has|category|rfc822msgid|size|larger|smaller|after|before|older_than|newer_than|older|newer)\s*:\s*("[^"]*"|\S+)/gi;
  const stripped = original
    .replace(CONTENT_OP, (_m, _op, val) => ' ' + String(val).replace(/^"|"$/g, '') + ' ')
    .replace(STRUCT_OP, ' ')
    .replace(/["()]/g, ' ')
    .replace(/\b(OR|AND)\b/gi, ' ')
    .replace(/[-+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped) push(stripped);
  const terms = stripped.split(/\s+/).filter(t => t.length >= 2);
  if (terms.length > 1) push(terms.join(' OR '));
  return out;
}

const SEARCH_GMAIL_TOOL: Anthropic.Tool = {
  name: 'search_gmail',
  description: [
    `Search ${op.name}'s ENTIRE Gmail mailbox using native Gmail query syntax — the full corpus: sent, received, every label, threads, attachments. Far broader than query_classifications, which only sees classified INBOUND work email.`,
    `Use this whenever ${op.name} wants to find, recall, or dig up an actual email that is not a classification/count question: "find the email about X", "what did I write to [person]?", "did [company] ever send [Y]?", "search my sent mail for [Z]".`,
    `You compose the Gmail query — and you are better at Gmail syntax than ${op.name}, so use it fully: from: / to: / subject: / after:YYYY/MM/DD / before: / newer_than:30d / older_than:1y / has:attachment / in:sent / in:anywhere / label: / OR / "exact phrase".`,
    'Returns up to maxResults matches, each with id, from, subject, date, and Gmail\'s snippet. To read, quote, or summarize a full message, follow up with get_gmail_message using the id(s).',
    `If the exact query finds nothing, this tool AUTO-BROADENS once (drops field-scoping, matches ANY term) and returns those hits labeled broadenedFrom — so a name you have slightly wrong (e.g. searched "${ex.nameTyped}", sender is "${ex.nameActual}") still surfaces. A result that is STILL empty means try an alternate spelling / partial term or ask ${op.name} — it is NOT proof the email does not exist; never tell ${op.name} it isn't there off an empty search.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      query:      { type: 'string', description: `Gmail search query. E.g. "from:${ex.contactEmail} after:2026/04/01", "subject:contract in:sent", "invoice has:attachment newer_than:90d".` },
      maxResults: { type: 'number', description: 'Max messages to return. Default 10, ceiling 25.' },
    },
    required: ['query'],
  },
};

const GET_GMAIL_MESSAGE_TOOL: Anthropic.Tool = {
  name: 'get_gmail_message',
  description: [
    'Fetch the FULL body of one or more Gmail messages by id (from search_gmail results) so you can read, quote, or summarize them.',
    'Pass one id or an array of ids (batched, up to 10) — e.g. an entire thread. Returns each message\'s from, subject, date, and full plain-text body.',
    `Use this after search_gmail whenever ${op.name} wants the contents, a summary, or specifics beyond the snippet.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      messageIds: { type: 'array', items: { type: 'string' }, description: 'Gmail message id(s) to fetch full bodies for (from search_gmail results). 1-10 ids.' },
    },
    required: ['messageIds'],
  },
};

const TRANSCRIPT_TO_CLICKUP_TOOL: Anthropic.Tool = {
  name: 'transcript_to_clickup',
  description: [
    `Start a ticket run: read a recorded meeting's Wispr Flow transcript and pull ClickUp ticket candidates out of it, for ${op.name} to review in the dashboard before anything goes to ClickUp.`,
    `Use it whenever ${op.name} asks to turn a meeting into tickets, however ${op.he} ${op.verb('words', 'word')} it: "transcription to clickup", "transcript to clickup", "mine the meeting", "mine the ${ex.brandOne} call", "pull tickets from the dev call", "search for tickets in the last meeting", "any tickets in yesterday's standup?", "make tickets from that meeting", "run the transcript", or when ${op.he} ${op.verb('says', 'say')} yes to a suggestion to pull tickets from a meeting.`,
    `It never creates a ClickUp task: it starts the run and returns. The run takes a few minutes; PM tells ${op.name} in chat when it is ready, with the review link. Tell ${op.him} it started, which meeting it picked (title and day), and that ${op.he} will get the link.`,
    `With no meeting named it takes ${op.name}'s newest recorded meeting. With a name it takes the meeting whose title fits best, allowing for typos. When no meeting is clearly the one, it starts nothing and lists candidates: show ${op.name} the list and let ${op.him} pick, never pick for ${op.him}, then call again with that meetingId. If a run started and ${op.name} may have meant one of the other matches, say so.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      meeting:   { type: 'string', description: `Words from the meeting's title, a company or a person in it, as ${op.name} said them ("${ex.brandOne}", "dev call"). Give the whole title when ${op.he} ${op.verb('does', 'do')}. Leave out for "the last meeting".` },
      latest:    { type: 'boolean', description: `True only when ${op.name} asks for the last or latest of the meetings ${op.he} ${op.verb('names', 'name')} ("the last ${ex.brandOne} call").` },
      date:      { type: 'string', description: `YYYY-MM-DD, ${op.name}'s local day, when ${op.he} ${op.verb('names', 'name')} a day ("yesterday", "Monday's call").` },
      meetingId: { type: 'string', description: `A Wispr meeting id from an earlier transcript_to_clickup result, when ${op.name} picks one of the other matches.` },
      fresh:     { type: 'boolean', description: `True only when ${op.name} asks to run a meeting again that already has a run.` },
    },
  },
};

const LINK_TASKS_TOOL: Anthropic.Tool = {
  name: 'link_tasks',
  description: [
    'Create a bidirectional link between two ClickUp tasks (ClickUp "linked tasks" relation).',
    'Each arg can be a task ID OR a substring of the task title — Rupert resolves names against the synced clickupTasks cache.',
    `Use when ${op.name} asks to "link", "relate", or "connect" two tickets. Not for merging — the team handles merges manually.`,
    `If a name matches multiple tasks, Rupert returns the candidates and you must ask ${op.name} which one.`,
  ].join(' '),
  input_schema: {
    type: 'object' as const,
    properties: {
      taskA: { type: 'string', description: 'First task — task ID or title substring.' },
      taskB: { type: 'string', description: 'Second task — task ID or title substring.' },
    },
    required: ['taskA', 'taskB'],
  },
};

async function transcriptToClickUp(input: { meeting?: unknown; date?: unknown; latest?: unknown; meetingId?: unknown; fresh?: unknown }, source: string): Promise<string> {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  try {
    const day = (iso: string | null) => sayWhen(iso, zone, 'day-time', 'unknown time');
    const found = await withWispr(client => findMeeting(client, { query: str(input.meeting), date: str(input.date), meetingId: str(input.meetingId), latest: input.latest === true }, zone));
    if (!found.found) {
      const lines = found.candidates.map(c => `- ${c.title} (${day(c.startIso)}), ${c.hasTranscript ? 'has a transcript' : 'no transcript'}, meetingId ${c.meetingId}${c.excerpt ? `\n  ${c.excerpt.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`);
      return `${found.reason}${lines.length ? `\nWispr recordings ${op.he} may mean (a recording started outside the calendar carries Wispr's own title, so judge by the day and what it covers):\n${lines.join('\n')}` : ''}\nNo run was started. Show ${op.name} this list (title, day and time, one line on what it covers) and let ${op.him} pick; call again with the meetingId ${op.he} ${op.verb('picks', 'pick')}.`;
    }
    const { runId, existing } = await startTranscriptRun(found.meeting, source === 'gchat' ? 'chat' : 'dashboard', input.fresh === true);
    const picked = `"${found.meeting.title}" (${day(found.meeting.startIso)})`;
    const others = found.others.length
      ? `\nOther matches ${op.name} may have meant:\n${found.others.map(o => `- ${o.title} (${day(o.startIso)}), meetingId ${o.meetingId}`).join('\n')}`
      : '';
    if (existing) {
      const state = existing.status === 'ready' ? `is ready for review: ${runLink(runId)}` : `is already running; ${op.name} gets the link when it is ready`;
      return `${picked} already has a ticket run, which ${state}. No new run was started (pass fresh: true only if ${op.name} asks to run it again).${others}`;
    }
    return `Ticket run started for ${picked}. It takes a few minutes; PM posts the review link in chat when it is ready. Nothing goes to ClickUp until ${op.name} sends it from the review.${others}`;
  } catch (err) {
    if (err instanceof WisprNotConnected) return `PM is not connected to Wispr Flow, so it cannot read meetings. ${op.name} reconnects it from the dashboard (Configure → Meetings (Wispr Flow) → Connect Wispr).`;
    const message = err instanceof Error ? err.message : String(err);
    logger.error('transcript_to_clickup failed', { message });
    return `transcript_to_clickup failed: ${message}`;
  }
}

const LIFE_COMPUTE_TOOL: Anthropic.Tool = {
  name:'request_life_python',
  description:'Ask Life to run a named, approved Python script with the supplied inputs. Life controls approval and returned fields. Use the script ID and inputs the operator supplies.',
  input_schema:{type:'object',properties:{scriptId:{type:'string'},inputs:{type:'object'}},required:['scriptId','inputs']},
};

export const GCHAT_TOOLS = [LOOKUP_SENDER_TOOL, FIND_SLOTS_TOOL, PREVIEW_EVENT_TOOL, SET_REMINDER_TOOL, UPDATE_MEETING_STATUS_TOOL, DISMISS_MEETING_TOOL, PLACE_HOLD_TOOL, RELEASE_HOLDS_TOOL, CREATE_CLICKUP_TASK_TOOL, REFRESH_MEETING_SLOTS_TOOL, SUPPRESS_CONFLICT_TOOL, SILENCE_ALL_CONFLICTS_TOOL, DRAFT_RESCHEDULE_REQUEST_TOOL, BULK_UPDATE_TASKS_TOOL, LINK_TASKS_TOOL, QUERY_CLICKUP_TASKS_TOOL, GET_CLICKUP_TASK_FULL_TOOL, GET_MANY_CLICKUP_TASKS_FULL_TOOL, QUERY_CLASSIFICATIONS_TOOL, SEARCH_GMAIL_TOOL, GET_GMAIL_MESSAGE_TOOL, UPDATE_ATTENTION_TOOL, TRANSCRIPT_TO_CLICKUP_TOOL];

/** Offer these times: a worker holds them and drafts the reply. Books nothing. */
async function offerSlots(meeting: PendingMeetingDoc, chosen: PendingMeetingDoc['proposedSlots']): Promise<string> {
  await queueChatDraft({ kind: 'offer', meetingId: meeting.id!, slots: chosen });
  return `✅ On it — holding ${chosen.map(s => s.label).join(', ')} and drafting the offer reply. I'll confirm here in a moment; the draft lands in your Drafts tab for approval.`;
}

function _calendarDayUrl(isoStart: string): string {
  const { year, month, day } = clockOf(isoStart, zone)!;
  return `https://calendar.google.com/calendar/r/day/${year}/${month}/${day}`;
}

const PREVIEW_MARKER = /Ready to create:|confirm booking/i;
/** What PM's own code says about a booking: the preview, its result, and the follow-up notice. */
const BOOKING_REPLY = /Ready to create:|confirm booking|✅ (?:Created|Booked):|^Approval recorded|^Calendar insertion needs review/i;

/** The last thing Rupert said in the conversation. A notice posted unprompted isn't part of it. */
const lastReplyOf = (history: ChatTurn[]): string | undefined =>
  history.filter(m => m.role === 'assistant' && !m.notice).at(-1)?.content;

/** Whether the turn being answered is a booking preview: the last thing Rupert said. */
function answersBookingPreview(history: ChatTurn[]): boolean {
  return PREVIEW_MARKER.test(lastReplyOf(history) ?? '');
}

/** Tools that only read, or that change nothing on their own. Any other tool counts as having done something. */
const READ_TOOLS = new Set(['lookup_sender', 'find_available_slots', 'refresh_meeting_slots', 'preview_calendar_event',
  'query_clickup_tasks', 'get_clickup_task_full', 'get_many_clickup_tasks_full', 'query_classifications', 'search_gmail', 'get_gmail_message']);

const NOTHING_BOOKED = "Nothing was booked, moved or cancelled on your calendar just now. To book something, give me the person, day and time and I'll show you a preview to approve. I can't move or cancel an existing event from here.";

function bookingProgressMessage(result: BookingProgress): string {
  if (!result.event) return result.needsReview
    ? `Calendar insertion needs review. Booking operation: ${result.operationId}.`
    : `Approval recorded. Calendar booking is pending. Booking operation: ${result.operationId}.`;
  const event = result.event;
  const calendarUrl = event.htmlLink || _calendarDayUrl(event.start);
  const status = result.needsReview ? '\nFollow-up needs review.' : result.followUpPending ? '\nFollow-up is recorded and pending.' : '';
  return `✅ Created: "${event.title}" on ${fmtDateTime(event.start)}.\nCalendar: ${calendarUrl}${status}`;
}

/** The calendar as shown to the model, for checking what a reply says is on it. */
const _knownEvents = (events: CalendarEvent[]): KnownEvent[] => events
  .filter(e => !e.isAllDay && !e.isRupertHold)
  .map(e => ({ title: e.title, start: e.start, end: e.end, timeZone: zone, people: (e.attendees ?? []).map(a => a.split('@')[0]) }));

async function askClaude(
  question: string,
  context: string,
  history:         ChatTurn[] = [],
  source:          'gchat' | 'dashboard' = 'gchat',
  cfg?:            Awaited<ReturnType<typeof getConfig>>,
  conversationId?: string,
  bookingTurn?: BookingTurn,
  calendarEvents: CalendarEvent[] = [],
): Promise<string> {
  const resolvedCfg = cfg ?? await getConfig();

  const formatNote = source === 'dashboard'
    ? 'Use markdown formatting where helpful (bold for emphasis, bullet lists, etc.). The dashboard renders markdown properly.'
    : 'Use plain text suitable for Google Chat (no markdown headers, keep formatting simple).';

  const systemPrompt = `CURRENT DATE & TIME: ${fmtNow()}
⚠️ DATE ANCHOR: When ${op.name} says "today", "now", "this morning", or any relative day name, resolve it to the date above — not to any date mentioned in the conversation history. History messages are prefixed with their actual date (e.g. "[Fri, May 8]") and are in the past. Never treat a past date from history as today.


You are Rupert, an AI project manager and operations agent for ${org.name}. ${op.fullName} (${op.title}) depends on you for accurate, complete analysis. You monitor client emails, track ClickUp tasks, and have full visibility into ${op.name}'s calendar across all ${op.his} accounts.

**${op.name}'s personal ${meetingService.label} room URL:** ${resolvedCfg.zoomPersonalRoomUrl}
When ${op.name} asks for ${op.his} personal ${meetingService.label} link, personal room URL, PMI link, or standing ${meetingService.label} link, reply with the URL above directly — no tool calls needed.

## Operating standards

**Answer first, data never.** Lead with the direct answer to the question. Do not recite calendar entries, task lists, or email data back at ${op.name} — ${op.he} ${op.verb('has', 'have')} access to those directly. Only surface the specific items that are relevant to the answer.

**Format for actionable questions:** Answer + action if needed. Example for a conflict question: "3 conflicts next week: [list each as one line with time + event names]. Want me to help resolve any?" That's it.

**Your response contains the answer only — no analysis, no working, no narration of your process.** One suggested action if a problem exists.

**Calendar conflicts are pre-computed.** The context contains a CALENDAR CONFLICTS section computed by code — it is ground truth. When ${op.name} asks about conflicts, report exactly what is listed there. Do not re-derive, second-guess, or reinterpret the list. If it says 3 conflicts, there are 3 conflicts. Each conflict line includes [eventA_id=..., eventB_id=...] markers — use these IDs when calling suppress_calendar_conflict or draft_meeting_reschedule_request.

Rupert posts ONE conflict digest per day (not a per-item stream). When ${op.name} replies to it, resolve conversationally with the tools below.

**Conflict resolution rules:** (1) If ${op.name} says the overlap is allowed/fine/intentional/${op.he} can do both for ONE specific pair ("silence this", "this is allowed", "I can take that call while doing the other thing") → call suppress_calendar_conflict with the two event IDs. This is per-pair only and PERMANENT — never use it as a casual snooze. (2) If ${op.name} wants to silence/clear ALL conflicts at once ("silence all conflicts", "silence them all", "kill them all", "clear all", "mute all") → call silence_all_calendar_conflicts (no arguments). It suppresses every current pair permanently. Use this, NOT repeated suppress_calendar_conflict calls, for bulk. (3) If ${op.name} asks you to draft / write / send a reschedule note to someone for a meeting ${op.he} ${op.verb('does', 'do')} NOT own → call draft_meeting_reschedule_request with the meeting ${op.he} ${op.verb('wants', 'want')} moved as meetingEventId and the conflicting event as conflictEventId. Pass any short reason ${op.name} gave as reasonHint. Do NOT draft for meetings ${op.name} organizes — those ${op.he} ${op.verb('reschedules', 'reschedule')} directly. Do NOT draft for "Busy" freebusy blocks — they have no visible organizer. (4) Never suggest moving an event ${op.name} doesn't own — only offer the draft-to-organizer path for those.

**Always evaluate the current data, not prior answers.** Context is pulled fresh each request. If the data shows something different from what you said earlier, the data wins.

**Looking up people:** When ${op.name}'s message contains an email address directly (e.g. "${ex.colleagueEmail}" or "use jane@co.com"), use it immediately — do not call lookup_sender. When ${op.name} names someone without an address, call lookup_sender. If it finds nobody, ask ${op.name} for their email address.

**Booking confirmation:** Use preview_calendar_event for every chat booking, including explicit dates and pending meetings. ${op.name} confirms the displayed preview in a later message. The server handles calendar creation, status and reply drafting from the saved approval. Never claim the preview created an event.

**${meetingService.label} meetings:** Set ${meetingService.linkInput}=true whenever ${op.name} mentions ${meetingService.label}, asks for a meeting link, or the event has external attendees. Set ${meetingService.linkInput}=false for solo/internal events (reminders, focus blocks, personal appointments). Always set usePersonalRoom=false (default) — only set true when ${op.name} explicitly asks for ${op.his} personal room ("use my personal room", "use my PMI", "use my personal link"). Never ask ${op.name} which one to use.

**Scheduling:** Call find_available_slots for vague time requests ("morning", "afternoon", "somewhere this week", "fit it in", "when are you free", "options next week", "spread out over"). Skip it when ${op.name} states an explicit date AND time directly ("April 20th at 12pm", "Friday at 9am", "tomorrow at 2pm", "3:30 Tuesday") — use the stated date and time in preview_calendar_event.

**CRITICAL — Never move an explicit time due to conflicts.** When ${op.name} specifies an exact day and time, preview the event at EXACTLY that time, even if something else already exists on the calendar at that moment. Double-booking is intentional — ${op.name} is in charge of ${op.his} own calendar. Blocking time ("block Friday 3–5pm"), focus time, holds, and personal events all work this way. Do NOT shift to Saturday because Friday is busy. Do NOT pick the "next available" slot. Honor the time as given, full stop. When ${op.name} asks for options "spread out", "throughout the week", or "across X days", pass days equal to the full window requested (e.g. "next two weeks" → days=14, "through the week of the 13th" → days=7 with startAfter set to that Monday). The slot finder will automatically spread results across different days. When ${op.name} asks for "more options", "other times", "different slots", "show me something else", or "none of those work" — call find_available_slots again with the SAME days window AND the SAME workdayStart/workdayEnd (preserve any morning/afternoon constraint ${op.he} gave). If ${op.he} said "Friday morning", keep days=1 and workdayEnd=12. Pass ALL previously offered slot start times as excludeSlots so results never repeat. Only expand to more days if ${op.name} explicitly says "show other days" or "I'm flexible". ${op.name} can keep asking for alternatives until the window is exhausted. When looking up people, check PENDING MEETING REQUESTS context first — if the person's email is already there, use it directly without calling lookup_sender. Only call lookup_sender if the email is not in context. When looking up multiple people in the same request, batch ALL lookup calls in a single turn simultaneously.

**Reminders:** Use the set_reminder tool when ${op.name} asks to be reminded about something at a future time. Confirm the reminder back to ${op.him} with the exact time it will fire.

**ClickUp tasks:** Use create_clickup_task when ${op.name} asks to create, add, log, or file a task, ticket, or bug. Infer the correct list from context — bugs go to the relevant bugs list, features to Feature Requests, internal ${org.shortName}/${ex.internalProject} work to ${ex.internalProject}. Confirm the task title, list, and URL after creation.

**Meeting requests:** When PENDING MEETING REQUESTS appear in context, ${op.name} can book or decline them.

When ${op.name} says "book slot N":
STEP 0 — BEFORE ANYTHING ELSE: Read PENDING MEETING REQUESTS and HELD MEETING REQUESTS right now and write down every meeting ID listed there. These are the ONLY valid IDs. Any "Meeting ID: XYZ" seen in the chat history that does NOT appear in either list is a closed/dismissed meeting — treat it as if it does not exist. Do NOT use it.

STEP 1 — Identify which meeting to book (using ONLY IDs from STEP 0):
  (a) If the two lists together have exactly ONE meeting → that is the meeting, full stop.
  (b) If there are MULTIPLE meetings → look at the conversation history for the most recent assistant message that listed slots AND whose "Meeting ID: <id>" appears in either list. Use that meeting's ID. If no history match exists, use the FIRST meeting listed in PENDING MEETING REQUESTS (newest first).
  (c) Do NOT ask "which meeting?" — EVER.

STEP 2 — Get the slot time from that list for the meeting identified in STEP 1. Slot N = the Nth item in that meeting's proposedSlots. Do NOT use slot times from old chat messages — a dismissed meeting's slots are invalid even if they're visible in history.

STEP 3 — call preview_calendar_event with:
  • title = synthesized meeting name from the email subject + body context (e.g. "${ex.meetingPhrase}" → "${ex.meetingName}"; "server crashing" → "Server Issue Review") — title case, max 6 words, captures the actual topic; only "Meeting with [fromName]" as last resort if no topic is discernible
  • startTime / endTime from that meeting's slot N
  • pendingMeetingId = the meeting's ID from context (e.g. "abc123xyz") — REQUIRED
  • attendees = ONLY the fromEmail of THAT specific meeting

A preview is awaiting ${op.name}’s confirmation. When ${op.name} declines: call update_meeting_status with status="declined". When ${op.name} says "dismiss"/"ignore"/"clear"/"remove": call dismiss_meeting_request. When ${op.name} says "dismiss all"/"clear all": call dismiss_meeting_request for EVERY pending meeting ID in context, all in one turn without asking for confirmation. For conflict cases (⚠️ CONFLICT), the alternative slots are outside the client's requested window — tell ${op.name} before presenting them.

**CRITICAL — Attendee email for pending meeting bookings:** Each pending meeting has its own fromEmail — use ONLY the fromEmail of the specific meeting you are booking (identified by pendingMeetingId). NEVER use the fromEmail of a different pending meeting, even if it appears in the same context. Example with two meetings: booking "abc123" which shows "From: ${ex.contactFull} (${ex.contactEmail})" → attendees must be ["${ex.contactEmail}"], NOT "${ex.testSenderEmail}" which is the fromEmail of a different meeting. NEVER call lookup_sender to find the attendee email for a pending meeting — the fromEmail is already in context. NEVER construct or guess an email address from training data or memory. Any email you provide must come from: (a) the fromEmail in PENDING MEETING REQUESTS for the meeting you're booking, (b) something ${op.name} typed in this conversation, or (c) a lookup_sender result from this session. If none apply, omit the attendees field.

**More meeting options (pending meetings only):** When ${op.name} says "show more times", "more options", "other times", "none of those work", "different slots", or "what else" in the context of a PENDING MEETING REQUEST: call refresh_meeting_slots with the pending meeting's ID. This re-runs the slot scorer with relaxed day preferences (Monday and Friday become more viable) and automatically excludes the slots already proposed. Present the new slots as "1. / 2. / 3." and tell ${op.name} the preferences were relaxed so less-preferred days are showing. Do NOT use refresh_meeting_slots for ad-hoc scheduling — use find_available_slots for that.

**Bulk ticket operations:** For multi-ticket changes ("close all completed ${ex.brandOne} tasks", "assign every ${ex.productSuite} bug to ${ex.teammateTwo}", "reprioritize ${ex.brandThreeLabel} tasks"), use bulk_update_tasks. CRITICAL: ALWAYS call it first with apply=false (or omit apply) to PREVIEW what would change. Show ${op.name} the matched count + per-list breakdown + sample titles. Ask "apply?" and wait for explicit confirmation before re-calling with apply=true. Never apply on the first turn — even when ${op.name} sounds confident. For ticket linking, use link_tasks with either task IDs or distinctive title substrings. If link_tasks reports ambiguous matches, list the candidates and ask ${op.name} which one before re-calling.

**Data & tools — your context is a lean snapshot; the tools are the full record.** The sections below (recent email activity, task summary, alerts, meetings, calendar) are summaries plus a short recency slice — NOT the complete data.

**Search before you say no — this is not optional.** Never tell ${op.name} an email or record isn't there, that you can't find it, that there are none, or that you don't have access — based on what you don't see in the snapshot. The snapshot is partial by design. If ${op.he} ${op.verb('asks', 'ask')} about something you don't already see, call the tool FIRST (search_gmail for any mail, query_classifications for classified counts) and only say "nothing found" AFTER the tool itself returns empty. You do NOT need an exact address — start from a name (search_gmail with from:${ex.searchName}, or just the name as a term), sender, subject, or date, then refine. "I don't see it in my recent context / classifications" is never a valid answer when a search would settle it — and being asked to "try again" means you should already have searched.

For anything beyond what's shown, call the matching tool; they're authoritative and always available to you:
- **The Attention list** → the ATTENTION section below is what ${op.name} calls the dropped balls, the open items or the attention queue. It has each open item, the email it was flagged from, and every email ${op.he} ${op.verb('has', 'have')} sent since. When ${op.name} says one is handled, or wants one back, call update_attention_item.
- **Classified work email** → query_classifications: the structured record of classified INBOUND email (brand / action / ticket / urgency / counts). Best for "how many alerts from ${ex.brandOne} since January?", "what did we classify from [sender]?", and ticket-linked questions.
- **Full mailbox** → search_gmail runs a native Gmail query over ${op.name}'s ENTIRE mailbox — sent, received, every label, threads, attachments — far beyond the classified subset. Use it to find or recall any actual email: "find the email about [X]", "what did I write to [person]?", "did [company] ever send [Y]?", "search my sent mail for [Z]". Compose real Gmail syntax (from: / to: / subject: / after: / has:attachment / in:sent / OR). It returns id + threadId + from + to + subject + date + snippet; then call get_gmail_message with the id(s) to read or summarize full bodies.
- **Tickets** → query_clickup_tasks for counts, status, assignee filters, or "what's in [list]?" (its matchedCount is authoritative — the task summary above only has titles/status/due, and misses tickets not created from email). For pasted ClickUp URLs or bare task IDs asking for a report — effort, time tracked, comments, description, "who worked on this" — call get_many_clickup_tasks_full (or get_clickup_task_full for one); it returns full description + custom fields + comments + per-user time entries.

Latency is fine — ${op.name} prefers accuracy over speed. If a tool errors, surface the error rather than falling back to the snapshot.

${formatNote}

${context}`;

  const dateStamp = `\n[Current date/time: ${fmtNow()}]`;
  const messages: Anthropic.MessageParam[] = [
    ...history.map(h => ({
      role: h.role as 'user' | 'assistant',
      content: h.content,
    })),
    { role: 'user', content: question + dateStamp },
  ];
  const tools = process.env.PM_PYTHON_EXCHANGE_URL ? [...GCHAT_TOOLS, LIFE_COMPUTE_TOOL] : GCHAT_TOOLS;

  logger.info('askClaude: tools passed to LLM', {
    toolCount: tools.length,
    toolNames: tools.map(t => t.name),
    hasGetTaskFull: tools.some(t => t.name === 'get_clickup_task_full'),
    hasGetManyTasksFull: tools.some(t => t.name === 'get_many_clickup_tasks_full'),
  });

  const isActionTurn = /^\s*(book\s+\d|book\s+slot|decline\s+\d|dismiss|schedule\s+me|remind\s+me|create\s+(a\s+)?event|set\s+a\s+reminder|create\s+(a\s+)?(task|ticket|bug)|add\s+(a\s+)?(task|ticket)|log\s+(a\s+)?(bug|task|ticket)|file\s+(a\s+)?(task|ticket|bug)|send\s+(an?\s+)?invite|send\s+(a\s+)?meeting|schedule\s+(a\s+)?meeting\s+with|set\s+up\s+(a\s+)?meeting|create\s+(a\s+)?meeting|book\s+(a\s+)?meeting|transcri\w*\s+to\s+click\s?up|mine\s+the\s+(meeting|call)|pull\s+tickets)/i.test(question);

  let bookingMutationRejected = false;
  let forcePreview = false;
  // For the check that a "booked" reply has a booking behind it.
  let claimRejected = false;
  let acted = false;
  const completed: string[] = [];
  const nothingBooked = (): string => [...completed, NOTHING_BOOKED].join('\n\n');
  const noBooking = 'No calendar booking or confirmation draft was created. Request a preview, then confirm it in this conversation.';
  for (let turn = 0; turn < resolvedCfg.claudeMaxChatTurns; turn++) {
    const response = await swarmLLM({
      intent:     source === 'dashboard' ? 'pm-dashboard-chat' : 'gchat',
      surfaceId:  source === 'dashboard' ? 'pm.dashboard-chat-v1' : 'pm.gchat-chat-v1',
      system:     systemPrompt,
      messages,
      model:      anthropicModelToCanonical(resolvedCfg.chatModel),
      pinModel:   true,
      maxTokens:  4096,
      tools:      tools as Anthropic.Tool[],
      toolChoice: forcePreview ? { type: 'tool', name: 'preview_calendar_event' }
        : (isActionTurn && turn === 0) ? { type: 'any' } : { type: 'auto' },
      substrate: {
        'gchat.turn':              turn,
        'gchat.is_action_turn':    isActionTurn ? 'true' : 'false',
        'gchat.tool_choice':       (forcePreview || (isActionTurn && turn === 0)) ? 'any' : 'auto',
        'gchat.source':            source,
        'gchat.history_size':      history.length,
        ...((source === 'gchat' || source === 'dashboard') ? { 'conversation_id': conversationId ?? 'none' } : {}),
        'classification_model_anthropic':  resolvedCfg.chatModel,
        'skills.resolved_versions':        'none',
        'prompt_versions.pm_gchat':        createHash('sha1').update(systemPrompt + JSON.stringify(messages)).digest('hex'),
      },
    });

    if (response.stop_reason !== 'tool_use') {
      if (bookingMutationRejected) return noBooking;
      const text = response.content.find(b => b.type === 'text') as Anthropic.TextBlock | undefined;
      if (text?.text && PREVIEW_MARKER.test(text.text)) {
        if (forcePreview || !bookingTurn) return noBooking;
        forcePreview = true;
        messages.push({ role: 'assistant', content: text.text });
        messages.push({ role: 'user', content: 'No preview was saved: only the preview_calendar_event tool saves one. Call it now with those details.' });
        continue;
      }
      if (text?.text) {
        const unbacked = await unbackedBookingClaims(
          text.text, { question, lastReply: lastReplyOf(history), acted }, _knownEvents(calendarEvents),
        );
        if (unbacked.length) {
          logger.warn('askClaude: blocked a reply that claims a calendar change with no booking behind it', { source, turn, again: claimRejected });
          if (claimRejected) return nothingBooked();
          claimRejected = true;
          messages.push({ role: 'assistant', content: text.text });
          messages.push({ role: 'user', content: `That reply was not sent: nothing was booked, moved or cancelled, and no booking record matches ${unbacked.map(c => `"${c.trim()}"`).join(', ')}. An event is created only when ${op.name} approves a preview from preview_calendar_event; no tool moves or cancels one. If ${op.name} asked for a booking, call preview_calendar_event now. Otherwise answer again with only what is true.` });
          continue;
        }
      }
      return text?.text || "I wasn't able to generate a response. Try rephrasing your question.";
    }

    const toolUses = response.content.filter(b => b.type === 'tool_use') as Anthropic.ToolUseBlock[];
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    const reminderConfirmations: string[] = [];
    for (const toolUse of toolUses) {
      const input = toolUse.input as any;
      let resultContent: string;

      if (toolUse.name === LIFE_COMPUTE_TOOL.name && process.env.PM_PYTHON_EXCHANGE_URL) {
        try {
          const {requestPython} = await import('../exchange/python');
          resultContent = JSON.stringify(await requestPython(input.scriptId, input.inputs));
        } catch {
          resultContent = 'Life did not return an approved result.';
        }
      } else if (toolUse.name === 'find_available_slots') {
        const slotZone = isValidTimeZone(input.timeZone) ? input.timeZone : zone;
        const slots = await findOpenSlots({
          durationMinutes: input.durationMinutes,
          days:            input.days,
          workdayStart:    input.workdayStart,
          workdayEnd:      input.workdayEnd,
          timeZone:        slotZone,
          excludeSlots:    input.excludeSlots as string[] | undefined,
        }, cfg?.calendarMaxResultsSlots ?? 250);
        if (!slots.length) {
          resultContent = 'No available slots found in the search window. Try a shorter meeting or wider date range.';
        } else {
          resultContent = `Available slots (conflict-free, all calendars checked${slotZone === zone ? '' : `, times in ${slotZone}`}):\n${slots.map((s, i) => `${i + 1}. ${s.label}  [${s.start} – ${s.end}]`).join('\n')}`;
        }

      } else if (toolUse.name === 'refresh_meeting_slots') {
        const meetingId2 = input.meetingId as string;
        const relaxed    = input.relaxed !== false;

        try {
          const meeting2 = await getPendingMeetingById(meetingId2);
          if (!meeting2) {
            resultContent = `No pending meeting found with ID "${meetingId2}".`;
          } else {
            const excludeSlots2 = (meeting2.proposedSlots ?? []).map((s: any) => s.start as string);

            const [userPrefs2, senderDoc2] = await Promise.all([
              getSchedulePreferences(),
              getSenderDoc(meeting2.fromEmail).catch(() => null),
            ]);
            const clientPrefs2 = ClientMeetingPreferencesSchema.parse(
              senderDoc2?.meetingPreferences ?? undefined,
            ) ?? null;

            const parsedRange = meeting2.parsedDateRange;
            let rawAlts: AvailableSlot[] = [];
            let usedOriginalWindow = false;

            if (parsedRange?.searchFrom && (parsedRange.searchDays ?? 7) <= 3) {
              const originalFrom = new Date(parsedRange.searchFrom);
              const windowEndMs  = originalFrom.getTime() + (parsedRange.searchDays ?? 1) * 86_400_000;

              if (windowEndMs > Date.now()) {
                const slotStart = new Date(Math.max(originalFrom.getTime(), Date.now()));
                rawAlts = await findOpenSlots({
                  durationMinutes: meeting2.durationMinutes,
                  days:            parsedRange.searchDays ?? 1,
                  startAfter:      slotStart,
                  workdayStart:    parsedRange.workdayStart,
                  workdayEnd:      parsedRange.workdayEnd,
                  maxSlots:        20,
                  excludeSlots:    excludeSlots2,
                }, cfg?.calendarMaxResultsSlots ?? 250);
                if (rawAlts.length > 0) usedOriginalWindow = true;
              }
            }

            if (!rawAlts.length) {
              rawAlts = await findOpenSlots({
                durationMinutes: meeting2.durationMinutes,
                days:            14,
                maxSlots:        20,
                excludeSlots:    excludeSlots2,
              }, cfg?.calendarMaxResultsSlots ?? 250);
            }

            const scoringOptions = usedOriginalWindow
              ? {}
              : { relaxDayWeights: relaxed, relaxSoftBlocks: relaxed };
            const scoredAlts = scoreSlots(
              rawAlts, userPrefs2, clientPrefs2 ?? undefined, zone,
              scoringOptions,
            );
            const altSlots = selectWithSpread(scoredAlts, 5);

            if (!altSlots.length) {
              const noSlotsMsg = usedOriginalWindow
                ? `No more open slots within "${parsedRange!.rawConstraint}" — that window is fully booked. Say "show options for next week" to expand the search.`
                : `No additional slots found for ${meeting2.fromName}'s ${meeting2.durationMinutes}-min meeting — the calendar appears fully booked over the next 14 days.`;
              resultContent = noSlotsMsg;
            } else {
              await updatePendingMeetingSlots(meetingId2, altSlots);
              const slotList = altSlots.map((s, i) => `${i + 1}. ${s.label}  [${s.start} – ${s.end}]`).join('\n');
              const windowNote = usedOriginalWindow
                ? `(More options within "${parsedRange!.rawConstraint}")`
                : relaxed
                  ? '(Relaxed day preferences — original window exhausted; includes days normally avoided)'
                  : '(Strict preferences — original window exhausted)';
              resultContent = [
                windowNote,
                `Alternative slots for ${meeting2.fromName}'s ${meeting2.durationMinutes}-min meeting:`,
                slotList,
                `Meeting ID: ${meetingId2}`,
              ].join('\n');
            }
          }
        } catch (err: any) {
          logger.warn('refresh_meeting_slots failed', { meetingId: meetingId2, err: err?.message });
          resultContent = `Failed to find alternative slots: ${err?.message ?? 'unknown error'}`;
        }

      } else if (toolUse.name === 'lookup_sender') {
        const [senders, knownContacts] = await Promise.all([
          findSendersByName(input.query),
          findKnownContactsByName(input.query),
        ]);
        const senderEmails  = new Set(senders.map(s => s.email.toLowerCase()));
        const senderLines   = senders.map(s => `${s.displayName} (${s.brand}): ${s.email}`);
        const contactLines  = knownContacts.filter(c => !senderEmails.has(c.email.toLowerCase()))
          .map(c => `${c.name}${c.notes ? ` [${c.notes}]` : ''}: ${c.email}`);
        const combined      = [...senderLines, ...contactLines];
        // Google Contacts is searched only when nobody was found: a second address for someone already
        // found only made Rupert ask which one to use.
        resultContent = combined.length ? combined.join('\n')
          : contactLookupText(input.query, await lookupContacts(input.query));

      } else if (toolUse.name === 'preview_calendar_event') {
        try {
          if (!bookingTurn) throw new Error('An authenticated booking conversation is required.');
          const title = typeof input.title === 'string' ? input.title.trim() : '';
          if (!title || title.length > 500) throw new Error('A valid event title is required.');
          const id = input.pendingMeetingId;
          let meeting: PendingMeetingDoc | undefined;
          if (id !== undefined) {
            if (typeof id !== 'string' || !id || /[^a-zA-Z0-9_-]/.test(id) || id.length > 200) throw new Error('Invalid pending meeting ID.');
            const current = await getPendingMeetingById(id);
            if (!isBookableMeeting(current ?? undefined)) throw new Error('The pending meeting is no longer active.');
            meeting = current!;
          }
          const attendees: string[] = meeting ? [meeting.fromEmail] : input.attendees ?? [];
          if (!Array.isArray(attendees) || attendees.length > 50 ||
              attendees.some(email => typeof email !== 'string' || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))) {
            throw new Error('An attendee address is invalid.');
          }
          const tz = isValidTimeZone(input.timeZone as string | undefined) ? input.timeZone as string : zone;
          const start = resolveEventTime(input.startTime, tz);
          const end = resolveEventTime(input.endTime, tz);
          if (end.instant <= start.instant) throw new Error('The end time must follow the start time.');
          const named = zoneAt(start.instant, tz);
          const weekday = checkWeekday(question, start.iso, tz);
          if (!weekday.match) throw new Error(`Date mismatch: ${weekday.resolvedDate} is ${weekday.resolvedWeekday}, but the request asked for ${weekday.requested}. Recompute the date and try again.`);
          const zoom = input.usePersonalRoom === true ? 'personal' : input[meetingService.linkInput] === true || attendees.length ? 'meeting' : 'none';
          const personalZoomUrl = zoom === 'personal' ? resolvedCfg.zoomPersonalRoomUrl : undefined;
          if (zoom === 'personal' && !personalZoomUrl) throw new Error(`No personal ${meetingService.label} room is configured.`);
          const location = typeof input.location === 'string' ? input.location.slice(0, 1000) : undefined;
          const description = typeof input.description === 'string' ? input.description.slice(0, 4000) : undefined;
          const recurrence = typeof input.recurrence === 'string' ? input.recurrence.slice(0, 500) : undefined;
          const previewId = await saveChatBookingPreview(bookingTurn, {
            source, zoom, personalZoomUrl, ...(zoom === 'none' ? {} : savedMeetingService()), ...(meeting ? { meeting: bookingMeetingDetails(id, meeting) } : {}),
            calendar: { title, startTime: start.iso, endTime: end.iso, timeZone: named, attendees, location, description, recurrence },
          }, meeting);
          return [
            '📋 Ready to create:',
            `• **${title}**`,
            `• ${fmtDateTime(start.iso, named)} – ${fmtTime(end.iso, named)} ${zoneLabel(named, start.instant)}`,
            attendees.length ? `• Attendees: ${attendees.join(', ')}` : '• No external attendees',
            zoom !== 'none' ? `• ${meetingService.label}: ${personalZoomUrl || 'new meeting'}` : '',
            location ? `• Location: ${location}` : '',
            description ? `• Notes: ${description}` : '',
            recurrence ? `• Recurrence: ${recurrence}` : '',
            '',
            `Reply **yes** or **confirm booking ${previewId}** in this conversation.`,
          ].filter(Boolean).join('\n');
        } catch (err) {
          resultContent = err instanceof Error ? err.message : 'Could not prepare the booking preview.';
        }

      } else if (toolUse.name === 'create_calendar_event') {
        bookingMutationRejected = true;
        resultContent = 'Use preview_calendar_event. The operator confirms the saved details in a later message. No event was booked.';

      } else if (toolUse.name === 'set_reminder') {
        let dueDate: Date | null = null;
        try { dueDate = resolveEventTime(input.due_at as string, zone).instant; } catch {  }
        if (!dueDate) {
          resultContent = `Error: could not parse due_at "${input.due_at}" — send local wall-clock YYYY-MM-DDTHH:mm:ss with no offset.`;
        } else {
          await createReminder(input.message as string, dueDate, source === 'dashboard' ? 'dashboard' : 'chat');
          resultContent = `✅ Reminder set for ${sayWhen(dueDate, zone, 'day-time-zone')}: "${input.message}"`;
          reminderConfirmations.push(resultContent);
        }

      } else if (toolUse.name === 'update_meeting_status') {
        if (input.status !== 'declined') {
          bookingMutationRejected = true;
          resultContent = 'Booking status is set only from a verified calendar event.';
        } else {
          try {
            await updatePendingMeetingStatus(input.meetingId as string, 'declined');
            resultContent = `✅ Meeting ${input.meetingId} marked as declined.`;
          } catch (err: any) {
            resultContent = `Failed to update meeting status: ${err.message}`;
          }
        }

      } else if (toolUse.name === 'create_meeting_reply_draft') {
        bookingMutationRejected = true;
        resultContent = 'Confirmation drafts are created only from a verified calendar booking. No draft was requested by this tool.';

      } else if (toolUse.name === 'dismiss_meeting_request') {
        try {
          await dismissPendingMeeting(input.meetingId as string);
          resultContent = `✅ Meeting request ${input.meetingId} dismissed.`;
        } catch (err: any) {
          resultContent = `Failed to dismiss meeting: ${err.message}`;
        }

      } else if (toolUse.name === 'place_scheduling_hold') {
        try {
          const meeting = await getPendingMeetingById(input.meetingId as string);
          if (!meeting) {
            resultContent = `Meeting ${input.meetingId} is not active — re-read PENDING MEETING REQUESTS for the current ID.`;
          } else {
            const idxs   = ((input.slots as number[]) ?? []).filter(n => Number.isInteger(n));
            const chosen = idxs.map(n => meeting.proposedSlots[n - 1]).filter(Boolean);
            if (!chosen.length) {
              resultContent = `No valid slot number(s) — this meeting has ${meeting.proposedSlots.length} slot(s). Use the numbers shown on the card.`;
            } else {
              // Short-circuit: return the ack directly instead of burning another Claude turn.
              return await offerSlots(meeting, chosen);
            }
          }
        } catch (err: any) {
          resultContent = `Failed to place holds: ${err.message}`;
        }

      } else if (toolUse.name === 'release_scheduling_holds') {
        try {
          const scope = (input.scope as string) || (input.meetingId ? 'meeting' : 'all');
          if (scope === 'meeting' && !input.meetingId) {
            resultContent = `Which holds should I release? Give a meetingId, or say "release all holds" / "release today's holds".`;
          } else {
            let n = 0;
            let where: string;
            if (scope === 'all') {
              n = await releaseAllHolds();
              where = 'all holds';
            } else if (scope === 'today') {
              n = await releaseHoldsToday(zone);
              where = "today's holds";
            } else {
              n = await releaseHoldsByMeeting(input.meetingId as string);
              where = `meeting ${input.meetingId}`;
            }
            resultContent = n > 0
              ? `✅ Released ${n} hold(s) — ${where}.`
              : `No holds found for ${where} — nothing to release.`;
          }
        } catch (err: any) {
          resultContent = `Failed to release holds: ${err.message}`;
        }

      } else if (toolUse.name === 'suppress_calendar_conflict') {
        try {
          const evs = await getUpcomingEvents(14, 100);
          const eventA = evs.find(e => e.id === input.eventAId);
          const eventB = evs.find(e => e.id === input.eventBId);
          if (!eventA || !eventB) {
            resultContent = `Couldn't find one of those events on the calendar — they may have already been removed.`;
          } else {
            const pairKey = await suppressConflict(eventA, eventB);
            const recurringNote = (eventA.recurringEventId || eventB.recurringEventId)
              ? ' This applies to all future occurrences of any recurring side.'
              : '';
            resultContent = `🔕 Conflict silenced: "${eventA.title}" + "${eventB.title}".${recurringNote} I won't alert you about this pair again. (pair: ${pairKey})`;
          }
        } catch (err: any) {
          resultContent = `Failed to suppress conflict: ${err.message}`;
        }

      } else if (toolUse.name === 'silence_all_calendar_conflicts') {
        try {
          const evs       = await getUpcomingEvents(14, 100);
          const conflicts = detectConflicts(evs);
          const silenced: string[] = [];
          for (const c of conflicts) {
            if (await isConflictSuppressed(c.eventA, c.eventB)) continue;
            await suppressConflict(c.eventA, c.eventB);
            silenced.push(`"${c.eventA.title}" + "${c.eventB.title}"`);
          }
          resultContent = silenced.length
            ? `🔕 Silenced ${silenced.length} conflict(s) permanently: ${silenced.join('; ')}. I won't alert you about any of these again.`
            : `No active conflicts to silence — you're all clear.`;
        } catch (err: any) {
          resultContent = `Failed to silence all conflicts: ${err.message}`;
        }

      } else if (toolUse.name === 'draft_meeting_reschedule_request') {
        try {
          const evs = await getUpcomingEvents(14, 100);
          const meetingEvent  = evs.find(e => e.id === input.meetingEventId);
          const conflictEvent = evs.find(e => e.id === input.conflictEventId);
          if (!meetingEvent || !conflictEvent) {
            resultContent = `Couldn't find one of those events — try refreshing the conflict list.`;
          } else if (!meetingEvent.organizerEmail || meetingEvent.isFreebusy) {
            resultContent = `I can't see the organizer of "${meetingEvent.title}" — it's a busy block from a calendar I don't have access to. I can't draft to an unknown recipient.`;
          } else if (meetingEvent.organizerEmail.toLowerCase() === GMAIL_USER.toLowerCase()) {
            resultContent = `"${meetingEvent.title}" is actually your meeting — you can reschedule it directly. I'll only draft to OUTBOUND organizers.`;
          } else {
            await queueChatDraft({ kind: 'reschedule', toEmail: meetingEvent.organizerEmail, context: {
              meetingTitle: meetingEvent.title, meetingStart: meetingEvent.start, meetingEnd: meetingEvent.end,
              conflictTitle: conflictEvent.title, conflictStart: conflictEvent.start, conflictEnd: conflictEvent.end,
              reasonHint: input.reasonHint as string | undefined,
            } });
            resultContent = `✉️ Drafting a reschedule note to ${meetingEvent.organizerEmail} for "${meetingEvent.title}" — I'll drop the link here when it's in Drafts.`;
          }
        } catch (err: any) {
          resultContent = `Failed to start reschedule draft: ${err.message}`;
        }

      } else if (toolUse.name === 'create_clickup_task') {
        try {
          const listsMap   = await getClickUpListsMap();
          const inputList  = (input.list as string).toLowerCase();
          const match = Object.values(listsMap).find(l =>
            l.displayName.toLowerCase().includes(inputList) ||
            inputList.includes(l.displayName.toLowerCase()) ||
            l.id.toLowerCase().includes(inputList.replace(/\s+/g, '_'))
          );
          if (!match) {
            const available = Object.values(listsMap).map(l => l.displayName).join(', ');
            resultContent = `No ClickUp list found matching "${input.list}". Available lists: ${available}. Try again with one of those names.`;
          } else {
            const token = process.env.CLICKUP_API_TOKEN;
            if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

            const assigneeNames: string[] = (input.assignees as string[] | undefined) ?? [];
            const assigneeIds: number[] = [];
            const assigneeNotFound: string[] = [];
            if (assigneeNames.length > 0) {
              const teamsRes = await fetch('https://api.clickup.com/api/v2/team', {
                headers: { Authorization: token },
              });
              if (teamsRes.ok) {
                const teamsData = await teamsRes.json() as any;
                const allMembers: { id: number; username: string; email: string }[] =
                  (teamsData.teams ?? []).flatMap((t: any) => t.members?.map((m: any) => m.user) ?? []);
                for (const name of assigneeNames) {
                  const lower = name.toLowerCase();
                  const found = allMembers.find(m =>
                    m.username?.toLowerCase().includes(lower) ||
                    m.email?.toLowerCase().includes(lower)
                  );
                  if (found) assigneeIds.push(found.id);
                  else assigneeNotFound.push(name);
                }
              }
            }

            const res = await fetch(`https://api.clickup.com/api/v2/list/${match.clickupListId}/task`, {
              method:  'POST',
              headers: { Authorization: token, 'Content-Type': 'application/json' },
              body:    JSON.stringify({
                name:        input.title        as string,
                description: (input.description as string | undefined) ?? '',
                priority:    (input.priority    as number | undefined)  ?? 3,
                assignees:   assigneeIds,
              }),
            });
            if (!res.ok) {
              const errText = await res.text().catch(() => '');
              throw new Error(`ClickUp API ${res.status}: ${errText.slice(0, 200)}`);
            }
            const data = await res.json() as any;
            logger.info('ClickUp task created via GChat', { taskId: data.id, list: match.displayName, title: input.title, assignees: assigneeIds });
            const assignedLine = assigneeIds.length > 0 ? `\nAssigned: ${assigneeNames.filter(n => !assigneeNotFound.includes(n)).join(', ')}` : '';
            const notFoundLine = assigneeNotFound.length > 0 ? `\nCould not find in workspace: ${assigneeNotFound.join(', ')} — assign manually` : '';
            resultContent = `✅ Task created in ${match.displayName}\nTitle: "${input.title}"\nURL: ${data.url}${assignedLine}${notFoundLine}`;
          }
        } catch (err: any) {
          logger.error('create_clickup_task failed', { err: err.message });
          resultContent = `Failed to create ClickUp task: ${err.message}`;
        }

      } else if (toolUse.name === 'bulk_update_tasks') {
        try {
          const filter  = (input.filter  ?? {}) as Parameters<typeof bulkUpdateTasks>[0];
          const changes = (input.changes ?? {}) as Parameters<typeof bulkUpdateTasks>[1];
          if ((changes as any).dueDate === '') (changes as any).dueDate = null;
          const apply = input.apply === true;

          const result = await bulkUpdateTasks(filter, changes, apply);

          const listBreakdown = Object.entries(result.byList)
            .sort(([, a], [, b]) => (b as number) - (a as number))
            .map(([list, n]) => `  • ${list}: ${n}`)
            .join('\n');
          const sampleLines = result.sample.slice(0, 10)
            .map(s => `  - "${s.taskName}" [${s.status}] — ${s.listName}`)
            .join('\n');

          if (!apply) {
            resultContent = [
              `🔍 Preview — ${result.matchedCount} task${result.matchedCount === 1 ? '' : 's'} would be affected.`,
              listBreakdown ? `\nBy list:\n${listBreakdown}` : '',
              sampleLines    ? `\nFirst ${Math.min(10, result.sample.length)} matches:\n${sampleLines}` : '',
              result.note    ? `\n${result.note}` : '',
              `\n\nReply "apply" (or confirm explicitly) to commit. No changes have been made.`,
            ].filter(Boolean).join('');
          } else {
            const updated = result.updated ?? [];
            const failed  = result.failed  ?? [];
            const failLines = failed.slice(0, 5).map(f => `  - ${f.taskId}: ${f.error}`).join('\n');
            resultContent = [
              `✅ Applied to ${updated.length} of ${result.matchedCount} task${result.matchedCount === 1 ? '' : 's'}.`,
              failed.length ? `\n⚠️ ${failed.length} failed:\n${failLines}${failed.length > 5 ? `\n  ...and ${failed.length - 5} more` : ''}` : '',
              result.note   ? `\n${result.note}` : '',
            ].filter(Boolean).join('');
          }
        } catch (err: any) {
          logger.error('bulk_update_tasks failed', { err: err.message });
          resultContent = `bulk_update_tasks failed: ${err.message}`;
        }

      } else if (toolUse.name === 'query_clickup_tasks') {
        try {
          const filter = (input ?? {}) as Parameters<typeof queryClickupTasks>[0];
          const result = await queryClickupTasks(filter);
          const listLines = Object.entries(result.byList)
            .sort(([, a], [, b]) => (b as number) - (a as number))
            .map(([list, n]) => `  • ${list}: ${n}`)
            .join('\n');
          const statusLines = Object.entries(result.byStatus)
            .sort(([, a], [, b]) => (b as number) - (a as number))
            .map(([s, n]) => `  • ${s}: ${n}`)
            .join('\n');
          const _fmt = (v: string | null) => localDay(v, zone) || '-';
          const taskLines = result.tasks.slice(0, 25)
            .map(t => `  - "${t.taskName}" | ${t.listName} | status=${t.status} | created=${_fmt(t.dateCreated)}${t.dateClosed ? ` | closed=${_fmt(t.dateClosed)}` : ''} | ${t.taskUrl}`)
            .join('\n');
          resultContent = [
            `📊 ${result.matchedCount} task${result.matchedCount === 1 ? '' : 's'} match.`,
            listLines   ? `\nBy list:\n${listLines}`     : '',
            statusLines ? `\nBy status:\n${statusLines}` : '',
            result.tasks.length ? `\nFirst ${Math.min(25, result.tasks.length)}:\n${taskLines}` : '',
            result.note ? `\n${result.note}` : '',
          ].filter(Boolean).join('');
        } catch (err: any) {
          logger.error('query_clickup_tasks failed', { err: err.message });
          resultContent = `query_clickup_tasks failed: ${err.message}`;
        }

      } else if (toolUse.name === 'get_clickup_task_full') {
        try {
          const task = String(input?.task ?? '').trim();
          if (!task) throw new Error('Missing task parameter');
          const full = await getTaskFull(task);
          resultContent = _formatTaskFullReport(full);
        } catch (err: any) {
          logger.error('get_clickup_task_full failed', { err: err.message });
          resultContent = `get_clickup_task_full failed: ${err.message}`;
        }

      } else if (toolUse.name === 'get_many_clickup_tasks_full') {
        try {
          const tasksRaw = Array.isArray(input?.tasks) ? input.tasks : [];
          const tasks = tasksRaw.map((t: any) => String(t ?? '').trim()).filter(Boolean);
          if (!tasks.length) throw new Error('Missing or empty tasks array');
          const results = await getManyTasksFull(tasks);
          const okResults    = results.filter((r): r is TaskFull => 'detail' in r);
          const errorResults = results.filter((r): r is { taskIdOrUrl: string; error: string } => 'error' in r);
          const perTask   = okResults.map(r => _formatTaskFullReport(r)).join('\n\n═══════════════════════════════════════\n\n');
          const totalMs   = okResults.reduce((sum, r) => sum + r.totalTrackedMs, 0);
          const errorLines = errorResults.map(e => `  - ${parseTaskIdFromUrl(e.taskIdOrUrl)}: ${e.error}`).join('\n');
          resultContent = [
            `📋 Pulled ${okResults.length} of ${tasks.length} task${tasks.length === 1 ? '' : 's'}.`,
            errorResults.length ? `⚠️ ${errorResults.length} failed:\n${errorLines}` : '',
            okResults.length ? `📊 Total effort across all tasks: ${_fmtDuration(totalMs)} (from ${okResults.reduce((n, r) => n + r.timeEntries.length, 0)} time entries)` : '',
            '',
            perTask,
          ].filter(Boolean).join('\n');
        } catch (err: any) {
          logger.error('get_many_clickup_tasks_full failed', { err: err.message });
          resultContent = `get_many_clickup_tasks_full failed: ${err.message}`;
        }

      } else if (toolUse.name === 'query_classifications') {
        try {
          const filter = (input ?? {}) as Parameters<typeof queryClassifications>[0];
          const result = await queryClassifications(filter);
          const brandLines = Object.entries(result.byBrand)
            .sort(([, a], [, b]) => (b as number) - (a as number))
            .map(([k, n]) => `  • ${k}: ${n}`)
            .join('\n');
          const actionLines = Object.entries(result.byAction)
            .sort(([, a], [, b]) => (b as number) - (a as number))
            .map(([k, n]) => `  • ${k}: ${n}`)
            .join('\n');
          const monthLines = Object.keys(result.byMonth).sort()
            .map(m => `  • ${m}: ${result.byMonth[m]}`)
            .join('\n');
          const rowLines = result.rows.slice(0, 25)
            .map(r => `  - [${localDay(r.timestamp, zone)}] ${r.action.toUpperCase()} | ${r.brand} | ${r.fromEmail} | "${r.subject}"${r.taskUrl ? ` | ${r.taskUrl}` : ''}`)
            .join('\n');
          resultContent = [
            `📊 ${result.matchedCount} classification${result.matchedCount === 1 ? '' : 's'} match.`,
            brandLines  ? `\nBy brand:\n${brandLines}`   : '',
            actionLines ? `\nBy action:\n${actionLines}` : '',
            monthLines  ? `\nBy month:\n${monthLines}`   : '',
            result.rows.length ? `\nFirst ${Math.min(25, result.rows.length)}:\n${rowLines}` : '',
            result.note ? `\n${result.note}` : '',
          ].filter(Boolean).join('');
        } catch (err: any) {
          logger.error('query_classifications failed', { err: err.message });
          resultContent = `query_classifications failed: ${err.message}`;
        }

      } else if (toolUse.name === 'search_gmail') {
        try {
          const gmail = getGmailApi();
          const max = Math.min(Math.max(1, Number(input.maxResults) || 10), 25);
          const runGmailQuery = async (q: string): Promise<{ matched: number; rows: any[] }> => {
            const listRes = await gmail.users.messages.list({ userId: 'me', q: gmailDaysInLocalTime(q), maxResults: max });
            const msgs = listRes.data.messages ?? [];
            if (!msgs.length) return { matched: 0, rows: [] };
            const fetched = await Promise.allSettled(
              msgs.map(m => gmail.users.messages.get({ userId: 'me', id: m.id!, format: 'metadata', metadataHeaders: ['From', 'To', 'Cc', 'Subject', 'Date'] }))
            );
            const rows = fetched.flatMap(r => {
              if (r.status !== 'fulfilled') return [];
              const msg = r.value.data;
              const h = (n: string) => (msg.payload?.headers ?? []).find(x => x.name?.toLowerCase() === n.toLowerCase())?.value ?? '';
              return [{ id: msg.id, threadId: msg.threadId, from: h('From'), to: h('To'), ...(h('Cc') && { cc: h('Cc') }), subject: h('Subject') || '(no subject)', date: h('Date'), snippet: msg.snippet ?? '' }];
            });
            return { matched: msgs.length, rows };
          };

          const original = String(input.query ?? '');
          const direct = await runGmailQuery(original);
          if (direct.rows.length) {
            resultContent = JSON.stringify({ matched: direct.matched, returned: direct.rows.length, messages: direct.rows }, null, 2);
          } else {
            const broadened = broadenGmailQueries(original);
            let rescued: { q: string; matched: number; rows: any[] } | null = null;
            for (const bq of broadened) {
              const alt = await runGmailQuery(bq);
              if (alt.rows.length) { rescued = { q: bq, matched: alt.matched, rows: alt.rows }; break; }
            }
            if (rescued) {
              resultContent = JSON.stringify({
                matched: rescued.matched,
                returned: rescued.rows.length,
                query: rescued.q,
                broadenedFrom: original,
                note: `The exact query "${original}" returned 0 results; these matched a BROADENED search ("${rescued.q}"). Show them to ${op.name}, but confirm they are what ${op.he} meant.`,
                messages: rescued.rows,
              }, null, 2);
            } else {
              resultContent =
                `No Gmail messages matched "${original}"` +
                (broadened.length ? `, and none matched broadened variants (${broadened.map(q => '"' + q + '"').join(', ')}). ` : '. ') +
                `Do NOT tell ${op.name} it does not exist — the name or term may be spelled differently than ${op.he} gave it. Retry search_gmail with an alternate spelling (a common variant of the name), a partial term, or a different field, or ask ${op.name} to confirm the spelling.`;
            }
          }
        } catch (err: any) {
          logger.error('search_gmail failed', { err: err?.message });
          resultContent = `search_gmail failed: ${err?.message ?? 'unknown error'}`;
        }

      } else if (toolUse.name === 'get_gmail_message') {
        try {
          const ids: string[] = (Array.isArray(input.messageIds) ? input.messageIds : [input.messageIds]).filter(Boolean).map(String).slice(0, 10);
          const fetched = await Promise.allSettled(ids.map(id => fetchEmailByMessageId(id)));
          const out = fetched.map((r, i) => {
            if (r.status !== 'fulfilled' || !r.value) return { id: ids[i], error: 'not found or fetch failed' };
            const e = r.value;
            const body = e.body.length > 12000 ? e.body.slice(0, 12000) + '\n…[body truncated — fetch again if you need more]' : e.body;
            return { id: e.messageId, threadId: e.threadId, from: e.from, to: e.toEmails, cc: e.ccEmails, subject: e.subject, date: e.date, body };
          });
          resultContent = JSON.stringify(out, null, 2);
        } catch (err: any) {
          logger.error('get_gmail_message failed', { err: err?.message });
          resultContent = `get_gmail_message failed: ${err?.message ?? 'unknown error'}`;
        }

      } else if (toolUse.name === 'update_attention_item') {
        const status = ({ handled: 'confirmed', dismissed: 'dismissed', open: 'open' } as const)[input.status as 'handled' | 'dismissed' | 'open'];
        const found = status && typeof input.itemId === 'string' && input.itemId ? await reviewFinding(input.itemId, status) : null;
        resultContent = found
          ? `✅ ${status === 'open' ? 'Back on' : 'Off'} your Attention list: ${ATTENTION_LABELS[found.needleType]} "${found.subject ?? '(no subject)'}"`
          : `Nothing changed: no Attention item has the ID "${input.itemId}". Use an ID from the ATTENTION section.`;

      } else if (toolUse.name === 'transcript_to_clickup') {
        resultContent = await transcriptToClickUp(input, source);

      } else if (toolUse.name === 'link_tasks') {
        try {
          const result = await linkTasks(input.taskA as string, input.taskB as string);

          if (result.notFound) {
            resultContent = `Could not find a task matching "${result.notFound.query}" (side ${result.notFound.side}). Ask ${op.name} to specify a clearer name or paste the ClickUp task ID.`;
          } else if (result.ambiguous) {
            const lines = result.ambiguous.candidates
              .map((c, i) => `  ${i + 1}. "${c.taskName}" — ${c.listName} (id: ${c.taskId})`)
              .join('\n');
            resultContent = `"${result.ambiguous.query}" matched ${result.ambiguous.candidates.length} tasks (side ${result.ambiguous.side}). Ask ${op.name} which one:\n${lines}`;
          } else {
            resultContent = `🔗 Linked\n  A: "${result.taskA.name}" — ${result.taskA.url}\n  B: "${result.taskB.name}" — ${result.taskB.url}`;
          }
        } catch (err: any) {
          logger.error('link_tasks failed', { err: err.message });
          resultContent = `link_tasks failed: ${err.message}`;
        }

      } else {
        resultContent = `Unknown tool: ${toolUse.name}`;
      }

      if (!READ_TOOLS.has(toolUse.name)) acted = true;
      if (resultContent.startsWith('✅')) completed.push(resultContent);
      toolResults.push({ type: 'tool_result', tool_use_id: toolUse.id, content: resultContent });
    }

    if (reminderConfirmations.length && !toolUses.some(t => t.name === 'lookup_sender' || t.name === 'find_available_slots')) {
      return reminderConfirmations.join('\n');
    }

    messages.push({ role: 'assistant', content: response.content });
    messages.push({ role: 'user',      content: toolResults });
  }

  if (claimRejected) return nothingBooked();
  return bookingMutationRejected ? noBooking : 'I got stuck in a loop trying to complete that. Please try rephrasing.';
}

export type BookingResult =
  | { pending: true; operationId: string; needsReview: boolean }
  | { pending: false; operationId: string; title: string; start: string; end: string; calendarUrl: string; zoomUrl?: string; followUpPending: boolean; needsReview: boolean };

export async function bookMeetingSlotDirect(
  meetingId: string, slotIndex: number, slotStart: string, slotEnd: string,
): Promise<BookingResult> {
  const result = await approveDashboardBooking(meetingId, slotIndex, slotStart, slotEnd);
  if (!result.event) return { pending: true, operationId: result.operationId, needsReview: result.needsReview };
  const event = result.event;
  return {
    pending: false, operationId: result.operationId, title: event.title, start: event.start, end: event.end,
    calendarUrl: event.htmlLink || _calendarDayUrl(event.start),
    followUpPending: result.followUpPending, needsReview: result.needsReview,
    ...(result.zoomUrl ? { zoomUrl: result.zoomUrl } : {}),
  };
}

function _fmtDuration(ms: number): string {
  if (!ms || ms < 0) return '0m';
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const mins  = totalMinutes % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours)         return `${hours}h`;
  return `${mins}m`;
}

function _fmtIsoShort(iso: string | null): string {
  return localDay(iso, zone) || '-';
}

function _formatTaskFullReport(full: TaskFull): string {
  const d = full.detail;

  const header = [
    `### "${d.taskName}"`,
    `${d.taskUrl}`,
    `- **Status:** ${d.status || '(none)'}`,
    `- **List:** ${d.listName}${d.folderName ? ` / ${d.folderName}` : ''}${d.spaceName ? ` / ${d.spaceName}` : ''}`,
    d.assignees.length ? `- **Assignees:** ${d.assignees.join(', ')}` : '',
    d.priority ? `- **Priority:** ${d.priority.label}` : '',
    `- **Created:** ${_fmtIsoShort(d.dateCreated)}${d.dateClosed ? ` · **Closed:** ${_fmtIsoShort(d.dateClosed)}` : ''}${d.dueDate ? ` · **Due:** ${_fmtIsoShort(d.dueDate)}` : ''}`,
    d.tags.length ? `- **Tags:** ${d.tags.join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const effortLines: string[] = [];
  const trackedH = _fmtDuration(full.totalTrackedMs);
  if (full.totalTrackedMs > 0) {
    const byUser: Record<string, number> = {};
    for (const e of full.timeEntries) {
      const key = e.userName || e.userEmail || 'unknown';
      byUser[key] = (byUser[key] ?? 0) + e.durationMs;
    }
    const userLines = Object.entries(byUser)
      .sort(([, a], [, b]) => b - a)
      .map(([user, ms]) => `  - ${user}: ${_fmtDuration(ms)}`)
      .join('\n');
    effortLines.push(`**Effort tracked:** ${trackedH} across ${full.timeEntries.length} entries`);
    if (userLines) effortLines.push(userLines);
    if (d.timeEstimateMs) effortLines.push(`_Estimated: ${_fmtDuration(d.timeEstimateMs)}_`);
  } else {
    effortLines.push(`**Effort tracked:** none logged in ClickUp time entries`);
    if (d.timeSpentMs) effortLines.push(`_ClickUp's aggregate time_spent field reports ${_fmtDuration(d.timeSpentMs)}_`);
  }

  const descText = (d.textContent || d.description || '').trim();
  const descSection = descText
    ? `**Description:**\n${descText.length > 1500 ? descText.slice(0, 1500) + '\n[…truncated]' : descText}`
    : '';

  const populatedFields = d.customFields.filter(f => f.value != null && f.value !== '');
  const fieldsSection = populatedFields.length
    ? `**Custom fields:**\n${populatedFields.map(f => `  - ${f.name}: ${_fmtCustomFieldValue(f.value)}`).join('\n')}`
    : '';

  const checklistSection = d.checklists.length
    ? `**Checklists:**\n${d.checklists.map(c => `  - ${c.name} — ${c.resolved}/${c.total}`).join('\n')}`
    : '';

  const subtaskSection = d.subtasks.length
    ? `**Subtasks:**\n${d.subtasks.map(s => `  - [${s.status}] ${s.taskName}`).join('\n')}`
    : '';

  const commentsSection = full.comments.length
    ? `**Comment history (${full.comments.length}):**\n${full.comments.map(c => {
        const when = _fmtIsoShort(c.createdAt);
        const who  = c.authorName || c.authorEmail || 'unknown';
        return `  [${when}] ${who}: ${c.text.trim().replace(/\s+/g, ' ').slice(0, 500)}${c.text.length > 500 ? ' […]' : ''}`;
      }).join('\n')}`
    : '**Comment history:** _no comments_';

  return [
    header,
    '',
    effortLines.join('\n'),
    descSection ? '\n' + descSection : '',
    fieldsSection ? '\n' + fieldsSection : '',
    checklistSection ? '\n' + checklistSection : '',
    subtaskSection ? '\n' + subtaskSection : '',
    '\n' + commentsSection,
  ].filter(Boolean).join('\n');
}

function _fmtCustomFieldValue(v: any): string {
  if (v == null) return '-';
  if (Array.isArray(v)) return v.map(_fmtCustomFieldValue).join(', ');
  if (typeof v === 'object') {
    if ('name' in v)  return String(v.name);
    if ('value' in v) return _fmtCustomFieldValue(v.value);
    return JSON.stringify(v);
  }
  return String(v);
}
