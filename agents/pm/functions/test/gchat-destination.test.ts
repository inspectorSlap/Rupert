import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRupertChatSpace } from '../src/gchat/proactive';

const get = vi.hoisted(() => vi.fn());
vi.mock('../src/firestore/admin', () => ({ db: { doc: () => ({ get }) }, admin: {} }));
beforeEach(() => {
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', 'spaces/APPROVED');
  vi.stubEnv('GCHAT_SPACE_NAME', '');
  get.mockReset().mockResolvedValue({ exists: true, data: () => ({ spaceName: 'spaces/APPROVED' }) });
});
afterEach(() => vi.unstubAllEnvs());

it('uses an approved saved destination', async () => {
  await expect(getRupertChatSpace()).resolves.toBe('spaces/APPROVED');
});
it.each(['spaces/UNAPPROVED', null, {}, 'spaces/APPROVED/nested'])('rejects an old or malformed saved destination %j', async spaceName => {
  get.mockResolvedValue({ exists: true, data: () => ({ spaceName }) });
  await expect(getRupertChatSpace()).resolves.toBeNull();
});
it('allows only an approved environment override, without falling back after an invalid override', async () => {
  vi.stubEnv('GCHAT_SPACE_NAME', 'spaces/UNAPPROVED');
  await expect(getRupertChatSpace()).resolves.toBeNull();
  expect(get).not.toHaveBeenCalled();
  vi.stubEnv('GCHAT_SPACE_NAME', 'spaces/APPROVED');
  await expect(getRupertChatSpace()).resolves.toBe('spaces/APPROVED');
});
it('rejects saved destinations until the deployment allowlist is configured', async () => {
  vi.stubEnv('GCHAT_ALLOWED_SPACE_NAMES', '');
  await expect(getRupertChatSpace()).resolves.toBeNull();
});
