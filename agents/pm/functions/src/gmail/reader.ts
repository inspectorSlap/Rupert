import { getGmailApi } from './auth';
import { GMAIL_USER } from '../config';
import { getSenderMap } from '../firestore/db';
import { MAX_ATTACHMENT_BYTES, MIN_INLINE_IMAGE_BYTES } from '../utils/constants';
import * as logger from 'firebase-functions/logger';
import { settings, op, zone } from '../profile/settings';
import { sayWhen } from '../platform/local-time';

export interface SenderConfig {
  brand: string;
  name: string;
}

export interface EmailAttachment {
  filename: string;
  mimeType: string;
  size:     number;
  data:     Buffer;
}

export interface ParsedEmail {
  messageId:   string;
  threadId:    string;
  subject:     string;
  from:        string;
  fromEmail:   string;
  toEmails:    string[];
  ccEmails:    string[];
  sender:      SenderConfig;
  date:        string;
  body:        string;
  snippet:     string;
  attachments: EmailAttachment[];
}

export async function fetchNewMessagesFromHistory(
  startHistoryId: string
): Promise<ParsedEmail[]> {
  const gmail = getGmailApi();

  const historyResponse = await gmail.users.history.list({
    userId: GMAIL_USER,
    startHistoryId,
    historyTypes: ['messageAdded'],
    labelId: 'INBOX',
  });

  const histories = historyResponse.data.history ?? [];
  const messageIds = new Set<string>();

  for (const entry of histories) {
    for (const added of entry.messagesAdded ?? []) {
      if (added.message?.id) messageIds.add(added.message.id);
    }
  }

  if (messageIds.size === 0) return [];

  const emails: ParsedEmail[] = [];

  for (const id of messageIds) {
    try {
      const email = await fetchAndParseMessage(id);
      if (email) emails.push(email);
    } catch (err) {
      logger.warn(`Failed to fetch message ${id}`, { err });
    }
  }

  return emails;
}

export interface HistoryPage {
  history?: Array<{
    messagesAdded?: Array<{ message?: { id?: string | null; threadId?: string | null } | null }> | null;
  }> | null;
  nextPageToken?: string | null;
}

export type MessageRef = { messageId: string; threadId: string };

export function _collectAddedMessageIds(pages: HistoryPage[]): MessageRef[] {
  const results: MessageRef[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const entry of page.history ?? []) {
      for (const added of entry.messagesAdded ?? []) {
        const msg = added.message;
        if (msg?.id && msg?.threadId && !seen.has(msg.id)) {
          seen.add(msg.id);
          results.push({ messageId: msg.id, threadId: msg.threadId });
        }
      }
    }
  }
  return results;
}

export async function _drainHistoryPages(
  list: (pageToken?: string) => Promise<HistoryPage>,
): Promise<MessageRef[]> {
  const pages: HistoryPage[] = [];
  let pageToken: string | undefined;
  do {
    const data = await list(pageToken);
    pages.push(data);
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);

  const results = _collectAddedMessageIds(pages);

  if (pages.length > 1) {
    logger.warn('fetchAllNewMessageIds: history spanned multiple pages — drained all', {
      startHistoryId: '(see caller)', pages: pages.length, messageCount: results.length,
    });
  }
  return results;
}

export async function fetchAllNewMessageIds(
  startHistoryId: string
): Promise<MessageRef[]> {
  const gmail = getGmailApi();
  return _drainHistoryPages(async (pageToken) => {
    const resp = await gmail.users.history.list({
      userId:       GMAIL_USER,
      startHistoryId,
      historyTypes: ['messageAdded'],
      labelId:      'INBOX',
      maxResults:   500,
      ...(pageToken ? { pageToken } : {}),
    });
    return resp.data;
  });
}

