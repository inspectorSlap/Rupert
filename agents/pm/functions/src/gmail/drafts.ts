import { getGmailApi } from './auth';
import { fetchPriorThreadContext, formatPriorThreadContext, PriorThreadTurn } from './reader';
import { stripQuotedTail } from './thread-compaction';
import { fmtNow } from '../utils/date';
import * as logger from 'firebase-functions/logger';
import { createHash } from 'crypto';
import { getConfig } from '../firestore/config';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { savePendingAutoSend } from '../firestore/db';
import { shouldAutoSend } from './response-mode';
import { AUTO_SEND_FRESHNESS_MS } from '../firestore/auto-send-queue';
import { gmailWriteRejection } from './write-error';
import { computeResponseTiming } from '../scheduling/response-timing';
import { getSchedulePreferences } from '../preferences/store';
import { loadVoiceSkill } from '../skills/voice-reader';
import { loadNarrativeSkill } from '../skills/narrative-reader';
import { getPersonaDoc, PersonaDoc } from '../personas/schema';
import { fetchFewShotExamples, buildFewShotSection } from '../hil/retriever';
import { buildQueryEmbedText } from '../hil/embeddings';
import admin from 'firebase-admin';
import { op, org, ex, zone } from '../profile/settings';
import { meetingService } from '../conference/services';
import { DIRECT_RELEASE_TAG } from '../clickup/direct-release';

export interface DraftInput {
  toEmail:        string;
  toName:         string;
  subject:        string;
  emailBody:      string;
  taskName:       string;
  taskComments:   string[];
  threadId:       string;
  messageId:      string;
  brandId?:       string;
  urgencyTier?:   'low' | 'medium' | 'high';
  suggestedMode?: string;
  ticketStatusAtCallTime?: string;
  meetingStart?:  string;
  meetingZoomUrl?: string;
  meetingLabel?:  string;
  isReceiptAck?:  boolean;
  isDirectRelease?:         boolean;
  hasTicket?:     boolean;
  meetingAlreadyScheduled?: string;
  /** The thread also asked for a meeting, which has its own emails: this reply leaves it out. */
  meetingHandledSeparately?: boolean;
  /** The work asked for in the thread already has its own reply: this one is only about the meeting. */
  workHandledSeparately?: boolean;
  meetingRescheduleContext?: {
    meetingTitle:    string;
    meetingStart:    string;
    meetingEnd:      string;
    conflictTitle:   string;
    conflictStart:   string;
    conflictEnd:     string;
    reasonHint?:     string;
  };
  offerTimesContext?: { slotLabels: string[] };
  forceDraft?: boolean;
  beforeDelivery?: () => Promise<void>;
}

type DraftContent = {
  subject: string;
  toEmail: string;
  body: string;
};

export type DraftResult = DraftContent & (
  | { delivery: 'draft'; draftId: string; draftUrl: string; autoSent: false }
  | { delivery: 'scheduled'; draftId: ''; draftUrl: ''; autoSent: false;
      autoSendQueueId: string; scheduledAt: admin.firestore.Timestamp }
);

export function draftDeliveryFields(draft: DraftResult) {
  const { draftId, draftUrl, delivery, autoSent } = draft;
  return {
    draftId, draftUrl, delivery, autoSent,
    ...(draft.delivery === 'scheduled'
      ? { autoSendQueueId: draft.autoSendQueueId, scheduledAt: draft.scheduledAt }
      : {}),
  };
}

export class GmailDraftRejected extends Error {
  constructor() {
    super('Gmail rejected draft creation');
  }
}

