import { simpleParser } from 'mailparser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendEmail } from '../src/lib/email';

const capture = vi.hoisted(() => ({ transport: vi.fn(), close: vi.fn(), message: Buffer.alloc(0), failure: undefined as unknown }));
vi.mock('nodemailer', async importOriginal => {
  const mailer = await importOriginal<typeof import('nodemailer')>();
  return {
    ...mailer,
    createTransport(options: unknown) {
      capture.transport(options);
      const transport = mailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
      return {
        close: capture.close,
        async sendMail(message: Parameters<typeof transport.sendMail>[0]) {
          if (capture.failure) throw capture.failure;
          const sent = await transport.sendMail(message);
          capture.message = sent.message;
          return { ...sent, accepted: ['dad@example.test'], rejected: ['mom@example.test'] };
        },
      };
    },
  };
});
beforeEach(() => { vi.clearAllMocks(); capture.failure = undefined; capture.message = Buffer.alloc(0); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('keeps the secure SMTP configuration and preserves threading across the real mail codecs', async () => {
  vi.stubEnv('GMAIL_USER', 'otto-fixture@example.test');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'fixture-only');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const originalMessage = '<original-message@example.test>';
  const messageId = '<stable-operation@example.test>';
  const receipt = await sendEmail({
    messageId,
    to: ['dad@example.test', 'mom@example.test'],
    subject: 'Réponse fixture',
    html: '<p>Reply body</p>',
    replyTo: 'reply@example.test',
    inReplyTo: originalMessage,
  });
  expect(capture.transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: 'otto-fixture@example.test', pass: 'fixture-only' },
    tls: { servername: 'smtp.gmail.com', rejectUnauthorized: true },
    connectionTimeout: 6000, socketTimeout: 8000,
  }));
  expect(receipt).toEqual({ accepted: ['dad@example.test'], failed: ['mom@example.test'] });
  expect(capture.close).toHaveBeenCalledOnce();
  const parsed = await simpleParser(capture.message);
  expect(messageId).toMatch(/^<[^<>]+>$/);
  expect(parsed.html && parsed.html.trim()).toBe('<p>Reply body</p>');
  expect(parsed).toMatchObject({
    messageId, inReplyTo: originalMessage, references: originalMessage,
    from: { value: [{ address: 'otto-fixture@example.test' }] },
    to: { value: [{ address: 'dad@example.test' }, { address: 'mom@example.test' }] },
    replyTo: { value: [{ address: 'reply@example.test' }] },
    subject: 'Réponse fixture',
  });
});

it.each([
  [Object.assign(new Error('fixture rejection'), { responseCode: 550 }), ['dad@example.test']],
  [Object.assign(new Error('fixture connection reset'), { code: 'ESOCKET' }), []],
])('maps explicit rejection and unknown failure separately, closing SMTP', async (failure, failed) => {
  vi.stubEnv('GMAIL_USER', 'otto-fixture@example.test');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'fixture-only');
  capture.failure = failure;
  await expect(sendEmail({
    to: ['dad@example.test'], subject: 'Fixture', html: '<p>Fixture</p>', messageId: '<stable@example.test>',
  })).resolves.toEqual({ accepted: [], failed });
  expect(capture.close).toHaveBeenCalledOnce();
});
