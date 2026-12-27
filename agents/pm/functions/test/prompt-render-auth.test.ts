import { generateKeyPairSync, sign } from 'node:crypto';
import type { Response } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import { google } from 'googleapis';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildClassificationPrompt } from '../src/classifier/prompt';
import { computeVersionSubstrate } from '../src/classifier/substrate-versions';
import { pmRenderClassifierPrompt } from '../src/index';

vi.mock('../src/classifier/prompt', () => ({ buildClassificationPrompt: vi.fn() }));
vi.mock('../src/classifier/substrate-versions', () => ({ computeVersionSubstrate: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const unrelatedKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const certs = { fixture: key.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const audience = 'https://prompt.pm.example';
const lifeAccount = 'demo-rupert-life@appspot.gserviceaccount.com';
const computeAccount = '100000000000-compute@developer.gserviceaccount.com';
const prompt = { system: 'Fixture system', user: 'Fixture user' };
const versionSubstrate = {
  'prompt_versions.classifier': 'fixture-prompt-hash',
  'firestore_versions.brands': 'fixture-brands',
  'firestore_versions.clickupLists': 'fixture-lists',
  'firestore_versions.senders': 'fixture-senders',
};

function idToken(claims: Record<string, unknown> = {}, signingKey = key.privateKey): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', kid: 'fixture' });
  const payload = encode({
    iss: 'https://accounts.google.com', aud: audience, sub: '123456789012345678901',
    email: lifeAccount, email_verified: true, iat: now, exp: now + 3600, ...claims,
  });
  const signed = `${header}.${payload}`;
  return `${signed}.${sign('RSA-SHA256', Buffer.from(signed), signingKey).toString('base64url')}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('PM_RENDER_ID_TOKEN_AUDIENCE', undefined);
  vi.spyOn(google.auth.OAuth2.prototype, 'getFederatedSignonCertsAsync')
    .mockResolvedValue({ certs, format: 'PEM' } as never);
  vi.mocked(buildClassificationPrompt).mockResolvedValue(prompt);
  vi.mocked(computeVersionSubstrate).mockResolvedValue(versionSubstrate);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const body = { email: { subject: 'Fixture' }, existingTask: { id: 'example-task' }, threadTaskStatus: 'open', fixtureId: 'example' };

async function invoke(
  authorization: unknown,
  { method = 'POST', allowed = false }: { method?: string; allowed?: boolean } = {},
) {
  const readBody = vi.fn(() => {
    if (!allowed) throw new Error('The body was read before authentication.');
    return body;
  });
  const request = {
    method,
    headers: {
      authorization,
      'x-user-email': lifeAccount,
      'x-aperture-run-mode': 'eval',
      'x-aperture-correlation-id': 'fixture',
    },
    get body() { return readBody(); },
  } as unknown as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await pmRenderClassifierPrompt(request, res as unknown as Response);
  return { ...res, readBody };
}

async function expectDenied(authorization: unknown) {
  const res = await invoke(authorization);
  expect(res.status).toHaveBeenCalledExactlyOnceWith(403);
  expect(res.json).toHaveBeenCalledExactlyOnceWith({ error: 'Forbidden' });
  expect(res.readBody).not.toHaveBeenCalled();
  expect(buildClassificationPrompt).not.toHaveBeenCalled();
  expect(computeVersionSubstrate).not.toHaveBeenCalled();
}

it.each([lifeAccount, computeAccount])('renders for verified service identity %s', async email => {
  const res = await invoke(`Bearer ${idToken({ email })}`, { allowed: true });
  expect(res.status).not.toHaveBeenCalled();
  expect(buildClassificationPrompt).toHaveBeenCalledExactlyOnceWith(body.email, body.existingTask, body.threadTaskStatus);
  expect(computeVersionSubstrate).toHaveBeenCalledExactlyOnceWith(prompt.system, prompt.user);
  expect(res.json).toHaveBeenCalledExactlyOnceWith({
    ok: true, ...prompt, promptHash: 'fixture-prompt-hash', substrate: versionSubstrate, runMode: 'eval', correlationId: 'fixture',
  });
});

it.each([
  ['wrong issuer', { iss: 'https://other.example.test' }],
  ['wrong audience', { aud: 'https://other.example.test' }],
  ['audience with extra slash', { aud: audience + '/' }],
  ['near-expired token', { exp: Math.floor(Date.now() / 1000) - 1 }],
  ['expired token', { exp: 1 }],
  ['missing expiration', { exp: undefined }],
  ['unallowlisted service account', { email: 'other@appspot.gserviceaccount.com' }],
  ['unverified service email', { email_verified: false }],
  ['malformed verified claim', { email_verified: 'true' }],
  ['missing email', { email: undefined }],
  ['allowlisted email only in sub', { email: undefined, sub: lifeAccount }],
])('denies cryptographically signed tokens with %s', async (_label, claims) => {
  await expectDenied(`Bearer ${idToken(claims)}`);
});

it('rejects tokens signed by an untrusted key even with otherwise valid claims', async () => {
  await expectDenied(`Bearer ${idToken({}, unrelatedKey.privateKey)}`);
});

it.each([undefined, ['Bearer one'], 'Basic test', 'Bearer x.y.', 'Bearer a.b.c\n'])(
  'rejects malformed or absent authentication before certificate lookup (%j)',
  async header => {
    await expectDenied(header);
    expect(google.auth.OAuth2.prototype.getFederatedSignonCertsAsync).not.toHaveBeenCalled();
  },
);

it('allows only the exact explicitly configured audience when overridden', async () => {
  const override = 'https://alternate-pm.example.test/renderer';
  vi.stubEnv('PM_RENDER_ID_TOKEN_AUDIENCE', override);
  await expectDenied(`Bearer ${idToken()}`);
  const res = await invoke(`Bearer ${idToken({ aud: override })}`, { allowed: true });
  expect(res.status).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
});

it.each(['', 'http://alternate-pm.example.test', 'https://user@example.test'])(
  'rejects an explicitly invalid audience without allowing the default (%j)',
  async invalidAudience => {
    vi.stubEnv('PM_RENDER_ID_TOKEN_AUDIENCE', invalidAudience);
    await expectDenied(`Bearer ${idToken()}`);
    expect(google.auth.OAuth2.prototype.getFederatedSignonCertsAsync).not.toHaveBeenCalled();
  },
);

it('rejects non-POST methods without verifying or rendering', async () => {
  const res = await invoke(`Bearer ${idToken()}`, { method: 'GET' });
  expect(res.status).toHaveBeenCalledExactlyOnceWith(405);
  expect(res.readBody).not.toHaveBeenCalled();
  expect(google.auth.OAuth2.prototype.getFederatedSignonCertsAsync).not.toHaveBeenCalled();
  expect(buildClassificationPrompt).not.toHaveBeenCalled();
});