export async function createEmailDraft(input: DraftInput): Promise<DraftResult> {
  const { toEmail, toName, subject, emailBody, taskName, taskComments, threadId, messageId, brandId, urgencyTier, meetingStart, meetingZoomUrl, meetingLabel, isReceiptAck, isDirectRelease, hasTicket, meetingAlreadyScheduled, suggestedMode, meetingRescheduleContext, offerTimesContext, forceDraft, ticketStatusAtCallTime } = input;

  const contextReadStartedAtMs = Date.now();
  let contextMessageIds: string[] | undefined;
  const priorTurnsRaw = await fetchPriorThreadContext(threadId, messageId, ids => { contextMessageIds = ids; });

  const cfg = await getConfig();
  const priorTurns = cfg.threadCompactionEnabled === true
    ? priorTurnsRaw.map(t => ({ ...t, body: stripQuotedTail(t.body, priorTurnsRaw.length > 0 ? 'balanced' : 'conservative').text }))
    : priorTurnsRaw;

  const body = await generateDraftBody(emailBody, taskName, taskComments, toEmail, toName, meetingStart, meetingZoomUrl, isReceiptAck, hasTicket, meetingAlreadyScheduled, suggestedMode, brandId, meetingRescheduleContext, priorTurns, ticketStatusAtCallTime, offerTimesContext, isDirectRelease, meetingLabel, input.meetingHandledSeparately, input.workHandledSeparately);

  const replySubject = subject.toLowerCase().startsWith('re:') ? subject : `Re: ${subject}`;
  const threading    = await _fetchThreadingHeaders(messageId);
  const mime         = buildMimeMessage(toEmail, replySubject, body, threading);
  const raw  = Buffer.from(mime).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const automatic = !forceDraft && shouldAutoSend(cfg.responseMode, brandId);
  if (automatic && !contextMessageIds) {
    logger.warn('Automatic reply saved as a draft because thread context was unavailable', { threadId, messageId, brandId });
  }
  if (automatic && contextMessageIds) {
    const timing = computeResponseTiming({ urgencyTier, cfg, workingDays: (await getSchedulePreferences()).workingDays });
    const scheduledAt = admin.firestore.Timestamp.fromMillis(Date.now() + timing.delayMs);
    await input.beforeDelivery?.();
    const queueId = await savePendingAutoSend({
      raw,
      threadId,
      messageId,
      toEmail,
      subject: replySubject,
      body,
      status: 'pending',
      scheduledAt,
      sendBy: admin.firestore.Timestamp.fromMillis(scheduledAt.toMillis() + AUTO_SEND_FRESHNESS_MS),
      contextReadStartedAtMs,
      contextMessageIds,
      ...(urgencyTier ? { urgencyTier } : {}),
      ...(brandId ? { brandId } : {}),
      delayMs: timing.delayMs,
      timingReasoning: timing.reasoning,
    });
    logger.info('Email queued for automatic delivery', { queueId, delayMs: timing.delayMs, brandId });
    return { delivery: 'scheduled', draftId: '', draftUrl: '', subject: replySubject, toEmail, body,
      autoSent: false, autoSendQueueId: queueId, scheduledAt };
  }

  const gmail = getGmailApi();
  await input.beforeDelivery?.();
  const res = await gmail.users.drafts.create({
    userId: 'me',
    requestBody: { message: { raw, threadId } },
  }, { retry: false }).catch(error => {
    if (gmailWriteRejection(error) !== 'uncertain') throw new GmailDraftRejected();
    throw error;
  });
  const draftId = res.data.id;
  if (!draftId) throw new Error('Gmail draft response did not include a draft ID');
  const draftThread = res.data.message?.threadId ?? threadId;
  const draftUrl = `https://mail.google.com/mail/#drafts/${draftThread}`;

  try {
    await gmail.users.messages.modify({
      userId:      'me',
      id:          messageId,
      requestBody: { addLabelIds: ['UNREAD'] },
    });
    logger.info('Marked original email as unread', { messageId });
  } catch (err: any) {
    logger.warn('Failed to mark original email as unread — continuing', { messageId, err: err.message });
  }

  logger.info('Gmail draft created', { draftId, toEmail, subject: replySubject, threadId });
  return { delivery: 'draft', draftId, draftUrl, subject: replySubject, toEmail, body, autoSent: false };
}

export interface OutboundRescheduleInput {
  toEmail:   string;
  toName:    string;
  brandId?:  string;
  rescheduleContext: NonNullable<DraftInput['meetingRescheduleContext']>;
}

export async function createOutboundMeetingRescheduleDraft(input: OutboundRescheduleInput): Promise<DraftResult> {
  const { toEmail, toName, brandId, rescheduleContext } = input;

  const [body, subjectResult] = await Promise.all([
    generateDraftBody(
      '',
      rescheduleContext.meetingTitle,
      [],
      toEmail,
      toName,
      undefined, undefined, false, false, undefined, undefined,
      brandId,
      rescheduleContext,
    ),
    generateDraftSubject(
      rescheduleContext.meetingTitle,
      rescheduleContext.meetingStart,
      toEmail,
      toName,
      brandId,
    ).catch((err: any) => {
      logger.warn('generateDraftSubject failed — using fallback', { err: err?.message });
      return null;
    }),
  ]);

  const subject = subjectResult ?? _fallbackOutboundSubject(rescheduleContext.meetingTitle, rescheduleContext.meetingStart);

  const mime = buildMimeMessage(toEmail, subject, body);
  const raw  = Buffer.from(mime).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const gmail = getGmailApi();
  const res = await gmail.users.drafts.create({
    userId:      'me',
    requestBody: { message: { raw } },
  });
  const draftId     = res.data.id!;
  const draftThread = res.data.message?.threadId ?? '';
  const draftUrl    = `https://mail.google.com/mail/#drafts/${draftThread}`;

  logger.info('Outbound reschedule draft created', { draftId, toEmail, subject, subjectSource: subjectResult ? 'voice' : 'fallback' });
  return { delivery: 'draft', draftId, draftUrl, subject, toEmail, body, autoSent: false };
}

