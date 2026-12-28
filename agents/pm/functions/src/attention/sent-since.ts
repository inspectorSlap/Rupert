// The facts about the open Attention items: the email each quote was written in (by whom, to whom, when), and every email the
// operator has sent since. PM's chat reads them, and its judge reads the same text. They are looked up, never inferred.
import * as logger from 'firebase-functions/logger';
import { getGmailApi } from '../gmail/auth';
import { extractBody } from '../gmail/reader';
import { sayWhen } from '../platform/local-time';
import { op, zone } from '../profile/settings';
import type { AttentionFinding } from './schema';

const MOST = 50;

export interface Flagged { text: string; at: number }

const plain = (s: string): string => s.normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
/** What the sender wrote, without the older emails their mail program repeats below it. */
const own = (body: string): string => body.split(/\n\s*>|\bOn [^\n]{5,120}(?:\n[^\n]{0,120})?\bwrote:|-{5,} ?Forwarded message|\n\s*\*?From:\*?\s/)[0];
const headerOf = (message: any) => (name: string): string =>
  (message.payload?.headers ?? []).find((h: any) => h.name?.toLowerCase() === name)?.value ?? '';
const people = (h: (name: string) => string): string => `to ${h('to') || '(nobody named)'}${h('cc') ? `, cc ${h('cc')}` : ''}`;

/** The quote on an item, with the email it was written in. When that email isn't found, only the thread's client is named. */
export async function flaggedIn(f: Pick<AttentionFinding, 'evidence' | 'threadId' | 'senderEmail' | 'when'>): Promise<Flagged> {
  const quote = `"${f.evidence}"`;
  const fallback = { text: f.senderEmail ? `${quote}, in a thread with ${f.senderEmail}` : quote, at: Date.parse(f.when ?? '') };
  const wanted = plain(f.evidence ?? '');
  if (!f.threadId || !wanted) return fallback;
  try {
    const thread = await getGmailApi().users.threads.get({ userId: 'me', id: f.threadId, format: 'full' });
    const source = (thread.data.messages ?? []).find((m) => plain(own(extractBody(m.payload))).includes(wanted));
    if (!source) return fallback;
    const h = headerOf(source);
    return { text: `${quote}, written by ${h('from')} ${people(h)}, ${sayWhen(Number(source.internalDate), zone)}`, at: Number(source.internalDate) };
  } catch (err: any) {
    logger.warn('attention: the flagged email was not read', { err: err?.message });
    return fallback;
  }
}

const domainOf = (address: string): string => address.split('@')[1]?.replace(/[^a-z0-9.-].*$/i, '').toLowerCase() ?? '';
/** Whether an email is in the item's thread, or went to someone at that client. */
export function isAbout(f: Pick<AttentionFinding, 'threadId' | 'senderEmail'>, email: { threadId?: string | null; recipients: string[] }): boolean {
  if (f.threadId && f.threadId === email.threadId) return true;
  const client = domainOf(f.senderEmail ?? '');
  return !!client && client !== domainOf(op.email ?? '') && email.recipients.some((r) => domainOf(r) === client);
}

/** The emails about an item that were sent after its words were written, oldest first. */
export async function sentAbout(f: AttentionFinding): Promise<string[]> {
  const { at } = await flaggedIn(f);
  if (Number.isNaN(at)) return [];
  const gmail = getGmailApi();
  const found = await gmail.users.messages.list({ userId: 'me', labelIds: ['SENT'], q: `after:${Math.floor(at / 1000) + 1}`, maxResults: MOST });
  const read = await Promise.all((found.data.messages ?? []).map((m) => gmail.users.messages.get({ userId: 'me', id: m.id!, format: 'metadata', metadataHeaders: ['To', 'Cc'] })));
  return read.map((r) => r.data)
    .filter((m) => isAbout(f, { threadId: m.threadId, recipients: [headerOf(m)('to'), headerOf(m)('cc')].join(',').split(',') }))
    .sort((a, b) => Number(a.internalDate) - Number(b.internalDate))
    .map((m) => m.id!);
}

/** Every email the operator has sent since the oldest of these moments. */
export async function sentSince(items: Array<{ id?: string; threadId?: string | null; at: number }>): Promise<string> {
  const times = items.map((i) => i.at).filter((ms) => !Number.isNaN(ms));
  if (!times.length) return '';
  const since = Math.min(...times);
  const title = `Every email ${op.name} has sent since ${sayWhen(since, zone)}, newest first:`;
  try {
    const gmail = getGmailApi();
    const found = await gmail.users.messages.list({ userId: 'me', labelIds: ['SENT'], q: `after:${Math.floor(since / 1000) + 1}`, maxResults: MOST });
    const ids = (found.data.messages ?? []).map((m) => m.id!);
    const read = await Promise.allSettled(ids.map((id) => gmail.users.messages.get({ userId: 'me', id, format: 'metadata', metadataHeaders: ['To', 'Cc', 'Subject'] })));
    const lines = read.flatMap((r) => {
      if (r.status !== 'fulfilled') return [];
      const m = r.value.data;
      const h = headerOf(m);
      const same = items.filter((i) => i.threadId && i.threadId === m.threadId).map((i) => i.id);
      return [`- id:${m.id} | ${sayWhen(Number(m.internalDate), zone)} | ${people(h)} | "${h('subject') || '(no subject)'}"${same.length ? ` | in the thread of item ${same.join(', ')}` : ''} | ${m.snippet ?? ''}`];
    });
    const missing = ids.length - lines.length;
    return [
      title,
      lines.join('\n') || 'None.',
      found.data.nextPageToken ? `There are older ones than these ${MOST}.` : '',
      missing ? `${missing} more could not be read just now.` : '',
    ].filter(Boolean).join('\n');
  } catch (err: any) {
    logger.warn('attention: sent mail was not read', { err: err?.message });
    return `${title}\nThey could not be read just now.`;
  }
}
