// When the operator sends an email, PM asks which open Attention items it settles, and closes those. The email can go to
// anyone, in any thread: a request from one person is often answered by writing to another. The items were found by a model,
// so a model decides this too. What it closes is on the Digest page with the reason, and the operator can have it reopened.
import * as logger from 'firebase-functions/logger';
import { appendDigestAction, claimOperation } from '../firestore/db';
import { fetchEmailByMessageId, fetchPriorThreadContext, formatPriorThreadContext, type ParsedEmail } from '../gmail/reader';
import { newCorrelationId } from '../platform/context';
import { sayWhen } from '../platform/local-time';
import { strictTool } from '../platform/strict-tools';
import { swarmLLM } from '../platform/swarm-llm';
import { op, zone } from '../profile/settings';
import { fmtNow } from '../utils/date';
import { flaggedIn, isAbout, sentAbout } from './sent-since';
import { LABELS, noteSentCheck, readOpenFindings, settleFinding, type AttentionFinding } from './schema';

const SETTLE_MODEL = 'anthropic/claude-sonnet/5';

export const REPORT_SETTLED = strictTool({
  name: 'report_settled',
  description: 'For each open item, whether the email settles it.',
  input_schema: {
    type: 'object' as const,
    properties: {
      items: {
        type: 'array',
        description: 'One entry for every open item, in the order given.',
        items: {
          type: 'object',
          properties: {
            item:    { type: 'integer', description: "The item's number." },
            reason:  { type: 'string', description: 'One sentence: what was asked or promised, and what in this email does or does not deal with it. Write this before you decide.' },
            settled: { type: 'boolean', description: 'true only when nothing asked or promised in the item is left for the operator to do.' },
          },
          required: ['item', 'reason', 'settled'],
        },
      },
    },
    required: ['items'],
  },
});

const SYSTEM = `You are Rupert, ${op.name}'s work assistant. You keep a list of things ${op.name} still has to deal with: requests nobody answered, promises nobody kept, and big emails. You put them there yourself. ${op.name} has just sent an email. Decide, for each open item, whether this email settles it.

- It counts whoever the email went to and whichever thread it is in. A request from one person is often dealt with by writing to another.
- Doing the thing settles it: answering the question, sending the file, passing the work to whoever does it.
- A file named under "Attached" was sent with this email.
- Promising to do it later, asking for more time, or answering only part of it does not settle it.
- An email about something else settles nothing, even when it is to the same person or client.
- When you can't tell, it isn't settled. A closed item is one ${op.name} stops seeing.

Report on every item.`;

const describe = (f: AttentionFinding, n: number, flagged: string, history: string): string => [
  `### Item ${n}: ${LABELS[f.needleType]}`,
  `- Subject: ${f.subject ?? '(none)'}`,
  f.brandId ? `- Client: ${f.brandId}` : '',
  `- Last activity: ${sayWhen(f.when, zone)}`,
  `- What was flagged: ${flagged}`,
  history ? `- Its thread, oldest first:\n${history}` : '',
].filter(Boolean).join('\n');

/** What the email settles. Closes those items and returns their ids. It never throws: a failure leaves every item open. */
export async function settleBySentEmail(email: ParsedEmail): Promise<string[]> {
  try {
    // A meeting closes by itself once it has passed.
    const open = (await readOpenFindings()).filter((f) => f.needleType !== 'important-meeting');
    if (!open.length || !await claimOperation('attention-settle', email.messageId)) return [];
    return await check(email, open);
  } catch (err: any) {
    logger.error('attention/settle: failed, so every item stays open', { messageId: email.messageId, err: err?.message });
    return [];
  }
}

/** A new item, checked against what was already sent before it was flagged. True when one of those emails had settled it. */
export async function settledAlready(id: string): Promise<boolean> {
  try {
    const f = (await readOpenFindings()).find((o) => o.id === id);
    if (!f || f.needleType === 'important-meeting') return false;
    for (const messageId of await sentAbout(f)) {
      const email = await fetchEmailByMessageId(messageId, true);
      if (email && (await check(email, [f])).length) return true;
    }
  } catch (err: any) {
    logger.error('attention/settle: a new item was not checked against sent mail, so it stays open', { id, err: err?.message });
  }
  return false;
}

async function check(email: ParsedEmail, open: AttentionFinding[]): Promise<string[]> {
  const histories = await Promise.all(open.map(async (f) =>
    (f.threadId ? formatPriorThreadContext((await fetchPriorThreadContext(f.threadId, '')).filter((t) => t.messageId !== email.messageId)) : '')));
  const flagged = await Promise.all(open.map(flaggedIn));
  const user = `CURRENT DATE & TIME: ${fmtNow()}

## The email ${op.name} just sent
- To: ${email.toEmails.join(', ') || '(none)'}${email.ccEmails.length ? `\n- Cc: ${email.ccEmails.join(', ')}` : ''}
- Subject: ${email.subject}
- Sent: ${sayWhen(email.date, zone, 'full', email.date)}
- Attached: ${email.attachments.map((a) => a.filename).join(', ') || 'nothing'}

${email.body}

## Open items (${open.length})

${open.map((f, i) => describe(f, i + 1, flagged[i].text, histories[i])).join('\n\n')}`;

  const response = await swarmLLM({
    intent:        'attention-settle',
    surfaceId:     'pm.attention-settle-v1',
    system:        SYSTEM,
    user,
    model:         SETTLE_MODEL,
    maxTokens:     4096,
    tools:         [REPORT_SETTLED] as any,
    toolChoice:    { type: 'tool', name: 'report_settled' } as any,
    correlationId: newCorrelationId('attn-settle'),
    substrate:     { 'attention.open_items': String(open.length) },
  });
  const said = (response.content as any[]).find((b) => b?.type === 'tool_use' && b.name === REPORT_SETTLED.name)?.input?.items;
  if (!Array.isArray(said)) throw new Error('no answer');

  const closed: string[] = [];
  for (const [i, f] of open.entries()) {
    const verdicts = said.filter((s) => s?.item === i + 1);
    if (verdicts.length !== 1) continue;
    const reason = String(verdicts[0].reason ?? '');
    if (verdicts[0].settled !== true) {
      const recipients = [...email.toEmails, ...email.ccEmails];
      if (reason && isAbout(f, { threadId: email.threadId, recipients })) {
        await noteSentCheck(f.id!, { messageId: email.messageId, at: Date.parse(email.date) || Date.now(), to: recipients.join(', '), subject: email.subject, reason });
      }
      continue;
    }
    // Someone may have pressed a button on the page meanwhile. Theirs stands.
    if (!await settleFinding(f.id!, email.messageId, reason)) continue;
    closed.push(f.id!);
    await appendDigestAction({
      type: 'attention-settled', correlationId: email.messageId, threadId: f.threadId ?? email.threadId, threadSubject: f.subject ?? email.subject,
      summary: `${LABELS[f.needleType]} "${f.subject ?? '(no subject)'}" cleared by your email "${email.subject}"`,
      reasoning: reason, reversibleVia: 'Tell PM in chat to reopen it',
    }).catch((err: any) => logger.warn('attention/settle: not written to the digest', { id: f.id, err: err?.message }));
  }
  logger.info('attention/settle: checked a sent email', { messageId: email.messageId, open: open.length, settled: closed.length });
  return closed;
}