export async function createOfferTimesDraft(input: {
  toEmail: string; toName: string; threadId: string; messageId: string; subject: string; brandId?: string; slotLabels: string[];
}): Promise<DraftResult> {
  return createEmailDraft({
    toEmail:           input.toEmail,
    toName:            input.toName,
    subject:           input.subject,
    emailBody:         '',
    taskName:          input.subject,
    taskComments:      [],
    threadId:          input.threadId,
    messageId:         input.messageId,
    brandId:           input.brandId,
    offerTimesContext: { slotLabels: input.slotLabels },
    forceDraft:        true,
  });
}

export function _firstName(toName: string): string {
  let cleaned = (toName || '').replace(/<[^>]+>/g, '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (cleaned.includes(',')) {
    const afterComma = cleaned.split(',')[1]?.trim();
    if (afterComma) cleaned = afterComma;
  }
  const first = (cleaned.split(/\s+/)[0] || '').replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  return first || 'there';
}

function _fmtMeetingWeekday(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', { timeZone: zone, weekday: 'long' });
  } catch { return 'our scheduled call'; }
}

function _fmtMeetingTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-US', {
      timeZone:  zone,
      weekday:   'long',
      month:     'long',
      day:       'numeric',
      hour:      'numeric',
      minute:    '2-digit',
      timeZoneName: 'short',
    });
  } catch {
    return iso;
  }
}

function _buildPersonaSection(persona: PersonaDoc): string {
  const formalityLine: Record<PersonaDoc['formality'], string> = {
    'formal':      'This recipient expects formal, professional language.',
    'semi-formal': 'This recipient is comfortable with professional but warm language.',
    'casual':      'This recipient communicates casually — match their relaxed tone.',
  };

  const structureLine = persona.prefersStructure
    ? 'Use bullet points and clear structure when presenting multiple points.'
    : 'Write in flowing prose — this recipient does not respond well to bullet lists.';

  const expectationLine = persona.responseExpectation === 'immediate'
    ? 'This recipient responds quickly and likely expects concise, direct replies.'
    : '';

  const patternsLine = persona.detectedPatterns.length > 0
    ? `Observed patterns: ${persona.detectedPatterns.join('; ')}.`
    : '';

  const notesLine = persona.manualNotes
    ? `Additional context: ${persona.manualNotes}`
    : '';

  const lines = [
    `## Recipient Preferences — ${persona.recipientName || persona.recipientEmail}`,
    formalityLine[persona.formality],
    structureLine,
    expectationLine,
    patternsLine,
    notesLine,
  ].filter(Boolean);

  return lines.join('\n');
}

function _toneGuide(tone: number): string {
  if (tone <= 2) return 'casual and conversational — warm, friendly, approachable';
  if (tone <= 4) return 'relaxed professional — friendly but efficient';
  if (tone <= 6) return 'professional and direct — clear and businesslike';
  if (tone <= 8) return 'formal and polished — structured, no contractions';
  return 'very formal — precise language, full sentences, no informality';
}

function _brevityGuide(brevity: number): string {
  if (brevity <= 2) return '3–5 sentences — be warm and thorough';
  if (brevity <= 4) return '2–4 sentences';
  if (brevity <= 6) return '2–3 sentences maximum';
  if (brevity <= 8) return '1–2 sentences only';
  return '1 sentence maximum — essential information only, nothing extra';
}

const MODE_TO_LENS: Partial<Record<string, string>> = {
  decline_politely:      'declining',
  deliver_bad_news:      'delivering_bad_news',
  acknowledge_receipt:   'acknowledging',
  request_clarification: 'asking_for_things',
};

export function deriveEffectiveMode(ticketStatus: string, classifierMode?: string, isDirectRelease?: boolean): string {
  switch (ticketStatus.toLowerCase()) {
    case 'receipt_ack':
      return 'acknowledge_receipt';
    case 'validate':
    case 'approved':
    case 'in review':
      return isDirectRelease ? 'live_completion' : 'staged_completion';
    case 'deployed':
    case 'complete':
    case 'live':
      return 'live_completion';
    default:
      return classifierMode ?? 'unspecified';
  }
}

/** Statuses where the work isn't finished, and how the reply puts it. */
const UNFINISHED: Record<string, { news: string; lead: string; heading: string; fallback: string }> = {
  'to do': { news: 'their request is logged and work on it has not started', lead: 'what will be done', heading: 'Work not started', fallback: "This is on the list. I'll follow up once it's ready." },
  'in review': { news: 'their request is built and in internal review, so it is not ready for them yet', lead: 'what is in review', heading: 'Work in internal review', fallback: "This is in internal review. I'll follow up once it's ready for you." },
  'in progress': { news: 'their request is being worked on', lead: 'what is being worked on', heading: 'Work in progress', fallback: "I'm working on this now and will follow up once it's ready." },
};

