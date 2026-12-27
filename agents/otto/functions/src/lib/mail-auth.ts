import { Resolver } from 'node:dns/promises';
import { dkimVerify } from 'mailauth/lib/dkim/verify';

const MAX_RAW_BYTES = 5 * 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_SIGNATURES = 8;
const MAX_DNS_LOOKUPS = 8;
const AUTH_TIMEOUT_MS = 8_000;
// These fields influence what the child sees or which conversation a reply joins, so each may appear
// at most once.
const SINGLETON_HEADERS = ['from', 'to', 'cc', 'date', 'subject', 'message-id', 'in-reply-to', 'references',
  'content-type', 'content-transfer-encoding', 'mime-version'];
// What a signature must cover: only From. That is all DKIM guarantees across senders. Gmail, the parents'
// provider, signs content-type:to:subject:message-id:date:from:in-reply-to:references:mime-version (plus
// over-signed from:to:cc:subject:date:message-id:reply-to:content-type) and never
// Content-Transfer-Encoding; other providers sign less. Requiring more rejected real parent replies.
const REQUIRED_SIGNED = ['from'];

/** Why a message from a parent's address was not accepted as theirs. */
export type UnverifiedReason = 'shape' | 'from' | 'no-signature' | 'domain' | 'signature' | 'unsigned-from'
  | 'body-length' | 'testing' | 'expired';
export type ParentVerification = { verified: true } | { verified: false; reason: UnverifiedReason };
const no = (reason: UnverifiedReason): ParentVerification => ({ verified: false, reason });

type TxtResolver = (domain: string) => Promise<string[][]>;
export interface ParentVerificationOptions {
  resolveTxt?: TxtResolver;
  now?: Date;
}

/** Transient DNS failure: retain the provider item for retry; never display or acknowledge it. */
export class MailVerificationUnavailable extends Error {
  constructor() { super('Mail sender verification is temporarily unavailable.'); }
}

/**
 * Application policy: a singleton approved From, one passing signature by exactly the From address's
 * domain, over the full body and covering From. Singleton fields may not repeat. Authentication-Results
 * is untrusted text and is never used. DKIM proves the domain's authorization, not the human's
 * authorship or freshness. A rejection says why (`UnverifiedReason`), so it is logged, never silent.
 */
export async function verifyParentSender(
  raw: Buffer, expectedFrom: string, options: ParentVerificationOptions = {},
): Promise<ParentVerification> {
  if (!raw.length || raw.length > MAX_RAW_BYTES) return no('shape');
  const boundary = raw.indexOf('\r\n\r\n');
  // Fail closed on ambiguous line endings rather than parse a different message from DKIM.
  if (boundary < 0 || boundary > MAX_HEADER_BYTES) return no('shape');
  const headerText = raw.subarray(0, boundary).toString('latin1');
  if (/\r(?!\n)|(?<!\r)\n/.test(headerText)) return no('shape');
  const fields = headerText.replace(/\r\n[ \t]+/g, ' ').split('\r\n');
  if (fields.length > 200 || fields.some(line => !/^[!-9;-~]+:/.test(line))) return no('shape');
  const names = fields.map(line => line.slice(0, line.indexOf(':')).toLowerCase());
  if (names.filter(name => name === 'from').length !== 1) return no('from');
  if (SINGLETON_HEADERS.some(name => names.filter(field => field === name).length > 1)) return no('shape');
  const signatures = names.filter(name => name === 'dkim-signature').length;
  if (!signatures) return no('no-signature');
  if (signatures > MAX_SIGNATURES || names.filter(name => name.startsWith('arc-')).length > 24) return no('shape');
  const address = expectedFrom.trim().toLowerCase();
  if (!/^[^\s<>@]+@[a-z0-9.-]+$/.test(address)) return no('from');
  const domain = address.slice(address.lastIndexOf('@') + 1);
  const required = REQUIRED_SIGNED;
  const resolver = new Resolver({ timeout: 2_000, tries: 1 });
  const resolveTxt = options.resolveTxt ?? ((name: string) => resolver.resolveTxt(name));
  let lookups = 0;
  let unavailable = false;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        expired = true;
        resolver.cancel();
        reject(new MailVerificationUnavailable());
      }, AUTH_TIMEOUT_MS);
    });
    const verification = dkimVerify(raw, {
      strict: true,
      minBitLength: 1024,
      rejectRsaSha1: true,
      curTime: options.now ?? new Date(),
      resolver: async (name, type) => {
        if (expired || type !== 'TXT' || ++lookups > MAX_DNS_LOOKUPS || name.length > 253) {
          throw Object.assign(new Error('DKIM lookup budget exceeded'), { code: 'ENODATA' });
        }
        try {
          const records = await resolveTxt(name);
          if (records.length > 32 || records.reduce((n, row) => n + row.join('').length, 0) > 16_384) {
            throw Object.assign(new Error('Oversized DKIM record'), { code: 'ENODATA' });
          }
          return records;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ENODATA' && code !== 'ENOTFOUND') unavailable = true;
          throw error;
        }
      },
    });
    const result = await Promise.race([verification, timeout]);
    if (result.fromFields !== 1 || result.fromSyntax !== 'valid' || result.headerFrom.length !== 1 ||
        result.headerFrom[0]?.toLowerCase() !== address) return no('from');
    // Each signature's own reason; the one closest to passing explains a rejection.
    const reasons = result.results.map((signature): UnverifiedReason | null => {
      if (signature.signingDomain?.toLowerCase() !== domain) return 'domain';
      if (signature.signatureTimeValid === false) return 'expired';
      if (signature.status.result !== 'pass') return 'signature';
      if (signature.canonBodyLengthLimited) return 'body-length';
      if (signature.status.testing) return 'testing';
      const signed = new Set(signature.signingHeaders?.keys.toLowerCase().split(':').map(key => key.trim()));
      return required.every(name => signed.has(name)) ? null : 'unsigned-from';
    });
    if (reasons.includes(null)) return { verified: true };
    if (unavailable) throw new MailVerificationUnavailable();
    const order: UnverifiedReason[] = ['unsigned-from', 'testing', 'body-length', 'expired', 'signature', 'domain'];
    return no(order.find(reason => reasons.includes(reason)) ?? 'no-signature');
  } finally {
    if (timer) clearTimeout(timer);
    resolver.cancel();
  }
}
