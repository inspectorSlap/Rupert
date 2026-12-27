import { ImapFlow } from 'imapflow';
import { MailParser, type Headers, type MessageText } from 'mailparser';
import { pipeline } from 'node:stream/promises';
import { Readable, Writable } from 'node:stream';

const MAILBOX = 'INBOX';
export const INBOX_RAW_MAX_BYTES = 5 * 1024 * 1024;
export const INBOX_UID_WINDOW = 200;
const POLL_MS = 50_000;
const IMAP_STEP_MS = 8_000;
const PARSE_MS = 5_000;
const LOGOUT_MS = 2_000;
const MAX_ATTACHMENTS = 128;
const MAX_HTML_LENGTH = 32_768;
const MAX_HEADER_BYTES = 32_768;

export interface InboundEmail {
  messageId: string | null;
  inReplyTo: string | null;
  fromEmail: string;
  subject: string;
  text: string;
  date: Date | null;
}

export interface InboxConfig {
  user: string;
  pass: string;
  host?: string;
  port?: number;
}

export interface InboxMetadata {
  uid: number;
  size: number;
  seen: boolean;
}

export interface InboxSession {
  uidValidity: string;
  lastAvailableUid: number;
  signal: AbortSignal;
  scan(firstUid: number, lastUid: number): Promise<InboxMetadata[]>;
  source(message: InboxMetadata): Promise<Buffer | 'oversized'>;
  acknowledge(uid: number): Promise<void>;
}