export function _buildStateFidelityRule(ticketStatus: string, isDirectRelease?: boolean): string {
  if (isDirectRelease) {
    switch (ticketStatus.toLowerCase()) {
      case 'receipt_ack':
        return `CRITICAL STATE-FIDELITY RULE — the work has NOT started; this request has only just been logged. Do NOT claim, imply, or hint that anything is done, added, updated, or live. Use forward-looking framing only.`;
      case 'in review':
        return `CRITICAL STATE-FIDELITY RULE — this ticket is in internal QA, not a client-facing milestone. Do NOT tell the client the work is done or live. Keep to forward-looking framing only.`;
      default:
        return `STATE-FIDELITY RULE — this is a ${ex.routineUpdate} (production-direct) change: there is no staging tier, so a completion is LIVE. You may accurately state the work is done and live. Never say or imply it is merely "staged for review" — that state does not exist for this work.`;
    }
  }
  switch (ticketStatus.toLowerCase()) {
    case 'receipt_ack':
      return `CRITICAL STATE-FIDELITY RULE — the work has NOT started; this request has only just been logged. Do NOT claim, imply, or hint that anything is done, added, updated, built, live, or deployed. Use forward-looking framing only ("I'll get this moving", "we'll follow up once it's ready"). A completion claim here is a false statement sent to a client.`;
    case 'to do':
    case 'in progress':
      return `CRITICAL STATE-FIDELITY RULE — the work is NOT finished: ${UNFINISHED[ticketStatus.toLowerCase()].news}. Do NOT claim, imply, or hint that any of it is done, in place, updated, ready, live, or deployed. A completion claim here is a false statement sent to a client.`;
    case 'validate':
    case 'approved':
      return `CRITICAL STATE-FIDELITY RULE — the deliverable is complete and STAGED for the client's review, but it is NOT live yet. You MAY say the work is done and ready for them to review. You must NOT say or imply it is "live", "deployed", "went live", "pushed", "in production", or otherwise publicly released — that has not happened and would be a false claim.`;
    case 'deployed':
    case 'complete':
    case 'live':
      return `STATE-FIDELITY RULE — the work is complete and live. You may accurately state that it is done and live/deployed.`;
    case 'in review':
      return `CRITICAL STATE-FIDELITY RULE — this ticket is in internal QA, not a client-facing milestone. Do NOT tell the client the work is done, live, or ready. Keep to forward-looking framing only.`;
    default:
      return `STATE-FIDELITY RULE — there is no confirmed completion signal for this reply. Do NOT assert that work is complete, live, or deployed unless the message context explicitly and unambiguously establishes it. When in doubt, use in-progress framing.`;
  }
}

