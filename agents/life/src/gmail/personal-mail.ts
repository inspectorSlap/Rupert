import { getPersonalGmailApi } from './auth';
import { ocrFlyer } from './flyer-ocr';

export type FlyerStatus = 'read' | 'no_text' | 'skipped' | 'failed';

export interface MailAttachment {
  filename: string;
  mimeType: string;
  bytes:    number;
  status:   FlyerStatus;
  reason?:  string;
  text?:    string;
}

export interface PersonalMail {
  id:       string;
  threadId: string;
  from:     string;
  fromAddr: string;
  subject:  string;
  sentAt:   string;
  text:     string;
  attachments: MailAttachment[];
}

export const MAIL_TEXT_CAP = 12_000;

export const FLYER_LIMITS = {
  maxPerEmail:   4,
  maxBytes:      15_000_000,
  minImageBytes: 30_000,
  textCap:       3_000,
  minChars:      15,
};

const FLYER_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const EXT_TYPE: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

type Part = {
  mimeType?: string | null; filename?: string | null;
  body?: { data?: string | null; attachmentId?: string | null; size?: number | null } | null;
  parts?: Part[] | null; headers?: { name?: string | null; value?: string | null }[] | null;
};

function b64url(data: string): string {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

export function extractText(payload: Part | null | undefined, cap = MAIL_TEXT_CAP): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (p: Part | null | undefined) => {
    if (!p) return;
    const data = p.body?.data;
    if (data && p.mimeType === 'text/plain') plain.push(b64url(data));
    else if (data && p.mimeType === 'text/html') html.push(b64url(data));
    for (const c of p.parts ?? []) walk(c);
  };
  walk(payload);
  const text = plain.length ? plain.join('\n\n').replace(/\r\n/g, '\n').trim() : htmlToText(html.join('\n'));
  return text.length > cap ? text.slice(0, cap) + '\n[…truncated]' : text;
}

export interface FlyerPart { filename: string; mimeType: string; bytes: number; attachmentId?: string; data?: string }

export function flyerParts(payload: Part | null | undefined): FlyerPart[] {
  const out: FlyerPart[] = [];
  const walk = (p: Part | null | undefined) => {
    if (!p) return;
    const filename = (p.filename ?? '').trim();
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    const declared = (p.mimeType ?? '').toLowerCase();
    const mimeType = FLYER_TYPES.includes(declared) ? declared : (EXT_TYPE[ext] ?? '');
    const bytes = Number(p.body?.size ?? 0);
    const hasBytes = !!(p.body?.attachmentId || p.body?.data);
    if (mimeType && hasBytes && (filename || mimeType.startsWith('image/'))
        && (mimeType === 'application/pdf' || bytes >= FLYER_LIMITS.minImageBytes)) {
      out.push({
        filename: filename || `inline image (${mimeType})`, mimeType, bytes,
        ...(p.body?.attachmentId ? { attachmentId: p.body.attachmentId } : { data: p.body?.data ?? '' }),
      });
    }
    for (const c of p.parts ?? []) walk(c);
  };
  walk(payload);
  return out;
}

export function cleanOcrText(text: string, cap = FLYER_LIMITS.textCap): string {
  const t = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  return t.length > cap ? t.slice(0, cap) + '\n[…truncated]' : t;
}

export async function readFlyers(
  messageId: string, parts: FlyerPart[],
  fetchBytes: (messageId: string, part: FlyerPart) => Promise<Buffer>,
  ocr: (bytes: Buffer, mimeType: string) => Promise<string> = ocrFlyer,
): Promise<MailAttachment[]> {
  const out: MailAttachment[] = [];
  for (const [i, p] of parts.entries()) {
    const base = { filename: p.filename, mimeType: p.mimeType, bytes: p.bytes };
    if (i >= FLYER_LIMITS.maxPerEmail) { out.push({ ...base, status: 'skipped', reason: `more than ${FLYER_LIMITS.maxPerEmail} attachments; only the first ${FLYER_LIMITS.maxPerEmail} are read` }); continue; }
    if (p.bytes > FLYER_LIMITS.maxBytes) { out.push({ ...base, status: 'skipped', reason: `too large (${Math.round(p.bytes / 1e6)} MB)` }); continue; }
    try {
      const text = cleanOcrText(await ocr(await fetchBytes(messageId, p), p.mimeType));
      out.push(text.replace(/\s/g, '').length >= FLYER_LIMITS.minChars
        ? { ...base, status: 'read', text }
        : { ...base, status: 'no_text', reason: 'no readable text found on it' });
    } catch (e: any) {
      out.push({ ...base, status: 'failed', reason: String(e?.message ?? e).slice(0, 200) });
    }
  }
  return out;
}

async function fetchAttachmentBytes(messageId: string, part: FlyerPart): Promise<Buffer> {
  if (part.data) return Buffer.from(part.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const gmail = getPersonalGmailApi();
  const res = await gmail.users.messages.attachments.get({ userId: 'me', messageId, id: part.attachmentId! });
  return Buffer.from(String(res.data.data ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function headerOf(payload: Part | null | undefined, name: string): string {
  const h = (payload?.headers ?? []).find(x => (x.name ?? '').toLowerCase() === name.toLowerCase());
  return h?.value ?? '';
}

export function addressOf(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

export async function searchPersonalMailIds(query: string, max = 50): Promise<string[]> {
  const gmail = getPersonalGmailApi();
  const res = await gmail.users.messages.list({ userId: 'me', q: query, maxResults: max });
  return (res.data.messages ?? []).map(m => m.id!).filter(Boolean);
}

export async function getPersonalMail(id: string): Promise<PersonalMail> {
  const gmail = getPersonalGmailApi();
  const res = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
  const m = res.data;
  const from = headerOf(m.payload as Part, 'From');
  return {
    id: m.id!, threadId: m.threadId ?? '',
    from, fromAddr: addressOf(from),
    subject: headerOf(m.payload as Part, 'Subject'),
    sentAt: new Date(Number(m.internalDate ?? Date.now())).toISOString(),
    text: extractText(m.payload as Part),
    attachments: await readFlyers(m.id!, flyerParts(m.payload as Part), fetchAttachmentBytes),
  };
}

export async function senderCounts(query: string, max = 200): Promise<{ from: string; address: string; count: number; lastSubject: string }[]> {
  const gmail = getPersonalGmailApi();
  const ids = await searchPersonalMailIds(query, max);
  const by = new Map<string, { from: string; address: string; count: number; lastSubject: string }>();
  for (const id of ids) {
    const r = await gmail.users.messages.get({ userId: 'me', id, format: 'metadata', metadataHeaders: ['From', 'Subject'] });
    const from = headerOf(r.data.payload as Part, 'From');
    const address = addressOf(from);
    const e = by.get(address) ?? { from, address, count: 0, lastSubject: headerOf(r.data.payload as Part, 'Subject') };
    e.count += 1;
    by.set(address, e);
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}