export async function beforeDeadline<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  try {
    const deadline = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([deadline, operation()]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function stripQuotes(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^On\b.+\bwrote:$/.test(trimmed)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(trimmed)) break;
    if (/^_{5,}$/.test(trimmed)) break;
    if (!line.trimStart().startsWith('>')) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function messageId(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 998 && /^<[^\s<>]+>$/.test(value) ? value : null;
}

/** Parsing ran out of time: a busy instance, not a bad message, so the message is retried. */
export class MailParseTimeout extends Error {
  constructor() { super('Parsing the message timed out.'); this.name = 'MailParseTimeout'; }
}

/** Extract plain text, with a small bounded HTML conversion for HTML-only mail. */
export async function parseInboxMessage(raw: Buffer, pollSignal: AbortSignal): Promise<InboundEmail> {
  const parseDeadline = AbortSignal.timeout(PARSE_MS);
  try {
    return await parseWithin(raw, AbortSignal.any([pollSignal, parseDeadline]));
  } catch (error) {
    if (parseDeadline.aborted && !pollSignal.aborted) throw new MailParseTimeout();
    throw error;
  }
}

async function parseWithin(raw: Buffer, signal: AbortSignal): Promise<InboundEmail> {
  const parser = new MailParser({ maxHtmlLengthToParse: MAX_HTML_LENGTH, skipTextToHtml: true, skipImageLinks: true });
  let headers: Headers | undefined;
  let text = '';
  let parts = 0;
  parser.on('headers', value => { headers = value; });
  const output = new Writable({
    objectMode: true,
    write(part, _encoding, callback) {
      if (part.type === 'attachment') {
        // The parser pauses on attachments until their streams finish and are released.
        part.content.once('error', callback);
        part.content.once('end', () => {
          part.content.removeListener('error', callback);
          part.release();
          callback();
        });
        if (++parts > MAX_ATTACHMENTS) {
          part.content.destroy(new Error('too many MIME parts'));
          return;
        }
        part.content.resume();
        return;
      }
      const contents = part as MessageText;
      text = typeof contents.text === 'string' ? contents.text : '';
      callback();
    },
  });
  await pipeline(Readable.from([raw]), parser, output, { signal });
  if (!headers) throw new Error('missing mail headers');
  const from = headers.get('from');
  const addresses = from && typeof from === 'object' && 'value' in from && Array.isArray(from.value) ? from.value : [];
  const date = headers.get('date');
  const subject = headers.get('subject');
  return {
    fromEmail: addresses.length === 1 ? addresses[0].address?.trim().toLowerCase() ?? '' : '',
    subject: typeof subject === 'string' ? subject : '',
    messageId: messageId(headers.get('message-id')),
    inReplyTo: messageId(headers.get('in-reply-to')),
    text: stripQuotes(text),
    date: date instanceof Date && Number.isFinite(date.valueOf()) ? date : null,
  };
}

/** The header-only sender is a prefilter. The raw signature is checked separately before body parsing. */
export async function readInboxSender(raw: Buffer, signal: AbortSignal): Promise<string> {
  const prefix = raw.subarray(0, MAX_HEADER_BYTES + 4);
  const crlf = prefix.indexOf('\r\n\r\n');
  const lf = prefix.indexOf('\n\n');
  const separator = crlf !== -1 && (lf === -1 || crlf < lf) ? crlf : lf;
  if (separator < 0 || separator > MAX_HEADER_BYTES) throw new Error('invalid mail header block');
  const end = separator + (separator === crlf ? 4 : 2);
  return (await parseInboxMessage(prefix.subarray(0, end), signal)).fromEmail;
}

async function usingInbox<T>(client: ImapFlow, execute: (session: InboxSession) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(POLL_MS);
  const close = () => {
    try { client.close(); } catch { /* cleanup must preserve the original result */ }
  };
  // ImapFlow can emit errors independently of the active command.
  client.on('error', close);
  let lock: Awaited<ReturnType<ImapFlow['getMailboxLock']>> | undefined;
  let closed = false;
  async function imap<T>(operation: () => Promise<T>): Promise<T> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(IMAP_STEP_MS)]);
    limit.addEventListener('abort', close, { once: true });
    try {
      return await beforeDeadline(limit, operation);
    } finally {
      limit.removeEventListener('abort', close);
    }
  }

  try {
    await imap(() => client.connect());
    lock = await imap(async () => {
      const acquired = await client.getMailboxLock(MAILBOX);
      if (closed) acquired.release();
      return acquired;
    });
    const mailbox = client.mailbox;
    if (!mailbox || typeof mailbox.uidValidity !== 'bigint' || mailbox.uidValidity <= 0n
      || !Number.isSafeInteger(mailbox.uidNext) || mailbox.uidNext < 1 || mailbox.uidNext > 0x1_0000_0000) {
      throw new Error('invalid IMAP mailbox identity');
    }
    const uidValidity = mailbox.uidValidity;
    function checkMailbox(): void {
      if (!client.usable || !client.mailbox || client.mailbox.uidValidity !== uidValidity) {
        throw new Error('IMAP mailbox identity changed or connection closed');
      }
    }
    return await beforeDeadline(signal, () => execute({
      uidValidity: String(uidValidity),
      lastAvailableUid: mailbox.uidNext - 1,
      signal,
      scan: (first, last) => imap(async () => {
        checkMailbox();
        if (last < first || last - first >= INBOX_UID_WINDOW) throw new Error('invalid IMAP UID window');
        const messages = new Map<number, InboxMetadata>();
        for await (const { uid, size, flags } of client.fetch(`${first}:${last}`, { uid: true, size: true, flags: true }, { uid: true })) {
          if (!Number.isInteger(uid) || uid < first || uid > last || messages.has(uid)
            || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
            throw new Error('invalid IMAP message metadata');
          }
          messages.set(uid, { uid, size, seen: flags?.has('\\Seen') ?? false });
        }
        checkMailbox();
        return [...messages.values()].sort((a, b) => a.uid - b.uid);
      }),
      source: (message) => imap(async () => {
        checkMailbox();
        if (message.size > INBOX_RAW_MAX_BYTES) return 'oversized';
        const value = await client.fetchOne(String(message.uid), {
          uid: true,
          source: { start: 0, maxLength: message.size + 1 },
        }, { uid: true });
        checkMailbox();
        if (!value || value.uid !== message.uid || !Buffer.isBuffer(value.source)) {
          throw new Error('IMAP message source unavailable');
        }
        if (value.source.length > INBOX_RAW_MAX_BYTES) return 'oversized';
        if (value.source.length !== message.size) throw new Error('incomplete IMAP message source');
        return value.source;
      }),
      acknowledge: (uid) => imap(async () => {
        checkMailbox();
        if (!await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })) {
          throw new Error('IMAP acknowledgement unavailable');
        }
        checkMailbox();
      }),
    }));
  } finally {
    try {
      closed = true;
      try { lock?.release(); } catch { /* the connection is closed below */ }
      if (client.usable && !signal.aborted) {
        try {
          await beforeDeadline(AbortSignal.timeout(LOGOUT_MS), () => client.logout());
        } catch { /* force close below, preserving the original result */ }
      }
    } finally {
      close();
    }
  }
}

export function pollMailbox<T>(cfg: InboxConfig, execute: (session: InboxSession) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: cfg.host ?? 'imap.gmail.com',
    port: cfg.port ?? 993,
    secure: true,
    auth: { user: cfg.user, pass: cfg.pass },
    tls: { rejectUnauthorized: true },
    logger: false,
    disableAutoIdle: true,
  });
  return usingInbox(client, execute);
}
