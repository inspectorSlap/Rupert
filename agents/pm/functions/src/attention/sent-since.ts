// The emails the operator has sent since the oldest open Attention item, for PM's chat to read beside the list. An item says
// what was asked. Whether it is still owed is in the mail, and the answer can have gone to someone else in another thread.
import * as logger from 'firebase-functions/logger';
import { getGmailApi } from '../gmail/auth';
import { sayWhen } from '../platform/local-time';
import { op, zone } from '../profile/settings';
import type { AttentionFinding } from './schema';

const MOST = 50;

export async function sentSince(open: AttentionFinding[]): Promise<string> {
  const items = open.filter((f) => f.needleType !== 'important-meeting');
  const times = items.map((f) => Date.parse(f.when ?? '')).filter((ms) => !Number.isNaN(ms));
  if (!times.length) return '';
  const since = Math.min(...times);
  const title = `Every email ${op.name} has sent since ${sayWhen(since, zone)}, newest first:`;
  try {
    const gmail = getGmailApi();
    const found = await gmail.users.messages.list({ userId: 'me', labelIds: ['SENT'], q: `after:${Math.floor(since / 1000)}`, maxResults: MOST });
    const ids = (found.data.messages ?? []).map((m) => m.id!);
    const read = await Promise.allSettled(ids.map((id) => gmail.users.messages.get({ userId: 'me', id, format: 'metadata', metadataHeaders: ['To', 'Cc', 'Subject'] })));
    const lines = read.flatMap((r) => {
      if (r.status !== 'fulfilled') return [];
      const m = r.value.data;
      const h = (name: string) => (m.payload?.headers ?? []).find((x) => x.name?.toLowerCase() === name)?.value ?? '';
      const same = items.filter((f) => f.threadId && f.threadId === m.threadId).map((f) => f.id);
      return [`- id:${m.id} | ${sayWhen(Number(m.internalDate), zone)} | To: ${h('to') || '(none)'}${h('cc') ? ` | Cc: ${h('cc')}` : ''} | "${h('subject') || '(no subject)'}"${same.length ? ` | same thread as item ${same.join(', ')}` : ''} | ${m.snippet ?? ''}`];
    });
    const missing = ids.length - lines.length;
    return [
      title,
      lines.join('\n') || 'None.',
      found.data.nextPageToken ? `There are older ones than these ${MOST}. search_gmail finds them.` : '',
      missing ? `${missing} more could not be read just now.` : '',
    ].filter(Boolean).join('\n');
  } catch (err: any) {
    logger.warn('sent mail not read for the attention list', { err: err?.message });
    return `${title}\nThey could not be read just now. Use search_gmail before you say what ${op.name} has or hasn't sent.`;
  }
}