function getHeader(headers: Array<{ name?: string | null; value?: string | null }>, name: string): string {
  return headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

export async function fetchAndParseMessage(
  messageId: string
): Promise<ParsedEmail | null> {
  const gmail = getGmailApi();

  const response = await gmail.users.messages.get({
    userId: GMAIL_USER,
    id: messageId,
    format: 'full',
  });

  const message = response.data;
  const headers = message.payload?.headers ?? [];

  const fromRaw   = getHeader(headers, 'From');
  const fromEmail = extractEmail(fromRaw);
  const senderMap = await getSenderMap();
  const senderData = senderMap[fromEmail];
  if (!senderData) return null;
  const sender: SenderConfig = senderData;

  const subject     = getHeader(headers, 'Subject') || '(no subject)';
  const date        = getHeader(headers, 'Date') || new Date().toISOString();
  const toRaw       = getHeader(headers, 'To');
  const toEmails    = toRaw ? toRaw.split(',').map(a => extractEmail(a.trim())).filter(Boolean) : [];
  const ccRaw       = getHeader(headers, 'Cc');
  const ccEmails    = ccRaw ? ccRaw.split(',').map(a => extractEmail(a.trim())).filter(Boolean) : [];
  const body        = extractBody(message.payload);
  const snippet     = message.snippet ?? '';
  const attachments = await fetchAttachments(messageId, message.payload);

  return {
    messageId,
    threadId:    message.threadId ?? messageId,
    subject,
    from:        fromRaw,
    fromEmail,
    toEmails,
    ccEmails,
    sender,
    date,
    body:        body || snippet,
    snippet,
    attachments,
  };
}

export async function fetchEmailByMessageId(
  messageId: string,
  includeAttachments = false
): Promise<ParsedEmail | null> {
  const gmail = getGmailApi();

  const response = await gmail.users.messages.get({
    userId: GMAIL_USER,
    id:     messageId,
    format: 'full',
  });

  const message = response.data;
  const headers = message.payload?.headers ?? [];

  const fromRaw   = getHeader(headers, 'From');
  const fromEmail = extractEmail(fromRaw);
  const senderMap = await getSenderMap();
  const sender: SenderConfig = senderMap[fromEmail] ?? { brand: settings.clients.fallbackBrand, name: fromRaw };
  const subject   = getHeader(headers, 'Subject') || '(no subject)';
  const date      = getHeader(headers, 'Date') || new Date().toISOString();
  const toRaw     = getHeader(headers, 'To');
  const toEmails  = toRaw ? toRaw.split(',').map(a => extractEmail(a.trim())).filter(Boolean) : [];
  const ccRaw     = getHeader(headers, 'Cc');
  const ccEmails  = ccRaw ? ccRaw.split(',').map(a => extractEmail(a.trim())).filter(Boolean) : [];
  const body      = extractBody(message.payload);
  const snippet   = message.snippet ?? '';

  const attachments = includeAttachments
    ? await fetchAttachments(messageId, message.payload)
    : [];

  return {
    messageId,
    threadId:    message.threadId ?? messageId,
    subject,
    from:        fromRaw,
    fromEmail,
    toEmails,
    ccEmails,
    sender,
    date,
    body:        body || snippet,
    snippet,
    attachments,
  };
}

export interface CollectedAttachmentPart {
  filename:     string;
  mimeType:     string;
  size:         number;
  attachmentId: string;
  bodyData:     string;
}

function _partHeader(p: any, name: string): string {
  return (p?.headers ?? []).find((h: any) => h?.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

function _mimeHeaderParam(headerValue: string, param: string): string {
  if (!headerValue) return '';
  const ext = new RegExp(`${param}\\*\\s*=\\s*[^']*'[^']*'([^;]+)`, 'i').exec(headerValue);
  if (ext?.[1]) {
    try { return decodeURIComponent(ext[1].trim()); } catch { return ext[1].trim(); }
  }
  const quoted = new RegExp(`${param}\\s*=\\s*"([^"]*)"`, 'i').exec(headerValue);
  if (quoted?.[1]) return quoted[1].trim();
  const bare = new RegExp(`${param}\\s*=\\s*([^;\\s]+)`, 'i').exec(headerValue);
  return bare?.[1]?.trim() ?? '';
}

function _effectiveFilename(p: any): string {
  if (p?.filename) return p.filename;
  return _mimeHeaderParam(_partHeader(p, 'content-disposition'), 'filename')
      || _mimeHeaderParam(_partHeader(p, 'content-type'), 'name')
      || '';
}

export function collectAttachmentParts(payload: any): CollectedAttachmentPart[] {
  const parts: CollectedAttachmentPart[] = [];

  function walk(p: any): void {
    if (!p) return;

    const isContainer = !!(p.parts && p.parts.length);
    const filename    = _effectiveFilename(p);
    const hasContent  = !!(p.body?.attachmentId || p.body?.data);

    if (!isContainer && filename && hasContent) {
      const mimeType    = (p.mimeType ?? 'application/octet-stream').toLowerCase();
      const size        = p.body.size ?? 0;
      const disposition = _partHeader(p, 'content-disposition').toLowerCase();

      let keep = true;
      if (mimeType.startsWith('image/')) {
        const isAttachmentDisposition = disposition.startsWith('attachment');
        if (!isAttachmentDisposition && size > 0 && size < MIN_INLINE_IMAGE_BYTES) keep = false;
      } else if (disposition.startsWith('inline')) {
        keep = false;
      }
      if (keep && size > MAX_ATTACHMENT_BYTES) {
        logger.warn(`Skipping large attachment ${filename} (${size} bytes)`);
        keep = false;
      }

      if (keep) {
        parts.push({
          filename,
          mimeType,
          size,
          attachmentId: p.body.attachmentId ?? '',
          bodyData:     p.body.data ?? '',
        });
      }
    }

    for (const child of p.parts ?? []) walk(child);
  }

  walk(payload);
  return parts;
}

async function fetchAttachments(
  messageId: string,
  payload: any
): Promise<EmailAttachment[]> {
  const gmail = getGmailApi();
  const parts = collectAttachmentParts(payload);

  const results: EmailAttachment[] = [];
  for (const part of parts) {
    try {
      let data: Buffer;
      if (part.attachmentId) {
        const resp = await gmail.users.messages.attachments.get({
          userId:    GMAIL_USER,
          messageId,
          id:        part.attachmentId,
        });
        if (!resp.data.data) continue;
        data = decodeBase64(resp.data.data);
      } else if (part.bodyData) {
        data = decodeBase64(part.bodyData);
      } else {
        continue;
      }
      results.push({ filename: part.filename, mimeType: part.mimeType, size: part.size, data });
    } catch (err) {
      logger.warn(`Failed to fetch attachment ${part.filename} from ${messageId}`, { err });
    }
  }

  return results;
}

function extractEmail(from: string): string {
  const match = from.match(/<([^>]+)>/);
  return (match ? match[1] : from).toLowerCase().trim();
}

export function extractBody(payload: any): string {
  const parts: string[] = [];
  _collectBodyText(payload, parts);
  return parts.filter(Boolean).join('\n\n').trim();
}

function _collectBodyText(payload: any, out: string[]): void {
  if (!payload) return;
  const mime: string = payload.mimeType ?? '';

  if (mime === 'text/plain') {
    if (payload.body?.data) {
      const text = decodeBase64(payload.body.data).toString('utf-8').trim();
      if (text) out.push(text);
    }
    return;
  }

  if (mime === 'message/rfc822') {
    const fwdParts: string[] = [];
    for (const part of payload.parts ?? []) {
      _collectBodyText(part, fwdParts);
    }
    if (fwdParts.length) {
      out.push('--- Forwarded message ---\n' + fwdParts.join('\n\n'));
    }
    return;
  }

  if (mime === 'multipart/alternative') {
    for (const part of payload.parts ?? []) {
      if ((part.mimeType ?? '') === 'text/plain' && part.body?.data) {
        const text = decodeBase64(part.body.data).toString('utf-8').trim();
        if (text) { out.push(text); return; }
      }
    }
  }

  for (const part of payload.parts ?? []) {
    _collectBodyText(part, out);
  }
}

function decodeBase64(encoded: string): Buffer {
  return Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export interface PriorThreadTurn {
  author:      'sender' | 'rupert' | (string & {});
  from:        string;
  date:        string;
  body:        string;
  messageId:   string;
}

const PRIOR_TURN_MAX_CHARS = 2000;
const PRIOR_TURN_MAX_COUNT = 8;

export async function fetchPriorThreadContext(
  threadId:          string,
  currentMessageId:  string,
  onSnapshot?: (knownMessageIds: string[]) => void,
): Promise<PriorThreadTurn[]> {
  try {
    const gmail  = getGmailApi();
    const thread = await gmail.users.threads.get({
      userId: GMAIL_USER,
      id:     threadId,
      format: 'full',
    });
    const messages = thread.data.messages ?? [];
    const priors: PriorThreadTurn[] = [];
    const knownMessageIds = onSnapshot ? [] as string[] : undefined;
    for (const msg of messages) {
      if (!msg.id || msg.id === currentMessageId) break;
      knownMessageIds?.push(msg.id);
      const headers = msg.payload?.headers ?? [];
      const getHdr  = (name: string): string =>
        headers.find((h: { name?: string | null; value?: string | null }) =>
          h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
      const fromRaw     = getHdr('From');
      const date        = getHdr('Date');
      const rupertMark  = getHdr('X-Rupert-Author');
      const fromEmail   = extractEmail(fromRaw).toLowerCase();
      const isOwn       = fromEmail === GMAIL_USER.toLowerCase();
      const author: PriorThreadTurn['author'] =
        rupertMark ? 'rupert' :
        isOwn      ? op.slug  :
                     'sender';
      const rawBody = extractBody(msg.payload).trim();
      const body    = rawBody.length > PRIOR_TURN_MAX_CHARS
        ? rawBody.slice(0, PRIOR_TURN_MAX_CHARS) + '\n…[truncated]'
        : rawBody;
      priors.push({ author, from: fromRaw, date, body, messageId: msg.id });
    }
    if (knownMessageIds && messages.some(msg => msg.id === currentMessageId)) {
      onSnapshot?.(knownMessageIds);
    }
    return priors.slice(-PRIOR_TURN_MAX_COUNT);
  } catch (err: any) {
    logger.warn('fetchPriorThreadContext failed — proceeding without thread history', {
      threadId, currentMessageId, err: err?.message,
    });
    return [];
  }
}

export function formatPriorThreadContext(priors: PriorThreadTurn[]): string {
  if (!priors.length) return '';
  const labelMap = {
    sender: 'SENDER',
    rupert: 'RUPERT (previous auto-reply — DO NOT repeat this content)',
    [`${op.slug}`]:  `${op.label} (manual reply — the operator has already handled this)`,
  } as const;
  const blocks = priors.map((p, i) => {
    const label = labelMap[p.author];
    return `--- Prior turn ${i + 1} of ${priors.length} — ${label} — ${sayWhen(p.date, zone, 'full', p.date)} ---\nFrom: ${p.from}\n\n${p.body}`;
  });
  return blocks.join('\n\n');
}

export interface SupersedingMessage {
  author:        (string & {}) | 'sender';
  messageId:     string;
  internalDate:  number;
  fromHeader:    string;
}

export async function hasHumanReplyAfter(
  threadId:         string,
  originalMessageId: string,
  sinceMs:          number,
  contextMessageIds?: readonly string[],
): Promise<SupersedingMessage | null> {
  const gmail  = getGmailApi();
  const thread = await gmail.users.threads.get({
    userId: GMAIL_USER,
    id:     threadId,
    format: 'metadata',
    metadataHeaders: ['From', 'X-Rupert-Author'],
  });
  const context = contextMessageIds ? new Set(contextMessageIds) : null;
  for (const msg of thread.data.messages ?? []) {
    if (!msg.id || msg.id === originalMessageId || msg.labelIds?.includes('DRAFT')) continue;
    const internalDate = Number(msg.internalDate ?? 0);
    if (context ? context.has(msg.id) : !internalDate || internalDate <= sinceMs) continue;
    const headers = msg.payload?.headers ?? [];
    const getHdr  = (name: string): string =>
      headers.find((h: { name?: string | null; value?: string | null }) =>
        h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
    const fromRaw   = getHdr('From');
    const fromEmail = extractEmail(fromRaw).toLowerCase();
    if (fromEmail === GMAIL_USER.toLowerCase() && msg.labelIds?.includes('SENT') && getHdr('X-Rupert-Author')) {
      continue;
    }
    const author: SupersedingMessage['author'] =
      fromEmail === GMAIL_USER.toLowerCase() ? op.slug : 'sender';
    return { author, messageId: msg.id, internalDate, fromHeader: fromRaw };
  }
  return null;
}
