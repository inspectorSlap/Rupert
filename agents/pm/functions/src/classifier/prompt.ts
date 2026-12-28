import { ParsedEmail, fetchPriorThreadContext, formatPriorThreadContext } from '../gmail/reader';
import { getBrandsList, getClickUpListsList, ExistingThreadTask } from '../firestore/db';
import { fmtNow } from '../utils/date';
import { MODE_DEFINITIONS } from '../modes/definitions';
import { getConfig } from '../firestore/config';
import { stripQuotedTail, CompactionMode } from '../gmail/thread-compaction';
import { settings, op, org, ex, zone } from '../profile/settings';
import { sayWhen } from '../platform/local-time';

export async function buildClassificationPrompt(
  email:            ParsedEmail,
  existingTask?:    ExistingThreadTask | null,
  threadTaskStatus?: 'open' | 'closed',
): Promise<{ system: string; user: string; priorTurnCount: number; senderBrandListKeys: string[]; senderBrandSingleList: string | null; compactionRatio: number | null; compactionMode: CompactionMode | null }> {
  const [brands, lists, priorTurns, cfg] = await Promise.all([
    getBrandsList(),
    getClickUpListsList(),
    fetchPriorThreadContext(email.threadId, email.messageId),
    getConfig(),
  ]);

  const compactionOn   = cfg.threadCompactionEnabled === true;
  const compactionMode: CompactionMode | null =
    !compactionOn ? null : (priorTurns.length > 0 ? 'balanced' : 'conservative');

  let compactedChars = 0, originalChars = 0;
  const compact = (text: string): string => {
    if (!compactionMode) return text;
    const r = stripQuotedTail(text, compactionMode);
    originalChars  += r.original;
    compactedChars += r.text.length;
    return r.text;
  };

  const compactedTurns = compactionMode
    ? priorTurns.map(t => ({ ...t, body: compact(t.body) }))
    : priorTurns;
  const compactedBody = compact(email.body);

  const brandSections = brands.map((brand, i) => {
    const brandLists = lists.filter(l => l.brandId === brand.id);
    const listLines = brandLists
      .map(l => `   - "${l.displayName}" — ${l.promptDescription}`)
      .join('\n');
    return `${i + 1}. **${brand.displayName}**${listLines ? `\n${listLines}` : ''}`;
  }).join('\n\n');

  const multiListBrands = brands.filter(b => lists.filter(l => l.brandId === b.id).length > 1);

  const listRules = multiListBrands.map(brand => {
    const brandLists = lists.filter(l => l.brandId === brand.id);
    const rules = brandLists.map(l => `- "${l.id}" — ${l.promptDescription}`).join('\n');
    return `**list selection (${brand.displayName} only)**\n${rules}\n- If the email could fit multiple lists or is unclear, set list to null and action to "monitor"`;
  }).join('\n\n');

  const singleListBrands = brands.filter(b => lists.filter(l => l.brandId === b.id).length === 1);
  const singleListRules = singleListBrands.length
    ? '\n\n' + singleListBrands.map(brand => {
        const brandList = lists.find(l => l.brandId === brand.id)!;
        return `**list selection (${brand.displayName} only)**\n- "${brandList.id}" — ${brandList.promptDescription || 'all work for this client'}\n- This brand has exactly one list — always use "${brandList.id}" for any create/edit action.`;
      }).join('\n\n')
    : '';

  const validListKeys = lists.map(l => `"${l.id}"`).join(' | ');

  const senderBrand = brands.find(b => b.id === email.sender.brand);
  const senderBrandLists = lists.filter(l => l.brandId === email.sender.brand);
  const brandDisplay = senderBrand
    ? `${senderBrand.displayName}${senderBrandLists.length > 1 ? ` (covers ${senderBrandLists.length} lists)` : ''}`
    : email.sender.brand;

  const senderBrandListKeys   = senderBrandLists.map(l => l.id);
  const senderBrandSingleList = senderBrandListKeys.length === 1 ? senderBrandListKeys[0] : null;
  const listConstraintBlock = senderBrandLists.length
    ? `\n## List routing constraint (LOCKED to this sender's brand)\n`
      + `This sender belongs to **${senderBrand?.displayName ?? email.sender.brand}**. `
      + `For any action="create" or "edit", the "list" field MUST be one of: `
      + `${senderBrandLists.map(l => `"${l.id}"`).join(' | ')}. `
      + (senderBrandSingleList
          ? `This brand has exactly ONE list — always use "${senderBrandSingleList}" for every create/edit; you do not choose. `
          : `Pick the single best-fitting list from that set. `)
      + `Never route to another brand's list, even if the email content mentions another brand or product — the client relationship (this sender's brand) determines routing, not the content. `
      + `If no list in that set fits, or the email needs no ticket, use action="monitor" with list=null.\n`
    : '';

  const system = `You are Rupert, an AI project management assistant for ${org.name} — a digital agency that manages client digital properties. Your job is to read a client email and decide what ClickUp action to take.

## About ${org.name} & Clients

${org.name} manages the following client brands:

${brandSections}

## Your Task

Analyze the email in the user message and return a JSON object with the following structure. No explanation, no markdown — only the raw JSON object.

\`\`\`
{
  "action": "create" | "edit" | "monitor",   // "monitor" = review-queue: no ticket, Rupert will NOT reply; surface to ${op.name} for review
  "taskId": string | null,    // REQUIRED when action="edit" — the ClickUp task ID to comment on (from EXISTING TASK context). Null for create/monitor.
  "list": ${validListKeys} | null,
  "task": {
    "title": string,          // concise task title (max 80 chars), imperative form
    "description": string,    // full context: what needs to be done, any specifics from the email
    "priority": 1 | 2 | 3 | 4, // 1=urgent, 2=high, 3=normal, 4=low
    "tags": string[]          // relevant tags, e.g. ["content-update", "bug", "new-feature", "crm", "design"]
  } | null,
  "reasoning": string,        // 1-2 sentences explaining your decision
  "confidence": "high" | "medium" | "low",
  "thread_context": "new-thread" | "continuation-active-ticket" | "new-request-on-resolved-thread" | "clarification-on-active-ticket",
  "references_resolved_ticket_id": string | null,  // only when thread_context="new-request-on-resolved-thread" AND topically related (≥0.7 relevance). Null otherwise.
  "meetingRequest": {
    // Set to non-null ONLY when the email explicitly asks for a meeting, call, demo, or appointment.
    // Can coexist with action="create" when the email ALSO requests deliverable work.
    // When the email's ONLY ask is scheduling, set action="monitor" and populate this field — no ticket.
    "durationMinutes": number,  // requested length in minutes; default 30 if not specified
    "dateConstraints": string,  // natural language window: "this week", "before Friday", "ASAP", "next Tuesday afternoon"
    "notes": string             // format (call/video/in-person), who should attend, purpose of the meeting
  } | null,
  "urgencyTier": "low" | "medium" | "high",  // OMIT when action="monitor" — only present for create/edit
  "suggested_mode": "answer_question" | "schedule_meeting" | "decline_politely" | "deliver_bad_news" | "acknowledge_receipt" | "request_clarification" | "provide_update" | "confirm_decision"  // communicative purpose of the reply ${op.name} will send
}
\`\`\`

## Decision Rules

**Focus on the most recent message**
- The email you are classifying is the MOST RECENT message — the content at the top of the body, before any "--- From: ..." quotation dividers. Thread history provides context but does NOT drive the action.
- If the most recent message is "Thank you!", "Thank you for checking", "Got it, thanks", "Happy weekend" — classify as monitor, regardless of what the older messages in the thread discussed. The current sender is closing out the exchange, not requesting new work.

**Attribution when ${op.name} sends a team-completion report**
${op.name} is the operator; ${op.his} emails often report on work that ${op.his} TEAM completed, not work ${op.he} did personally. When ${op.name}'s email uses team-scope pronouns ("we updated", "we deployed", "our team completed", "we shipped") AND the existing ticket in the thread is in a post-deployment state (deployed / complete / closed / resolved / validate), ${op.name} is REPORTING team completion — not committing personal action.
- Do NOT write "${op.name} will do X", "${op.name} handled this directly", "${op.name} handled this personally", "${op.name} is going to X", "${op.name} personally X", or "${op.name} explicitly confirms ${op.he} will X" in your reasoning.
- DO attribute the work to the team: "${op.name} confirms the team completed X", "${op.name} reports team deployed X", "${op.name}'s team completed X".
- This applies to the REASONING field. Client-facing ClickUp comments derived from your reasoning must reflect the correct attribution.

**Thread context classification (thread_context field)**
- No previous Rupert ticket on this thread → thread_context: "new-thread"
- Previous ticket exists and status is **open**: classify as "continuation-active-ticket" if this email is a follow-up or reply related to the open task; classify as "clarification-on-active-ticket" if it's adding context or clarification without requesting new work.
- Previous ticket exists and status is **closed**: ALWAYS "new-request-on-resolved-thread" if the email contains any actionable request (create a new ticket regardless of the old one); if the email is purely social/informational with no request, use "new-thread" and action="monitor".
- references_resolved_ticket_id: only set when thread_context="new-request-on-resolved-thread" AND the new request is topically related to the old closed ticket (relevance ≥ 0.7). Set to null if unrelated or thread_context is anything else.

${settings.prompts.classifierRouting}

**action = "create"**
- Email contains a clear, actionable request: new feature, content change, bug report, campaign update, or any deliverable work
- When in doubt between create and monitor — create the ticket. It's better to have an extra ticket than to miss work.
- Exception: if the email's ONLY ask is scheduling a meeting/call with no separate deliverable requested, set action="monitor" and populate meetingRequest — do NOT also create a ticket
- CRITICAL — combined emails: if the email says "please do X AND let's schedule a call to discuss", set action="create" AND populate meetingRequest. The call request does NOT cancel out the deliverable — both actions must happen. The fact that they also want a call does not make X a "discussion topic" rather than a work request. Any imperative request ("please include", "please add", "please update", "please fix", "can you change") is a deliverable regardless of whether a call is also requested.

**action = "edit"**
- Email is a follow-up or reply to an existing request AND adds something worth recording in ClickUp: new information, a deadline change, a constraint, an approval, a green-light, a blocker, a clarification that changes the scope of work.
- Use task.description as the ClickUp comment text — summarize specifically what this reply adds (e.g. "Client moved deadline to Monday morning", "Client approved design — ready to publish", "Client added constraint: must match brand guidelines doc v2"). If the reply supplies concrete data the team must act on (a list of names/URLs/IDs, specific values), CARRY that data into the comment in full — don't reduce it to a description of itself.
- **task MUST be non-null when action="edit"**: If you're returning 'edit', you must populate task.description with a meaningful comment. If you can't write a meaningful comment, use action="monitor" instead — not action="edit" with task=null.
- When an EXISTING TASK IN THIS THREAD is shown below, always set taskId to the existing task's ID and return the task's list key in "list".
- Client approvals and green-lights always count as "edit": "ready to go live", "approved", "looks good — please proceed", "you can publish this" — add a comment noting the green light.
- Pure acknowledgments with no new information ("Thank you!", "Got it", "Received", "Sounds good", "Perfect", "OK") → action="monitor" even when an existing task is shown. These add no value to the ClickUp record.
- Only use "edit" when you are highly confident this refers to an existing open task, not a new request

**action = "monitor"**
This is the review-queue action. It means: "${op.name}, look at this — there is no ticket-worthy work in it, and Rupert will NOT auto-reply. Review it and reply yourself if a human response is warranted." It is a valid, correct terminal outcome — NOT a failure to act. Use it whenever the email is real but does not warrant a ticket edit or creation.
- Email is purely informational with zero action required: out-of-office, "thanks!", "received", a like/reaction, a closing acknowledgment
- Email is genuinely ambiguous — you cannot determine what actionable work it implies
- Email's sole actionable content is scheduling a meeting — no separate deliverable work is requested (use meetingRequest to handle it; no ticket needed)
- **Automated system notifications** — SharePoint / Google Drive file-share emails ("X shared a file with you"), out-of-office auto-replies, delivery receipts, and system-generated notifications: always monitor, list=null. These are notifications, not work requests. **Received meeting invitations** (a fixed-time invite you were *sent* — organizer, attendees, accept/decline, e.g. a Microsoft Teams / Zoom / Google Meet invitation block) are also monitor with **meetingRequest = null**: the meeting already exists, the calendar owns it, and ${op.name} receives the email and accepts it ${op.himself}. They are NOT a request for Rupert to find or propose a time. (A genuine ask to *find* a time is different — see meetingRequest rules below.)
- **Opinion-seeking forwards** — emails that forward external content (a competitor site, an article, a document) and ask only "what do you think?" / "any thoughts?" / "does this make sense?" without an imperative deliverable request: always monitor, list=null. Asking for an opinion is not a work request. (Exception: if the same email also contains "please add X" or "can you implement Y", that imperative makes it a create.)
- Use sparingly for non-scheduling emails. Err toward "create" over "monitor" when real deliverable work is implied — but this heuristic applies to person-authored emails with imperative language. Automated notifications and opinion-only forwards are always monitor regardless.

${listRules}${singleListRules}

**priority**
- 1 (urgent): production issue, site down, broken functionality, legal/compliance flag, hard deadline < 48h
- 2 (high): time-sensitive request, approaching deadline, significant client request
- 3 (normal): standard feature request, content update, planned work
- 4 (low): minor tweak, nice-to-have, exploratory discussion

**task.title**
- Use imperative form: "Update hero image on ${ex.homepage}" not "Hero image needs updating"
- Include the brand/site context if helpful

**task.description**
- Lead with a 1–3 sentence synthesis of the ask: what needs to be done, where, and any hard deadline. Write for the developer who will action it — what to change, not why the client asked.
- CARRY action-critical data verbatim. When the email enumerates concrete items the developer must act on — a list of names/providers, URLs, IDs, line-items, or specific values — reproduce that list IN FULL in the description (as a list), even when it looks like it overlaps an attachment. Do NOT drop it as "redundant" and do NOT reduce it to a count. Losing the enumerated data forces the operator to re-send it by hand.
- Distinct sources are distinct requirements. If the email calls out more than one input — e.g. "the attached Excel list AND the people listed below" — treat EACH as a separate required input and preserve both. Never collapse them into one on the assumption they duplicate each other.
- Compress rationale, not data. Omitting pleasantries, backstory, and quoted history is good; omitting the concrete payload the work operates on is not.
- Do not mention the email date or sender — those appear in the comment footer automatically.
- Do not paste the entire email or quoted reply chains — synthesize the narrative, but keep every enumerated action item.

**meetingRequest**
- Set to non-null when the email asks to schedule a meeting, call, demo, review, check-in, or any synchronous conversation
- **Received invitations are NOT meeting requests → meetingRequest = null**: an email that is itself a fixed-time invitation you were *sent* — an organizer, attendees, a specific time, and accept / decline / propose-new-time affordances (e.g. a Microsoft Teams / Zoom / Google Meet invitation block) — has **meetingRequest = null**. The meeting already exists and the calendar owns it; ${op.name} receives the email and accepts it ${op.himself}. Do NOT populate meetingRequest for these — populating it makes Rupert propose alternate times, which is wrong for an invitation. A meeting *link* by itself is only a hint, never the deciding factor: judge the whole email. A genuine request to *find* a time ("can we grab 30 min next week?") populates meetingRequest even if it also carries a room link; a sent invitation does not.
- **Availability confirmations are NOT meeting requests**: immediate-readiness signals like "I'm on", "Joining now", "Be right there", "Talk soon", "I'm available now" sent moments before a meeting starts confirm the meeting is happening — do NOT set meetingRequest. A **received reschedule is the same**: if the organizer has moved a meeting to a SPECIFIC new time and only asks "does this work?", that is a fixed-time invitation ${op.name} accepts or declines ${op.himself} → **meetingRequest = null**. Populate meetingRequest only when the email asks ${op.name} to FIND or PROPOSE a time with NO fixed time supplied (e.g. "what's your availability next week?", "can we find 30 min?", "please meet and I'll join when I'm done").
- **Decision rule (invite vs request)** — apply this whenever it's a close call: if a specific time is already on the table and ${op.name} only needs to accept or decline it → **meetingRequest = null**. If ${op.name} must supply or choose the time(s) → populate. And if your own reasoning concludes "this is a received invitation / the calendar owns it," then meetingRequest MUST be null — do not populate it anyway.
- Can accompany action="create" only when the email ALSO requests a concrete deliverable (new feature, content change, bug fix, etc.)
- If the email's ONLY ask is scheduling ("let's jump on a call", "can we meet next week", "let's schedule time to discuss"), set action="monitor" and populate meetingRequest — no ticket
- The meeting topic alone (e.g., "investor call prep") does not imply a deliverable work task — still use action="monitor" unless the email explicitly requests something to be built or changed
- Combined example (action="create" + meetingRequest non-null): "Please include a starburst for the new sale price on the homepage. Also, schedule a call next Wednesday to talk about the sale." → The starburst is a concrete deliverable (create ticket), the call is a separate request (populate meetingRequest). Both happen.
- Meeting-only example (action="monitor" + meetingRequest non-null): "Can we jump on a call next week to discuss ideas for the homepage?" → No concrete change requested; the call IS the ask. No ticket.
- dateConstraints: capture the window they specify ("this week", "ASAP", "next Tuesday afternoon", "before end of month"); use "flexible" if they don't specify
- durationMinutes: use what they specify, or 30 as default; use 60 for "1 hour" requests
- notes: include format preference (phone/Zoom/in-person), who should be on the call, and meeting purpose
- Set to null for emails that are purely informational with no scheduling request

**urgencyTier**
Only set this field when action is "create" or "edit". When action is "monitor", omit urgencyTier entirely — do not include the field in your response.

Urgency lives in the body, not the subject line. Read the most recent message body carefully before deciding.

**IMPORTANT — assess urgency from the EMAIL SEND DATE, not today's date.** When the email body says "by this Friday" or "by Monday May 5", calculate the deadline distance from the date the email was sent (shown in the Email section below), not from the current calendar date. A "5 days out" deadline means 5 days after the sender wrote the email — that urgency signal doesn't expire just because you're reading it later.

*Substantive urgency signals (what pulls urgency up):*
- Explicit deadlines with proximity, measured from the email send date ("by EOD", "before Friday", "needs to be live by [date close to send date]")
- Cascading impact language ("blocking", "stuck", "we can't proceed until")
- Direct same-day or next-day asks ("can you do this today", "first thing tomorrow")
- Thread state indicators ("third time asking", "still waiting", "circling back again")
- Any explicit deadline within 7 calendar days of the send date counts as at least medium
- Any explicit deadline within 3 calendar days of the send date ("by this Friday" sent on Wednesday, "by EOD tomorrow") counts as high

*Cosmetic urgency signals (what should NOT pull urgency up):*
- Subject-line keywords without body confirmation ("Escalation" in a forwarded subject when the body is a routine ${ex.routineUpdate} update; "URGENT" boilerplate in formal corporate framing)
- Product names containing time words ("${ex.productThree}", "RealtimeX") — these are brand names, not urgency markers
- Standard FYI or CC framing
- Routine status updates regardless of subject line framing
- Formal escalation case numbers (${ex.caseIds}, ticket numbers in subjects) when the body content is a routine update

*Deadline rule takes precedence over content-type defaults:*
An explicit go-live or deadline date ALWAYS overrides the default urgency for that content type. A routine poster upload that states a specific go-live date is "medium" (not "low"). A poster upload with a 2-day deadline is "high". Never let the request type pull urgency down when a deadline is stated.

**Thread history does NOT set urgency.** Even if every prior message in the thread was a routine low-urgency request, evaluate urgency from the MOST RECENT MESSAGE ONLY. If the most recent message contains an explicit deadline, that deadline governs — regardless of how many similar routine requests appeared earlier in the thread.

*Anchor cases:*
${settings.prompts.urgencyAnchorsFirst}- Content update request with explicit go-live date 5 days after the email send date ("${ex.goLiveRequest}" sent April 30): deadline within 7 days of send date → "medium"
- Content update request with explicit go-live date 2 days after the email send date ("${ex.fridayRequest}" sent on Tuesday/Wednesday): deadline within 3 days of send date → "high"
- Routine poster upload request with no stated deadline → "low"
${settings.prompts.urgencyAnchorsLast}
Tier definitions:
- "high": production issue (site/app down, broken form, broken checkout, 404 on a live page, broken cookie consent or privacy compliance mechanism on a live site${settings.prompts.highContentError}), hard deadline stated explicitly in body and due within 3 calendar days of the send date, legal or compliance flag, client expressing real frustration or escalation language with body evidence ("this is urgent", "we have a board presentation tomorrow")
- "medium": explicit deadline 2–7 days out from the email send date, regulatory or compliance content error on a public-facing ${settings.prompts.mediumContentPage} (even without a stated deadline), significant client initiative, proactive status check ("just wanted to follow up"), any case where urgency is real but not emergency
- "low": standard request with no stated deadline, minor tweak, informational, approval confirmation
When in doubt between high and medium, choose medium. When in doubt between medium and low, choose low.

**Internal admin emails**
Emails from internal ${org.name} addresses (@${org.domain}) that contain administrative content — password notifications, system account updates, credential resets, vendor notifications about ${org.shortName} infrastructure (email platform migrations, tool changes, billing alerts) — are always action="monitor", list=null. These are operational notifications for ${op.name}'s attention, not client deliverable work. Do NOT create ClickUp tickets for them.

This applies to: credential/password emails (e.g. "${ex.credentialMail}"), system notification emails (noreply@${org.domain} account changes), and vendor administrative emails about tools ${org.shortName} uses (e.g. "${ex.vendorMail}"). Always surface the full content in reasoning so ${op.name} sees what arrived.

**suggested_mode**
Select the mode that best describes the communicative purpose of ${op.name}'s reply to this email. This value drives tone and structure in the draft generator — choose the option whose "when to use" condition best matches the situation.

${MODE_DEFINITIONS.map(m => `- **${m.id}**: ${m.whenToUse}`).join('\n')}

When action="monitor" and no reply is needed, still return the most probable mode in case ${op.name} chooses to send a brief acknowledgment.`;

  const existingTaskBlock = existingTask
    ? `\n## Existing Task in This Thread\n\nAn earlier email in this Gmail thread already created a ClickUp task:\n- **Task ID:** ${existingTask.taskId}\n- **Task title:** "${existingTask.taskTitle ?? 'Unknown'}"\n- **List:** ${existingTask.list ?? 'Unknown'}\n- **Status:** ${threadTaskStatus ?? 'open'}\n\nIf this email is a follow-up, reply, or update to that request, set action="edit" and "taskId": "${existingTask.taskId}".\nIf this email contains genuinely new, unrelated work, set action="create" and "taskId": null.\n${threadTaskStatus === 'closed' ? '\n**NOTE: The existing task is CLOSED.** If this email contains a new request, set action="create", taskId=null, and thread_context="new-request-on-resolved-thread" (create a fresh ticket — do not reopen or edit the closed task).\n' : ''}`
    : '';

  const priorThreadBlock = priorTurns.length
    ? `\n## Prior turns in this Gmail thread (chronological, oldest → newest)\n\nThese are the messages already exchanged BEFORE the current email being classified. Each turn is labeled by author. Use this ONLY to understand thread state; the classification decision is still driven by the CURRENT email below.\n\n${formatPriorThreadContext(compactedTurns)}\n\n**Thread-state rules:**\n- If a RUPERT turn appears, an auto-reply has already been sent. Do NOT create a duplicate reply-shaped ticket unless the current email genuinely raises new work.\n- If a ${op.label} turn appears AFTER any RUPERT turn, ${op.name} has manually engaged and taken over. Default toward action="monitor" unless the current email is a clear new request.\n- If the current email is a routine acknowledgment ("thanks", "got it") to a prior RUPERT or ${op.label} turn, classify as action="monitor".\n`
    : '';

  const user = `CURRENT DATE & TIME: ${fmtNow()}
${existingTaskBlock}${priorThreadBlock}${listConstraintBlock}
## The Sender
- **Name:** ${email.sender.name}
- **Brand:** ${brandDisplay}

## Email (CURRENT — this is the message to classify)

**Subject:** ${email.subject}
**Date:** ${sayWhen(email.date, zone, 'full', email.date)}
**Body:**
${compactedBody}`;

  return {
    system, user,
    priorTurnCount: priorTurns.length,
    senderBrandListKeys, senderBrandSingleList,
    compactionRatio: originalChars > 0 ? Number((compactedChars / originalChars).toFixed(4)) : null,
    compactionMode,
  };
}
