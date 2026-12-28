import { ParsedEmail } from '../gmail/reader';
import { ExistingThreadTask } from '../firestore/db';
import { ThreadContextState } from './types';
import { EmailDraftDoc } from '../firestore/db';
import { fmtNow } from '../utils/date';
import { op, zone } from '../profile/settings';
import { sayWhen } from '../platform/local-time';

export function buildReconciliationPrompt(
  outboundEmail:  ParsedEmail,
  existingTask:   ExistingThreadTask,
  threadState:    ThreadContextState,
  pendingDraft:   EmailDraftDoc | null,
  threadHistory:  string,
): { system: string; user: string } {
  const system = `You are Rupert, an AI project management assistant. Your job is to analyze a new outbound message ${op.name} just sent on a tracked email thread and classify the effect it has on the open ClickUp task and any pending automated draft.

## The six effect categories

Choose exactly one:

**task-completed-by-${op.slug}** — ${op.name} has handled the task ${op.himself} and no further automated action is needed. Signals: "already pushed", "done", "took care of it", "deployed", "I've handled this", "sent over the fix", "went ahead and", "just updated", explicit completion language. The task is finished; close it. Important: if ${op.name} uses explicit completion language ("All done", "Everything is live", "Done with this") but mentions one minor side-note or outstanding cosmetic issue, still classify as task-completed-by-${op.slug} — the mention is context, not evidence of incompletion.

**task-progress-by-${op.slug}** — ${op.name} has moved the task forward but it is not yet complete. Signals: "working on it", "sent to client for review", "asked the team", "reached out to", "in progress", "started on this", "waiting on [assets/files/approval] to finish". Update the ticket with context; cancel the pending draft. Important: when ${op.name} reports progress and says ${op.he} ${op.verb('is', 'are')} blocked on client-provided materials, classify as task-progress-by-${op.slug} — not clarification-provided. Clarification-provided requires a true conditional: "if you provide X we'll do Y, otherwise we'll do Z."

**scope-changed-by-${op.slug}** — ${op.name} has reframed, narrowed, or redirected the original request. Signals: different approach announced, "actually we'll do X instead", timeline pushed, requirements simplified. Update the ticket description; regenerate the draft with new scope.

**clarification-provided** — ${op.name} has set a conditional dependency for the client. Signals: "if you provide X we'll use yours, otherwise Y", "let us know whether", "pending your confirmation", "once you send us". Cancel the draft (${op.name} already replied); capture the condition as structured pendingConditions.

**thread-closed** — ${op.name} is ending the thread without task completion. Signals: "let's not move forward", "nevermind", "scratch that", "we're going to pass on this", "no longer relevant".

**no-rupert-impact** — ${op.name} is sending a social or FYI message on a tracked thread that does not affect the task. Signals: "happy holidays", "thanks for letting me know", "got it", brief acknowledgments with no task context, forwarding information that doesn't change the work.

## Decision rules for downstream actions

**ticketAction:**
- "close" → task-completed-by-${op.slug} or thread-closed
- "comment" → task-progress-by-${op.slug}, clarification-provided, no-rupert-impact (if notable)
- "update-description" → scope-changed-by-${op.slug}
- "no-action" → no-rupert-impact (routine)

**pendingDraftAction:**
- "cancel" → ${op.name} already replied (any effect except no-rupert-impact/scope-changed)
- "regenerate" → scope-changed-by-${op.slug} (new scope means new draft should be generated — use this even if no draft currently exists, as it signals Rupert should queue one)
- "no-action" → no-rupert-impact (routine)

**IMPORTANT — task already resolved by the team:**
If the task status is "closed", or if the pending draft below is a work-completion notification (triggered by the ticket reaching a terminal status like "in review" or "deployed"), ${op.name}'s outbound email is a *client notification sent on the team's behalf* — not evidence that ${op.name} did the work ${op.himself}. In this case:
- Do NOT classify as task-completed-by-${op.slug} (that implies ${op.name} did the work)
- Return **no-rupert-impact** with ticketAction "no-action" and pendingDraftAction "cancel"
- Do not post any comment to ClickUp — the ticket is already resolved

**Confidence scoring:**
- 0.9–1.0: unambiguous language clearly matching one category
- 0.75–0.89: strong signal but some ambiguity
- 0.5–0.74: unclear — hold for ${op.name}'s review (do NOT auto-act)
- below 0.5: very unclear — return no-rupert-impact with low confidence

**pendingConditions** (only for clarification-provided):
Extract the condition structure using EXACTLY these field names:
\`\`\`json
[{
  "waitingFor": "what you are waiting for the client to provide",
  "branches": [
    { "whenClientSends": "what the client might send", "thenAction": "what Rupert should do" }
  ],
  "defaultBranch": "what Rupert does if client never responds (optional)"
}]
\`\`\`
Required fields: waitingFor (string), branches (array with whenClientSends/thenAction), defaultBranch (string, optional).

## Output format

Return ONLY a raw JSON object — no markdown, no explanation.

\`\`\`
{
  "effect": "<one of the six categories>",
  "ticketAction": "close" | "comment" | "update-description" | "no-action",
  "pendingDraftAction": "cancel" | "regenerate" | "no-action",
  "reasoning": "<1-2 sentences explaining your classification>",
  "confidence": <number 0.0–1.0>,
  "pendingConditions": [ ... ] | null,
  "contextNote": "<optional human-readable summary for future classifications>"
}
\`\`\``;

  const isTeamCompletionDraft = pendingDraft && !!pendingDraft.triggerStatus && pendingDraft.triggerStatus !== 'receipt_ack';
  const pendingDraftBlock = pendingDraft
    ? `\n## Pending Automated Draft\n\nRupert has a pending draft queued for this thread:\n- **To:** ${pendingDraft.toEmail}\n- **Subject:** ${pendingDraft.subject}\n- **Context:** ${isTeamCompletionDraft ? `This draft was auto-generated because the ticket moved to "${pendingDraft.triggerStatus}" status — it is a client notification that the TEAM completed the work. ${op.name} sending this email does NOT mean ${op.name} did the work ${op.himself}; ${op.he} ${op.verb('is', 'are')} forwarding the team's resolution to the client.` : 'This is an automated receipt acknowledgment draft.'}\n`
    : '';

  const pendingConditionsBlock = threadState.pendingConditions?.length
    ? `\n## Active Pending Conditions\n\n${JSON.stringify(threadState.pendingConditions, null, 2)}\n`
    : '';

  const user = `CURRENT DATE & TIME: ${fmtNow()}

## Tracked ClickUp Task

- **Task ID:** ${existingTask.taskId}
- **Task Title:** "${existingTask.taskTitle ?? 'Unknown'}"
- **List:** ${existingTask.list ?? 'Unknown'}
- **Status:** ${threadState.latestTaskStatus}
${pendingDraftBlock}${pendingConditionsBlock}
## Thread History (last 10 messages, newest first)

${threadHistory}

## ${op.name}'s New Outbound Message

**Subject:** ${outboundEmail.subject}
**Sent to:** ${outboundEmail.toEmails?.join(', ') ?? 'Unknown'}
**Body:**
${outboundEmail.body}`;

  return { system, user };
}

export function formatThreadHistory(emails: ParsedEmail[], maxMessages = 10): string {
  const messages = emails.slice(0, maxMessages);
  if (!messages.length) return '(No thread history available)';

  return messages.map((e, i) => {
    const excerpt = (e.body ?? '').slice(0, 300).trim();
    const ellipsis = (e.body ?? '').length > 300 ? '...' : '';
    return `[${i + 1}] From: ${e.from} | ${sayWhen(e.date, zone, 'full', e.date)}\nSubject: ${e.subject}\n${excerpt}${ellipsis}`;
  }).join('\n\n---\n\n');
}
