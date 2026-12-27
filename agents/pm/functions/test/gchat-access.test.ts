import { generateKeyPairSync, sign } from 'node:crypto';
import { google } from 'googleapis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeChatRequest, isApprovedChatSpace } from '../src/gchat/access';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const certs = { fixture: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const endpoint = 'https://example.test/rupertChat';
const service = 'service-123@gcp-sa-gsuiteaddons.iam.gserviceaccount.com';
const user = { name: 'users/123', type: 'HUMAN' };
const space = { name: 'spaces/ABC' };
const message = { text: 'hello', sender: user, space, thread: { name: 'spaces/ABC/threads/xyz' } };
const classic = () => ({ type: 'MESSAGE', user, space, message });
const addon = () => ({ chat: { user, space, messagePayload: { message, space } } });

function jwt(overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', kid: 'fixture' })}.${encode({
    iss: 'https://accounts.google.com', aud: endpoint, iat: now, exp: now + 3600,
    sub: 'delivery-account', email: service, email_verified: true, ...overrides,
  })}`;
  return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), keys.privateKey).toString('base64url')}`;
}

beforeEach(() => {
  vi.stubEnv('GCHAT_AUTH_MODE', 'workspace-addon');
  vi.stubEnv('GCHAT_AUTH_AUDIENCE', endpoint);
  vi.stubEnv('GCHAT_SERVICE_ACCOUNT_EMAIL', service);
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', space.name);
  vi.stubEnv('GCHAT_OPERATOR_USER_NAMES', user.name);
  vi.spyOn(google.auth.OAuth2.prototype, 'getFederatedSignonCertsAsync').mockResolvedValue({ certs, format: 'PEM' } as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const request = (body: unknown = addon(), token = jwt()) => ({ headers: { authorization: `Bearer ${token}` }, body });

describe('real Google token signature verification with local fixture keys', () => {
  it('accepts an add-on ID token and normalizes the authorized message', async () => {
    await expect(authorizeChatRequest(request())).resolves.toMatchObject({
      type: 'MESSAGE', format: 'addon', spaceName: space.name, userName: user.name, text: 'hello', threadName: message.thread.name,
    });
  });
  it.each(['classic-id-token', 'classic-project-number', 'other'])('fails closed for unsupported mode %s', async mode => {
    vi.stubEnv('GCHAT_AUTH_MODE', mode);
    await expect(authorizeChatRequest(request())).rejects.toMatchObject({ status: 503 });
  });
  it('rejects classic event formatting even when delivery is authenticated', async () => {
    await expect(authorizeChatRequest(request(classic()))).rejects.toMatchObject({ status: 400 });
  });
  it.each([
    { aud: 'wrong-audience' }, { iss: 'https://attacker.test' },
    { exp: 1 }, { iat: 9999999999, exp: 10000000000 },
    { email: 'attacker@example.test' }, { email_verified: false }, { email_verified: 'true' },
  ])('rejects invalid signed claims %j', async claims => {
    await expect(authorizeChatRequest(request(addon(), jwt(claims)))).rejects.toMatchObject({ status: 401 });
  });
  it('rejects an altered token payload without its matching signature', async () => {
    const parts = jwt().split('.'); parts[1] = Buffer.from(JSON.stringify({ aud: endpoint })).toString('base64url');
    await expect(authorizeChatRequest(request(addon(), parts.join('.')))).rejects.toMatchObject({ status: 401 });
  });
  it('accepts the documented add-on body token when the header is absent', async () => {
    await expect(authorizeChatRequest({ headers: {}, body: { ...addon(), authorizationEventObject: { systemIdToken: jwt() } } })).resolves.toMatchObject({ format: 'addon' });
  });
  it.each([undefined, '', 'Basic x', 'Bearer x y'])('rejects absent/malformed credentials %s', async authorization => {
    await expect(authorizeChatRequest({ headers: { authorization }, body: addon() })).rejects.toMatchObject({ status: 401 });
  });
  const withBodyToken = (systemIdToken: unknown) => ({ ...addon(), authorizationEventObject: { systemIdToken } });
  it('accepts distinct header and body JWTs signed for the same add-on', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = jwt({ jti: 'header-delivery', iat: now - 3 });
    const body = jwt({ jti: 'body-delivery', iat: now - 1 });
    expect(header).not.toEqual(body);
    await expect(authorizeChatRequest(request(withBodyToken(body), header))).resolves.toMatchObject({ format: 'addon' });
  });
  it.each([
    jwt({ aud: 'wrong' }), jwt({ email: 'other@example.test' }), jwt({ email_verified: false }),
    'invalid-token', '', null, 1,
  ])('rejects a bad body JWT even when the header is valid', async bad => {
    await expect(authorizeChatRequest(request(withBodyToken(bad)))).rejects.toMatchObject({ status: 401 });
  });
  it.each([
    jwt({ aud: 'wrong' }), jwt({ email: 'other@example.test' }), 'invalid-token',
  ])('rejects a bad header JWT even when the body is valid', async bad => {
    await expect(authorizeChatRequest(request(withBodyToken(jwt()), bad))).rejects.toMatchObject({ status: 401 });
  });
  it('allows empty comma entries around valid resources', async () => {
    vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', `, ${space.name},, spaces/OTHER, `);
    vi.stubEnv('GCHAT_OPERATOR_USER_NAMES', ` , ${user.name},, users/456,`);
    expect(isApprovedChatSpace(space.name)).toBe(true);
    await expect(authorizeChatRequest(request())).resolves.toMatchObject({ format: 'addon' });
  });
  it.each([
    ['GCHAT_ALLOWED_SPACE_NAMES', ' , , '], ['GCHAT_ALLOWED_SPACE_NAMES', 'spaces/ABC,invalid'],
    ['GCHAT_OPERATOR_USER_NAMES', ' , , '], ['GCHAT_OPERATOR_USER_NAMES', 'users/123,invalid'],
  ])('refuses empty or invalid allowlist %s', async (key, value) => {
    vi.stubEnv(key, value);
    await expect(authorizeChatRequest(request())).rejects.toMatchObject({ status: 503 });
  });
  it.each(['GCHAT_AUTH_MODE', 'GCHAT_AUTH_AUDIENCE', 'GCHAT_SERVICE_ACCOUNT_EMAIL', 'GCHAT_ALLOWED_SPACE_NAMES', 'GCHAT_OPERATOR_USER_NAMES'])('fails closed without %s', async key => {
    vi.stubEnv(key, '');
    await expect(authorizeChatRequest(request())).rejects.toMatchObject({ status: 503 });
  });
});

describe('verified event authorization', () => {
  it.each([
    { chat: { ...addon().chat, user: { name: 'users/999' } } },
    { chat: { ...addon().chat, user: { email: 'robin.ellis@northstar.example' } } },
    { chat: { ...addon().chat, user: { ...user, type: 'BOT' } } },
    { chat: { ...addon().chat, space: { name: 'spaces/OTHER' } } },
    { chat: { ...addon().chat, messagePayload: { message: { ...message, sender: { name: 'users/999' } }, space } } },
    { chat: { ...addon().chat, messagePayload: { message, space: { name: 'spaces/OTHER' } } } },
  ])('rejects a wrong actor or inconsistent/unapproved space', async body => {
    await expect(authorizeChatRequest(request(body))).rejects.toMatchObject({ status: 403 });
  });
  it.each([
    { ...addon(), type: 'MESSAGE' },
    { chat: { user, space, messagePayload: null } },
    { chat: { user, space, messagePayload: { message: null } } },
    { chat: { ...addon().chat, addedToSpacePayload: { space } } },
    { chat: { user, space, appCommandPayload: {} } },
    { chat: { ...addon().chat, messagePayload: { message: { ...message, thread: { name: 'spaces/OTHER/threads/x' } }, space } } },
    { chat: { ...addon().chat, messagePayload: { message: { ...message, text: {} }, space } } },
  ])('rejects ambiguous or unsupported event data', async body => {
    await expect(authorizeChatRequest(request(body))).rejects.toMatchObject({ status: 400 });
  });
  it.each([
    ['addedToSpacePayload', 'ADDED_TO_SPACE'], ['removedFromSpacePayload', 'REMOVED_FROM_SPACE'],
    ['addToSpacePayload', 'ADDED_TO_SPACE'], ['spaceSetupPayload', 'ADDED_TO_SPACE'], ['removeFromSpacePayload', 'REMOVED_FROM_SPACE'],
  ])('normalizes %s', async (key, type) => {
    await expect(authorizeChatRequest(request({ chat: { user, space, [key]: { space } } }))).resolves.toMatchObject({ type });
  });
});
