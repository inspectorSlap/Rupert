import type { Response } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import { google } from 'googleapis';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rupertChat } from '../src/index';
import { authorizeChatRequest } from '../src/gchat/access';
import { handleChatEvent } from '../src/gchat/bot';
import { runSpan } from '../src/firestore/traces_v2';
import { saveRupertChatSpace } from '../src/gchat/proactive';
import { getConfig } from '../src/firestore/config';

vi.mock('../src/gchat/bot', async original => ({ ...await original<object>(), handleChatEvent: vi.fn() }));
vi.mock('../src/firestore/traces_v2', () => ({ runSpan: vi.fn(async (_options, callback) => callback()) }));
vi.mock('../src/gchat/proactive', async original => ({ ...await original<object>(), saveRupertChatSpace: vi.fn() }));
vi.mock('../src/firestore/config', async original => ({ ...await original<object>(), getConfig: vi.fn() }));

const account = 'service-123@gcp-sa-gsuiteaddons.iam.gserviceaccount.com';
const user = { name: 'users/123', type: 'HUMAN' };
const space = { name: 'spaces/ABC' };
const body = () => ({ chat: { user, space, messagePayload: { space, message: { text: 'hello', space, sender: user } } } });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('GCHAT_AUTH_MODE', 'workspace-addon');
  vi.stubEnv('GCHAT_AUTH_AUDIENCE', 'https://example.test/rupertChat');
  vi.stubEnv('GCHAT_SERVICE_ACCOUNT_EMAIL', account);
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', space.name);
  vi.stubEnv('GCHAT_OPERATOR_USER_NAMES', user.name);
  vi.spyOn(google.auth.OAuth2.prototype, 'verifyIdToken').mockResolvedValue({ getPayload: () => ({ email: account, email_verified: true }) } as never);
  vi.mocked(handleChatEvent).mockResolvedValue({ text: 'fixture reply' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function invoke(event: unknown, authorization: string | undefined = 'Bearer e30.e30.Zml4dHVyZQ') {
  const req = { method: 'POST', headers: { authorization }, body: event } as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() };
  await rupertChat(req, res as unknown as Response);
  return res;
}

it.each([
  ['missing token', () => body(), '', 401],
  ['wrong operator', () => ({ chat: { ...body().chat, user: { name: 'users/999' } } }), 'Bearer e30.e30.Zml4dHVyZQ', 403],
  ['wrong space', () => ({ chat: { ...body().chat, space: { name: 'spaces/OTHER' } } }), 'Bearer e30.e30.Zml4dHVyZQ', 403],
  ['conflicting event formats', () => ({ ...body(), type: 'MESSAGE' }), 'Bearer e30.e30.Zml4dHVyZQ', 400],
] as const)('%s cannot reach tracing, bot work, configuration or space persistence', async (_label, event, token, status) => {
  const res = await invoke(event(), token);
  expect(res.status).toHaveBeenCalledWith(status);
  for (const effect of [runSpan, handleChatEvent, getConfig, saveRupertChatSpace]) expect(effect).not.toHaveBeenCalled();
});

it('rejects a failed token verification before any bot work', async () => {
  vi.mocked(google.auth.OAuth2.prototype.verifyIdToken).mockRejectedValue(new Error('fixture-secret-token'));
  const res = await invoke(body());
  expect(res.status).toHaveBeenCalledWith(401);
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('fixture-secret-token');
  expect(runSpan).not.toHaveBeenCalled(); expect(handleChatEvent).not.toHaveBeenCalled();
});

it('fails closed without deployment configuration', async () => {
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', '');
  const res = await invoke(body());
  expect(res.status).toHaveBeenCalledWith(503); expect(handleChatEvent).not.toHaveBeenCalled();
});

it('passes only the normalized authorized add-on event to the bot', async () => {
  const res = await invoke(body());
  expect(handleChatEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'MESSAGE', userName: user.name, spaceName: space.name, text: 'hello' }));
  expect(res.json).toHaveBeenCalledWith({ text: 'fixture reply' });
});

it('fails closed for retired classic deployments before tracing or bot work', async () => {
  vi.stubEnv('GCHAT_AUTH_MODE', 'classic-id-token');
  const res = await invoke({ type: 'MESSAGE', user, space, message: body().chat.messagePayload.message });
  expect(res.status).toHaveBeenCalledWith(503);
  expect(runSpan).not.toHaveBeenCalled();
  expect(handleChatEvent).not.toHaveBeenCalled();
});

it('the real bot persists only the authorized welcome space and formats add-on replies', async () => {
  const actual = await vi.importActual<typeof import('../src/gchat/bot')>('../src/gchat/bot');
  const event = { chat: { user, space, addedToSpacePayload: { space } } };
  const verified = await authorizeChatRequest({ headers: { authorization: 'Bearer e30.e30.Zml4dHVyZQ' }, body: event });
  const reply = await actual.handleChatEvent(verified);
  expect(saveRupertChatSpace).toHaveBeenCalledExactlyOnceWith(space.name);
  expect(reply.hostAppDataAction).toBeTruthy();
  expect(getConfig).not.toHaveBeenCalled();
});
