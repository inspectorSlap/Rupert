import { createTransport } from 'nodemailer';
import { settings } from '../profile/settings';
import { configuredEmail } from './parents';

const SMTP_HOST = 'smtp.gmail.com';
const SMTP_DEADLINE_MS = 20_000;

export interface EmailOut {
  to: string[];
  subject: string;
  html: string;
  messageId: string;
  replyTo?: string;
  inReplyTo?: string;
}

export interface EmailReceipt {
  accepted: string[];
  failed: string[];
}

export function smtpUser(): string | undefined {
  const user = configuredEmail(process.env.GMAIL_USER);
  return user && process.env.GMAIL_APP_PASSWORD?.trim() ? user : undefined;
}

export function validMailMessageId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 400 &&
    /^<[!-~]+@[!-~]+>$/.test(value) && value.slice(1, -1).split('@').length === 2 &&
    !/[<>]/.test(value.slice(1, -1));
}

function knownRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; responseCode?: number; command?: string };
  return typeof e.responseCode === 'number' && e.responseCode >= 400 && e.responseCode <= 599 ||
    e.code === 'EENVELOPE' ||
    e.code === 'EAUTH' && e.command?.startsWith('AUTH') === true;
}

/** Empty evidence represents an ambiguous SMTP result. No provider content is logged. */
export async function sendEmail(msg: EmailOut): Promise<EmailReceipt> {
  const user = smtpUser();
  const pass = process.env.GMAIL_APP_PASSWORD?.trim();
  if (!user || !pass || !msg.to.length || msg.to.some(address => configuredEmail(address) !== address) ||
      !validMailMessageId(msg.messageId) || (msg.inReplyTo !== undefined && !validMailMessageId(msg.inReplyTo)) ||
      (msg.replyTo !== undefined && !configuredEmail(msg.replyTo))) {
    return { accepted: [], failed: msg.to };
  }

  const transporter = createTransport({
    host: SMTP_HOST, port: 465, secure: true,
    tls: { servername: SMTP_HOST, rejectUnauthorized: true },
    auth: { user, pass }, dnsTimeout: 4000, connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 8000,
  });
  try {
    const info = await transporter.sendMail({
      from: { name: `Otto (${settings.childName})`, address: user },
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      messageId: msg.messageId,
      signal: AbortSignal.timeout(SMTP_DEADLINE_MS),
      ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
      ...(msg.inReplyTo ? { inReplyTo: msg.inReplyTo, references: msg.inReplyTo } : {}),
    });
    return { accepted: info.accepted ?? [], failed: info.rejected ?? [] };
  } catch (error) {
    return { accepted: [], failed: knownRejection(error) ? msg.to : [] };
  } finally {
    try { transporter.close(); } catch { /* Preserve available SMTP receipt evidence. */ }
  }
}
