import { ParsedEmail } from '../gmail/reader';

function stripQuotes(body: string): string {
  const lines = body.split('\n');
  const result: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (
      /^-{3,}\s*(original message|forwarded message)\s*-{3,}/i.test(t) ||
      /^_{3,}/.test(t) ||
      /^On .+ wrote:$/.test(t) ||
      /^From:\s+.+\s+Sent:\s+/i.test(t)
    ) break;
    if (t.startsWith('>')) continue;
    result.push(line);
  }
  return result.join('\n').trim().slice(0, 1500);
}

export function buildTicketDescriptionPrompt(email: ParsedEmail, listName: string): { system: string; user: string } {
  const body = stripQuotes(email.body ?? '');

  const system = `You are writing a structured ClickUp ticket description. Your output must be concise, actionable, and use NO email content verbatim.

Return ONLY this JSON — no explanation, no markdown fences:
{
  "what": string,          // ONE sentence: what is being asked. Imperative framing. Max 30 words.
  "action_needed": string, // The specific deliverable or next step required. Max 30 words.
  "context": string        // OPTIONAL: ≤3 sentences of relevant background. Omit if nothing meaningful to add.
}

Hard rules:
- Do NOT quote the email. Summarize.
- Do NOT include email headers, signatures, phone numbers, or confidentiality notices.
- Do NOT say "email flagged", "as requested in email", or reference the email at all.
- Total word count across all fields must stay under 100 words.
- If context adds nothing, omit it entirely.`;

  const user = `List: ${listName}
Subject: ${email.subject}
From: ${email.from}
Body (most recent message only):
${body}`;

  return { system, user };
}

export function buildCommentPrompt(email: ParsedEmail, taskTitle: string): { system: string; user: string } {
  const body = stripQuotes(email.body ?? '');

  const system = `You are adding a follow-up comment to an existing ClickUp task. Summarize only what is NEW in this email relative to the existing task.

Return ONLY this JSON — no explanation, no markdown fences:
{
  "comment": string   // 1-2 sentences. What changed, what was decided, or what was added. Max 50 words. If the original ask is resolved, say so explicitly.
}

Hard rules:
- Do NOT quote the email.
- Do NOT include email headers, signatures, or boilerplate.
- Do NOT say "email received" or reference the email.
- Max 50 words.`;

  const user = `Existing task: "${taskTitle}"
Subject: ${email.subject}
From: ${email.from}
Body (most recent message only):
${body}`;

  return { system, user };
}