async function generateDraftBody(
  originalEmailBody: string,
  taskName: string,
  taskComments: string[],
  toEmail: string,
  toName: string,
  meetingStart?: string,
  meetingZoomUrl?: string,
  isReceiptAck?: boolean,
  hasTicket?: boolean,
  meetingAlreadyScheduled?: string,
  suggestedMode?: string,
  brandId?: string,
  meetingRescheduleContext?: DraftInput['meetingRescheduleContext'],
  priorThreadTurns?: PriorThreadTurn[],
  ticketStatusAtCallTime?: string,
  offerTimesContext?: DraftInput['offerTimesContext'],
  isDirectRelease?: boolean,
  meetingLabel = meetingService.label,
  meetingHandledSeparately = false,
  workHandledSeparately = false,
): Promise<string> {
  const [cfg, voiceMarkdown, narrativeMarkdown, persona, fewShotExamples] = await Promise.all([
    getConfig(),
    loadVoiceSkill(`${op.slug}_professional`),
    loadNarrativeSkill(`${op.slug}_professional`),
    getPersonaDoc(admin.firestore(), toEmail).catch(() => null),
    brandId
      ? fetchFewShotExamples(brandId, buildQueryEmbedText(taskName, originalEmailBody), 3)
      : Promise.resolve([]),
  ]);

  const firstName = _firstName(toName);

  const effectiveTicketStatus = isReceiptAck ? 'receipt_ack' : (ticketStatusAtCallTime ?? 'unknown');
  // For the judge and the record only: an email about no ticket's work has no status to be unknown. The writer's prompt is the same.
  const judgedTicketStatus    = !isReceiptAck && ticketStatusAtCallTime === undefined && !hasTicket ? 'none' : effectiveTicketStatus;
  const effectiveMode         = deriveEffectiveMode(effectiveTicketStatus, suggestedMode, isDirectRelease);
  const unfinished           = UNFINISHED[effectiveTicketStatus.toLowerCase()];
  const stateFidelityRule     = _buildStateFidelityRule(effectiveTicketStatus, isDirectRelease);

  logger.info('draft-generator: skill status', {
    voiceLoaded:       !!voiceMarkdown,
    narrativeLoaded:   !!narrativeMarkdown,
    personaLoaded:     !!persona,
    personaConfidence: persona?.confidence ?? 'none',
    fewShotCount:      fewShotExamples.length,
    firstName,
  });

  const lensName = effectiveMode ? MODE_TO_LENS[effectiveMode] : undefined;
  const lensHint = voiceMarkdown && lensName
    ? `\nFor this reply, pay particular attention to the **${lensName}** lens in the Voice Guide.`
    : '';

  const styleSection = voiceMarkdown
    ? `## Voice Guide — follow precisely\n${voiceMarkdown}${lensHint}\nThe Voice Guide owns the greeting (Opening patterns), body style, and sign-off (Closing patterns) entirely. Do not invent greetings or closers outside the patterns listed.`
    : `Tone: ${_toneGuide(cfg.writingTone ?? 5)}.\nLength: ${_brevityGuide(cfg.writingBrevity ?? 5)}.`;

  const narrativeSection = narrativeMarkdown
    ? `\n\n## Professional Context — know this about ${op.name}'s work\n${narrativeMarkdown}`
    : '';

  const personaSection = (persona && persona.confidence !== 'low')
    ? `\n\n${_buildPersonaSection(persona)}`
    : '';

  const fewShotSection = fewShotExamples.length
    ? `\n\n${buildFewShotSection(fewShotExamples)}`
    : '';

  const priorThreadSection = (priorThreadTurns && priorThreadTurns.length && !meetingRescheduleContext)
    ? `\n\n## Prior turns in this Gmail thread\n\nBefore writing this reply, read what has already been said. DO NOT repeat content from any RUPERT turn — that would be a duplicate send. If a ${op.label} turn appears, ${op.name} has already engaged manually; write a reply that BUILDS on ${op.his} handling rather than starting from scratch.\n\n${formatPriorThreadContext(priorThreadTurns)}`
    : '';

  const systemPrompt = `CURRENT DATE & TIME: ${fmtNow()}

You are Rupert, writing on behalf of ${op.fullName} at ${org.name} — ${org.draftDescription}.

CRITICAL IDENTITY RULE — emails are sent FROM ${op.name}. ${op.name} signs every email. Your name "Rupert" must NEVER appear in the email output: not in the body, not in the sign-off, not anywhere visible to the recipient. The sign-off MUST resolve to "${op.name}" (or the Voice Guide's Closing pattern, which already uses ${op.name}'s identity — never substitute your own name into a {FirstName} or {Name} placeholder). If you are ever uncertain about the sign-off, default to "Best,\\n${op.name}". Identity-leak in user-facing email output is a P0 failure mode.

${stateFidelityRule}

${styleSection}${narrativeSection}${personaSection}${fewShotSection}${priorThreadSection}
No filler phrases ("hope this finds you well", "please don't hesitate", "as per your request"), no markdown, plain text only.`;

  const legacyGreet  = (cfg.salutation ?? 'Hi') + ` ${firstName},`;
  const legacySignOff = cfg.signOff ?? `Best,\n${op.name}`;

  const greetLine = voiceMarkdown
    ? `- Greeting: use the most common Opening pattern from the Voice Guide, with the recipient's first name ${firstName} in place of {FirstName} (use the name exactly, with no surrounding quotation marks)`
    : `- First line: ${legacyGreet}`;

  const closeLine = voiceMarkdown
    ? `- Sign-off: use an appropriate Closing pattern from the Voice Guide`
    : `- Sign-off lines: ${legacySignOff}`;

  let userPrompt: string;

  if (offerTimesContext) {
    userPrompt = `Write a brief email reply offering the recipient a few open times and asking THEM to send a calendar invite for whichever works.

Rules:
${greetLine}
- Body: 2-3 sentences
- Offer the specific times below inline in a sentence (e.g. "I could do X, Y, or Z")
- Ask them to send an invite for whichever suits them and you'll confirm it
- Do NOT say you (${op.name}) will send the invite — they send it
- Do NOT claim anything is scheduled or booked yet
- Do NOT include any ${meetingLabel} link, dial-in, or video URL
${closeLine}
- No filler, no markdown, plain text only

---
Open times to offer:
${offerTimesContext.slotLabels.map(s => `- ${s}`).join('\n')}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;

  } else if (meetingRescheduleContext) {
    const meetingTimeStr  = _fmtMeetingTime(meetingRescheduleContext.meetingStart);
    const conflictTimeStr = _fmtMeetingTime(meetingRescheduleContext.conflictStart);
    const reasonLine      = meetingRescheduleContext.reasonHint
      ? `\n${op.name}'s note on the reason: ${meetingRescheduleContext.reasonHint}`
      : '';

    userPrompt = `Write a brief email asking the recipient to reschedule a meeting they organized.

Rules:
${greetLine}
- Body: 2-3 sentences
- Lead with the ask, not an apology — ${op.name} doesn't grovel
- Mention the conflict honestly but briefly (no over-explaining)
- Do NOT propose specific alternative times — let the organizer pick
- Do NOT include "if not, no worries" or other softening filler
- Do NOT include any ${meetingLabel} link, dial-in, or video URL
${closeLine}
- No filler, no markdown, plain text only

---
Meeting to reschedule: "${meetingRescheduleContext.meetingTitle}" — currently ${meetingTimeStr}
Conflicts with: "${meetingRescheduleContext.conflictTitle}" at ${conflictTimeStr}${reasonLine}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;

  } else if (isReceiptAck) {
    userPrompt = `Write a brief email reply letting the client know their request has been logged.

Rules:
${greetLine}
- Body: 1-2 sentences — lead with what will happen, not an acknowledgment
- Do NOT start the body with "Got it", "Received", "Noted", or "I wanted to" — jump straight to the action
${closeLine}
- No filler, no markdown, plain text only

---
Client's request:
${originalEmailBody.slice(0, 800)}${originalEmailBody.length > 800 ? '\n[...]' : ''}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;

  } else if (meetingStart && hasTicket) {
    const meetingTime = _fmtMeetingTime(meetingStart);
    const zoomLine    = meetingZoomUrl
      ? `\n${meetingLabel} link: ${meetingZoomUrl}`
      : `\n(No ${meetingLabel} link — do NOT include any video call URL or placeholder in this email)`;

    userPrompt = `Write a brief email reply confirming both a work ticket AND a scheduled meeting.

Rules:
${greetLine}
- Body: 3-4 sentences
- Sentence 1: confirm the work request has been logged and you'll follow up when complete
- Sentences 2-3: confirm the meeting at ${meetingTime}; include join details if ${meetingLabel} link provided
- Do NOT reference the originally-requested time — only state the confirmed time
- Do NOT say "unfortunately" or suggest the time was changed
- Attendee names: only mention people explicitly named in the original email
${closeLine}
- No filler, no markdown, plain text only

---
Original client email:
${originalEmailBody.slice(0, 1500)}${originalEmailBody.length > 1500 ? '\n[...]' : ''}

Confirmed meeting: ${meetingTime}${zoomLine}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;

  } else if (meetingStart) {
    const meetingTime = _fmtMeetingTime(meetingStart);
    const zoomLine    = meetingZoomUrl
      ? `\n${meetingLabel} link: ${meetingZoomUrl}`
      : `\n(No ${meetingLabel} link — do NOT include any video call URL or placeholder in this email)`;

    userPrompt = `Write a brief email reply confirming the scheduled meeting.

Rules:
${greetLine}
- Body: 2-3 sentences
- Confirm the meeting at ${meetingTime}; include join details if ${meetingLabel} link provided${workHandledSeparately ? '\n- The client also asked for work. Other emails handle that: write ONLY about the meeting, and do NOT mention the work or its progress' : ''}
- Do NOT reference the originally-requested time — only state the confirmed time
- Do NOT say "unfortunately" or suggest the time was changed
- Attendee names: only mention people explicitly named in the original email
${closeLine}
- No filler, no markdown, plain text only

---
Original client email:
${originalEmailBody.slice(0, 1500)}${originalEmailBody.length > 1500 ? '\n[...]' : ''}

Confirmed meeting: ${meetingTime}${zoomLine}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;

  } else {
    const commentsSection = taskComments.length > 0
      ? `\n\nWork notes:\n${taskComments.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
      : '';

    const meetingCloseLine = meetingAlreadyScheduled
      ? `- A meeting is already confirmed — do NOT say "I'll send an invite". Close the body with one warm line referencing it, e.g. "Talk to you on ${_fmtMeetingWeekday(meetingAlreadyScheduled)}."`
      : meetingHandledSeparately
        ? '- The client also asked to meet or talk. Other emails handle that, and it may already have happened: write ONLY about the work. Do NOT mention the meeting, call or visit, a day or time for it, who it is with, or checking a calendar'
        : '';

    userPrompt = `Write a brief email reply letting the client know ${unfinished ? unfinished.news : 'their work is done and ready to review'}.

Rules:
${greetLine}
- Body: 2-4 sentences — lead with ${unfinished ? `${unfinished.lead}, not an acknowledgment\n- Do NOT ask them to review anything, and do NOT give a finish date unless the work notes state one` : 'what was done, not an acknowledgment'}
${meetingCloseLine}
${closeLine}
- No filler, no markdown, plain text only

---
Original request (context only):
${originalEmailBody.slice(0, 2000)}${originalEmailBody.length > 2000 ? '\n[...]' : ''}

${unfinished?.heading ?? 'Work completed'}: ${taskName}${commentsSection}
---

Email body (NO "Subject:" line, NO headers — just the body that goes below the subject line in Gmail):`;
  }

  const response = await swarmLLM({
    intent:    'draft-voice',
    surfaceId: 'pm.draft-voice-v1',
    system:    systemPrompt,
    user:      userPrompt,
    model:     anthropicModelToCanonical(cfg.draftModel),
    pinModel:  true,
    maxTokens: voiceMarkdown ? 1024 : 512,
    substrate: {
      'draft.suggested_mode':     suggestedMode ?? 'unspecified',
      'draft.effective_mode':     effectiveMode,
      'voice.id':                 voiceMarkdown ? `${op.slug}_professional` : 'none',
      'persona.confidence':       persona?.confidence ?? 'none',
      'few_shot.count':           fewShotExamples.length,
      'draft.brand':              brandId ?? 'none',
      'draft.has_meeting':        meetingStart ? 'true' : 'false',
      'draft.is_reschedule':      meetingRescheduleContext ? 'true' : 'false',
      'draft.is_offer':           offerTimesContext ? 'true' : 'false',
      'draft.is_receipt_ack':     isReceiptAck ? 'true' : 'false',
      [`cohort.${DIRECT_RELEASE_TAG}`]:               isDirectRelease ? 'true' : 'false',
      'draft.ticket_status_at_call_time': judgedTicketStatus,
      'prior_thread_turns_included': String(priorThreadTurns?.length ?? 0),
      'classification_model_anthropic': cfg.draftModel,
      'prompt_versions.draft_voice':
        createHash('sha1').update(systemPrompt + userPrompt).digest('hex'),
      'voice.extraction_version':
        voiceMarkdown ? createHash('sha1').update(voiceMarkdown).digest('hex').slice(0, 8) : 'none',
      'persona.extraction_version':
        persona ? createHash('sha1').update(JSON.stringify(persona)).digest('hex').slice(0, 8) : 'none',
      'few_shot.embedding_version':
        fewShotExamples.length
          ? createHash('sha1').update(fewShotExamples.map(e => e.sentBody).join('\n---\n')).digest('hex').slice(0, 8)
          : 'none',
    },
  });

  const text = response.content.find(b => b.type === 'text');
  if (text && 'text' in text) return greetingOnItsOwnLine(_sanitizeDraftBody(text.text), firstName);

  const fb = voiceMarkdown ? `Hey ${firstName}—` : legacyGreet;
  const fo = voiceMarkdown ? 'Talk soon!' : legacySignOff;
  if (isReceiptAck)              return `${fb}\n\nLogged it — I'll be in touch once it's done.\n\n${fo}`;
  if (meetingStart && hasTicket) return `${fb}\n\nLogged your request. Meeting confirmed for ${_fmtMeetingTime(meetingStart)}.\n\n${fo}`;
  if (meetingStart)              return `${fb}\n\nMeeting confirmed for ${_fmtMeetingTime(meetingStart)}. Looking forward to it.\n\n${fo}`;
  if (unfinished)                return `${fb}\n\n${unfinished.fallback}\n\n${fo}`;
  return `${fb}\n\nWork is done — take a look and let us know.\n\n${fo}`;
}

function _ordinalSuffix(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return 'th';
  switch (n % 10) { case 1: return 'st'; case 2: return 'nd'; case 3: return 'rd'; default: return 'th'; }
}

function _fallbackOutboundSubject(meetingTitle: string, meetingStartIso: string): string {
  try {
    const d = new Date(meetingStartIso);
    const month = d.toLocaleString('en-US', { timeZone: zone, month: 'long' });
    const day   = parseInt(d.toLocaleString('en-US', { timeZone: zone, day: 'numeric' }), 10);
    return `${meetingTitle} on ${month} ${day}${_ordinalSuffix(day)}`;
  } catch {
    return meetingTitle;
  }
}

async function generateDraftSubject(
  meetingTitle:    string,
  meetingStartIso: string,
  toEmail:         string,
  toName:          string,
  brandId?:        string,
): Promise<string> {
  void brandId;
  const [cfg, voiceMarkdown, narrativeMarkdown, persona] = await Promise.all([
    getConfig(),
    loadVoiceSkill(`${op.slug}_professional`),
    loadNarrativeSkill(`${op.slug}_professional`),
    getPersonaDoc(admin.firestore(), toEmail).catch(() => null),
  ]);

  const firstName = _firstName(toName);

  const styleSection = voiceMarkdown
    ? `## Voice Guide — follow precisely\n${voiceMarkdown}\nThe Voice Guide governs tone, brevity, and word choice for the subject as much as the body.`
    : `Tone: ${_toneGuide(cfg.writingTone ?? 5)}.`;

  const narrativeSection = narrativeMarkdown
    ? `\n\n## Professional Context — know this about ${op.name}'s work\n${narrativeMarkdown}`
    : '';

  const personaSection = (persona && persona.confidence !== 'low')
    ? `\n\n${_buildPersonaSection(persona)}`
    : '';

  const systemPrompt = `CURRENT DATE & TIME: ${fmtNow()}

You are Rupert, writing on behalf of ${op.fullName} at ${org.name} — ${org.draftDescription}.

CRITICAL IDENTITY RULE — emails are sent FROM ${op.name}. Your name "Rupert" must NEVER appear in any output visible to the recipient (including subject lines). Identity-leak is a P0 failure mode.

${styleSection}${narrativeSection}${personaSection}

You are producing ONLY a Gmail subject line — no body, no greeting, no sign-off, no quotes, no markdown, no "Subject:" prefix, no trailing punctuation beyond what feels natural.
Subject style rules:
- Short (4–8 words), declarative, plain text only.
- No clickbait, no "Quick question", no "Touching base", no "Following up".
- No em-dashes or smart quotes — keep to plain ASCII punctuation.
- Reference the meeting concretely so the recipient knows what it's about at a glance.`;

  const userPrompt = `Write the Gmail subject line ONLY for an email to ${firstName} asking them to move a meeting they organized.

Meeting: "${meetingTitle}"
Currently scheduled: ${_fmtMeetingTime(meetingStartIso)}

Output: just the subject line, nothing else.`;

  const response = await swarmLLM({
    intent:    'draft-subject',
    surfaceId: 'pm.draft-subject-v1',
    system:    systemPrompt,
    user:      userPrompt,
    model:     anthropicModelToCanonical(cfg.draftModel),
    pinModel:  true,
    maxTokens: 64,
    substrate: {
      'voice.id':                       voiceMarkdown ? `${op.slug}_professional` : 'none',
      'classification_model_anthropic': cfg.draftModel,
    },
  });

  const text = response.content.find(b => b.type === 'text');
  if (!text || !('text' in text)) throw new Error('subject generation returned no text');

  let subject = text.text.split(/\r?\n/)[0].trim();
  subject = subject.replace(/^subject:\s*/i, '').trim();
  subject = subject.replace(/^["'`]+|["'`]+$/g, '').trim();
  subject = subject.replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  if (!subject || subject.length > 120) throw new Error(`subject invalid length: ${subject.length}`);
  return subject;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The model sometimes runs the greeting into the first sentence: "Hey Dana- The page is live". */
export function greetingOnItsOwnLine(body: string, firstName: string): string {
  const greeting = body.split('\n', 1)[0].match(/^(?:hi|hey|hello|dear|good \w+) /i);
  const end = greeting ? greeting[0].length + firstName.length + 1 : 0;
  if (!end || body.slice(greeting![0].length, end - 1) !== firstName || !/[-,]/.test(body[end - 1] ?? '')) return body;
  const rest = body.slice(end);
  // "Hey Jean-Paul-" is one name.
  return /^ *\S/.test(rest) && !/^\w+[-,]/.test(rest) ? `${body.slice(0, end)}\n\n${rest.trimStart()}` : body;
}

function _sanitizeDraftBody(raw: string): string {
  if (!raw) return '';
  let body = raw;

  body = body.replace(/^\s*```(?:\w+)?\s*\n?/, '').replace(/\n?\s*```\s*$/, '');

  body = body.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\r/g, '\n');

  const HEADER_RE = /^\s*(?:Subject|To|From|Cc|Bcc|Reply-To|Email body|Body)\s*:[^\n]*\n+/i;
  while (HEADER_RE.test(body)) body = body.replace(HEADER_RE, '');

  body = body.replace(/^["“'](.*)["”']$/s, '$1');

  body = body.replace(/[–—]/g, '-');

  body = body.replace(/\n{3,}/g, '\n\n');

  return body.trim();
}

function _encodeHeaderValue(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  const b64 = Buffer.from(value, 'utf-8').toString('base64');
  return `=?UTF-8?B?${b64}?=`;
}

async function _fetchThreadingHeaders(
  messageId: string,
): Promise<{ inReplyTo: string; references: string }> {
  try {
    const gmail = getGmailApi();
    const res = await gmail.users.messages.get({
      userId:          'me',
      id:              messageId,
      format:          'metadata',
      metadataHeaders: ['Message-ID', 'References'],
    });
    const headers = res.data.payload?.headers ?? [];
    const get = (name: string): string =>
      headers.find((h: { name?: string | null; value?: string | null }) =>
        h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
    const sourceMsgId = get('Message-ID');
    const sourceRefs  = get('References');
    if (!sourceMsgId) return { inReplyTo: '', references: '' };
    const references = sourceRefs ? `${sourceRefs} ${sourceMsgId}` : sourceMsgId;
    return { inReplyTo: sourceMsgId, references };
  } catch (err: any) {
    logger.warn('Failed to fetch threading headers — reply will be unthreaded', { messageId, err: err?.message });
    return { inReplyTo: '', references: '' };
  }
}

function buildMimeMessage(
  to: string,
  subject: string,
  body: string,
  threading?: { inReplyTo: string; references: string },
): string {
  const paragraphs = body
    .replace(/\r\n/g, '\n')
    .split(/\n\n+/)
    .map(para => para.replace(/\n/g, ' ').replace(/  +/g, ' ').trim())
    .filter(para => para.length > 0);

  const htmlParts: string[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    htmlParts.push(`<div>${escapeHtml(paragraphs[i])}</div>`);
    if (i < paragraphs.length - 1) {
      htmlParts.push('<div><br></div>');
    }
  }
  const htmlBody = htmlParts.join('');

  const headers = [
    `To: ${to}`,
    `Subject: ${_encodeHeaderValue(subject)}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/html; charset=utf-8`,
    `X-Rupert-Author: auto-reply`,
  ];
  if (threading?.inReplyTo)  headers.push(`In-Reply-To: ${threading.inReplyTo}`);
  if (threading?.references) headers.push(`References: ${threading.references}`);
  return [...headers, ``, htmlBody].join('\r\n');
}
