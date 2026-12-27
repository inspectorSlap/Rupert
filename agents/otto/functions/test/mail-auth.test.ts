import { generateKeyPairSync } from 'node:crypto';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { describe, expect, it, vi } from 'vitest';
import { MailVerificationUnavailable, verifyParentSender } from '../src/lib/mail-auth';

const now = new Date('2026-11-19T12:00:00Z');
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const resolveTxt = async () => [[`v=DKIM1; k=rsa; p=${publicKey}`]];
const headers = ['From: Dad <dad@example.com>', 'To: Otto <otto@example.net>', 'Subject: Dinner',
  'Message-ID: <original@example.com>', 'In-Reply-To: <request@example.net>',
  'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8'];
const message = headers.join('\r\n') + '\r\n\r\nSee you at dinner.\r\n';
const signedFields = headers.map(header => header.split(':')[0]);
async function signed(options: { domain?: string; fields?: string[]; limit?: number; expires?: Date } = {}) {
  const result = await dkimSign(message, { signTime: now, expires: options.expires,
    headerList: options.fields ?? signedFields,
    signatureData: [{ signingDomain: options.domain ?? 'example.com', selector: 'test', privateKey,
      maxBodyLength: options.limit }],
  });
  expect(result.errors).toHaveLength(0);
  return Buffer.from(result.signatures + message);
}
const verify = (raw: Buffer) => verifyParentSender(raw, 'dad@example.com', { now, resolveTxt });

const ok = { verified: true };
const no = (reason: string) => ({ verified: false, reason });

describe('parent sender provenance (real DKIM signatures, fixture DNS)', () => {
  it('accepts an aligned full-body signature', async () => {
    expect(await verify(await signed())).toEqual(ok);
  });
  it('accepts a Gmail-shaped signature that leaves Content-Transfer-Encoding and threading fields unsigned', async () => {
    // What Gmail signs on a reply (the h= list); it never signs CTE.
    const gmail = ['content-type', 'to', 'subject', 'message-id', 'date', 'from', 'in-reply-to', 'references',
      'mime-version', 'from', 'to', 'cc', 'subject', 'date', 'message-id', 'reply-to', 'content-type'];
    const withCte = message.replace('Content-Type: text/plain; charset=utf-8',
      'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable');
    const result = await dkimSign(withCte, { signTime: now, headerList: gmail,
      signatureData: [{ signingDomain: 'example.com', selector: 'test', privateKey }] });
    expect(await verify(Buffer.from(result.signatures + withCte))).toEqual(ok);
    // From alone is enough; nothing else has to be signed.
    expect(await verify(await signed({ fields: ['From'] }))).toEqual(ok);
  });
  it('ignores forged Authentication-Results and rejects unsigned mail', async () => {
    expect(await verify(Buffer.from('Authentication-Results: mx.google.com; dkim=pass header.d=example.com\r\n' + message)))
      .toEqual(no('no-signature'));
  });
  it('rejects altered body, sender or signed subject, saying why', async () => {
    const raw = (await signed()).toString();
    expect(await verify(Buffer.from(raw.replace('dinner.', 'a stranger.')))).toEqual(no('signature'));
    expect(await verify(Buffer.from(raw.replace('dad@example.com', 'mom@example.com')))).toEqual(no('from'));
    expect(await verify(Buffer.from(raw.replace('Subject: Dinner', 'Subject: Forged')))).toEqual(no('signature'));
  });
  it('rejects a valid signature from another or merely related domain', async () => {
    expect(await verify(await signed({ domain: 'attacker.example' }))).toEqual(no('domain'));
    expect(await verify(await signed({ domain: 'mail.example.com' }))).toEqual(no('domain'));
  });
  it('rejects duplicate singleton fields', async () => {
    const raw = await signed();
    expect(await verify(Buffer.concat([Buffer.from('From: Dad <dad@example.com>\r\n'), raw]))).toEqual(no('from'));
    expect(await verify(Buffer.concat([Buffer.from('Subject: Injected\r\n'), raw]))).toEqual(no('shape'));
  });
  it('rejects body-length signatures and expired signatures', async () => {
    expect(await verify(await signed({ limit: 10 }))).toEqual(no('body-length'));
    const raw = await signed({ expires: new Date(now.getTime() + 1000) });
    expect(await verifyParentSender(raw, 'dad@example.com', { resolveTxt, now: new Date(now.getTime() + 2000) }))
      .toEqual(no('expired'));
  });
  it('holds transient DNS errors for retry but rejects absent keys', async () => {
    const raw = await signed();
    const unavailable = async () => { throw Object.assign(new Error('offline'), { code: 'ESERVFAIL' }); };
    await expect(verifyParentSender(raw, 'dad@example.com', { now, resolveTxt: unavailable })).rejects.toBeInstanceOf(MailVerificationUnavailable);
    const absent = async () => { throw Object.assign(new Error('absent'), { code: 'ENOTFOUND' }); };
    expect(await verifyParentSender(raw, 'dad@example.com', { now, resolveTxt: absent })).toEqual(no('signature'));
  });
  it('rejects header/signature/byte budget violations before DNS', async () => {
    const lookup = vi.fn(resolveTxt);
    for (const raw of [Buffer.alloc(5 * 1024 * 1024 + 1), Buffer.from('X: ' + 'a'.repeat(65536) + '\r\n' + message),
      Buffer.from('DKIM-Signature: invalid\r\n'.repeat(9) + message), Buffer.from(message.replaceAll('\r\n', '\n'))]) {
      expect(await verifyParentSender(raw, 'dad@example.com', { now, resolveTxt: lookup })).toEqual(no('shape'));
    }
    expect(lookup).not.toHaveBeenCalled();
  });
});
