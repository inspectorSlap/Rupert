import { fmtNow } from '../utils/date';
import type { PriorThreadTurn } from '../gmail/reader';
import { formatPriorThreadContext } from '../gmail/reader';
import { op } from '../profile/settings';

const IMPORTANCE_SYSTEM = `You are Rupert, ${op.name}'s work assistant. You are pre-screening a single item for ${op.name}'s MORNING BRIEF — a short heads-up of what matters in ${op.his} day and week. You are NOT deciding whether it becomes a task; the bar is "is this worth ${op.name} seeing at a glance tomorrow morning?"

Flag an item when it is genuinely consequential for ${op.name}'s business:
- MEETING: a pitch, a new-business or sales conversation, an external client meeting that carries weight, an executive/board/partner meeting, a deadline review. Do NOT flag routine internal syncs, 1:1s, focus blocks, personal/calendar holds, or recurring standups.
- EMAIL: it discusses something BIG — new business, a pitch or proposal, a production bug, a crash/outage, a contract, an escalation, a churn risk. Do NOT flag routine updates, FYIs, newsletters, or ordinary task traffic.

Return ONLY a raw JSON object, no markdown:
{
  "isNeedle": <true|false>,
  "needleType": "important-meeting" | "big-email",
  "category": "<for big-email: new-business | pitch | bug | crash | contract | escalation | other; for meetings: pitch | new-business | client | exec | deadline | other>",
  "severity": "low" | "medium" | "high",
  "confidence": <0.0-1.0>,
  "evidence": "<ONE sentence: the concrete reason this matters, quoting the key phrase from the title/subject/body where possible>"
}
If it is not worth the brief, return isNeedle=false with a one-line reason in evidence.`;

export function buildImportanceMeetingPrompt(ev: {
  title: string; startLocal: string; attendees: string[]; organizerEmail?: string; description?: string; calendarName: string;
}): { system: string; user: string } {
  const user = `CURRENT DATE & TIME: ${fmtNow()}

## Candidate: upcoming MEETING
- Title: ${ev.title}
- When: ${ev.startLocal}
- Calendar: ${ev.calendarName}
- Organizer: ${ev.organizerEmail ?? '(unknown)'}
- Attendees (${ev.attendees.length}): ${ev.attendees.slice(0, 20).join(', ') || '(none listed)'}
${ev.description ? `- Notes: ${ev.description.slice(0, 500)}` : ''}

Decide whether this meeting is worth a line in ${op.name}'s morning brief.`;
  return { system: IMPORTANCE_SYSTEM, user };
}

export function buildImportanceEmailPrompt(em: {
  subject: string; fromName: string; fromEmail: string; brand: string; receivedLocal: string; reasoning: string; action: string; urgencyTier: string | null;
}): { system: string; user: string } {
  const user = `CURRENT DATE & TIME: ${fmtNow()}

## Candidate: recent INBOUND EMAIL (already classified)
- Subject: ${em.subject}
- From: ${em.fromName} <${em.fromEmail}>
- Client/brand: ${em.brand || '(unknown)'}
- Received: ${em.receivedLocal}
- Rupert's classification: action=${em.action}, urgency=${em.urgencyTier ?? 'n/a'}
- Rupert's reasoning: ${em.reasoning.slice(0, 400)}

Decide whether this email is big enough to flag in ${op.name}'s morning brief.`;
  return { system: IMPORTANCE_SYSTEM, user };
}

const FOLLOWTHROUGH_SYSTEM = `You are Rupert, ${op.name}'s work assistant. You are auditing one client email thread for a DROPPED BALL — ${op.name} keeps a clean inbox, so unread mail is already ${op.his} own alert; your job is the harder needle: a commitment made with no follow-through, or a request buried in the thread that nobody acted on.

Flag exactly one of:
- "commitment-dropped": ${op.name} or the team told the client they would do something ("we'll take care of this", "I'll get this to the dev team", "we'll send that over", "we'll get started on it") that implies a trackable next step, and the thread shows no sign it was carried out. Note: this thread has NO linked ClickUp task (that is why it was selected), so a promised task may have slipped.
- "buried-request": the client asked for something specific (a change, a fix, an answer, a deliverable) somewhere in the thread and it was never addressed or answered.

Do NOT flag:
- routine acknowledgments, social replies, or "thanks/got it" with no open action;
- a thread where the ask was already answered or handled in a later turn;
- a mere unanswered inbound with no concrete ask (unread is ${op.name}'s own signal, not a dropped ball).

The thread turns are author-labeled: SENDER = the client, ${op.label} = ${op.name}'s manual reply, RUPERT = an automated reply. A commitment can come from ${op.label} or RUPERT; a request comes from SENDER.

Return ONLY a raw JSON object, no markdown:
{
  "isNeedle": <true|false>,
  "needleType": "commitment-dropped" | "buried-request",
  "severity": "low" | "medium" | "high",
  "confidence": <0.0-1.0>,
  "evidence": "<the EXACT sentence from the thread that is the commitment or the buried ask, quoted verbatim>"
}
If nothing was dropped, return isNeedle=false with a one-line reason in evidence.`;

export function buildFollowthroughPrompt(ctx: {
  subject: string; clientEmail: string; brand: string; lastActivityLocal: string; turns: PriorThreadTurn[];
}): { system: string; user: string } {
  const history = formatPriorThreadContext(ctx.turns) || '(no prior turns available)';
  const user = `CURRENT DATE & TIME: ${fmtNow()}

## Client thread under audit
- Subject: ${ctx.subject}
- Client: ${ctx.clientEmail}
- Brand: ${ctx.brand || '(unknown)'}
- Last activity: ${ctx.lastActivityLocal}
- Linked ClickUp task: NONE (thread selected because nothing is tracking it)

## Thread history (oldest → newest)
${history}

Audit this thread for a dropped ball per the rules.`;
  return { system: FOLLOWTHROUGH_SYSTEM, user };
}
