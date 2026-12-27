import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import { verifyClickUpSignature } from '../src/clickup/webhook';

const SECRET = 'wh-secret-abc123';
const sign = (body: string | Buffer, secret = SECRET) => createHmac('sha256', secret).update(body).digest('hex');

describe('verifyClickUpSignature', () => {
  const body = JSON.stringify({ event: 'taskStatusUpdated', task_id: 'abc', webhook_id: 'wh1' });

  it('accepts a correctly-signed body', () => {
    expect(verifyClickUpSignature(body, sign(body), SECRET)).toBe(true);
  });

  it('rejects a tampered body (signature no longer matches)', () => {
    const sig = sign(body);
    const tampered = body.replace('abc', 'xyz');
    expect(verifyClickUpSignature(tampered, sig, SECRET)).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    expect(verifyClickUpSignature(body, sign(body, 'attacker-secret'), SECRET)).toBe(false);
  });

  it('rejects an empty / missing signature', () => {
    expect(verifyClickUpSignature(body, '', SECRET)).toBe(false);
  });

  it('rejects when the secret is unset', () => {
    expect(verifyClickUpSignature(body, sign(body), '')).toBe(false);
  });

  it('rejects a garbage signature (never throws on non-hex / wrong length)', () => {
    expect(verifyClickUpSignature(body, 'not-a-real-signature', SECRET)).toBe(false);
  });

  it('accepts uppercase hex for the same digest bytes', () => {
    expect(verifyClickUpSignature(body, sign(body).toUpperCase(), SECRET)).toBe(true);
  });

  it('verifies only the Buffer view and preserves bytes that are not valid UTF-8', () => {
    const backing = Buffer.from([0xaa, 0xff, 0x00, 0xfe, 0xbb]);
    const view = backing.subarray(1, 4);
    expect(verifyClickUpSignature(view, sign(view), SECRET)).toBe(true);
    expect(verifyClickUpSignature(view, sign(backing), SECRET)).toBe(false);
    expect(verifyClickUpSignature(view, sign(view.toString('utf8')), SECRET)).toBe(false);
  });

  it('rejects unexpected runtime types and a newline in an otherwise hex signature', () => {
    expect(verifyClickUpSignature({ body }, sign(body), SECRET)).toBe(false);
    expect(verifyClickUpSignature(body, [sign(body)], SECRET)).toBe(false);
    expect(verifyClickUpSignature(body, sign(body), Buffer.from(SECRET))).toBe(false);
    expect(verifyClickUpSignature(body, sign(body), '  ')).toBe(false);
    expect(verifyClickUpSignature(body, `${sign(body).slice(0, -1)}\n`, SECRET)).toBe(false);
  });
});
