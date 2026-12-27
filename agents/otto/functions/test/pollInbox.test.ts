import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
const tell = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
vi.mock('../src/lib/runtime', () => ({ REGION: 'us-central1', getDb: () => 'fixture-db' }));
vi.mock('../src/lib/jobs', () => ({ scheduledJob: (_name: string, _options: unknown, run: unknown) => run, jobFailed: vi.fn() }));
vi.mock('../src/services/mailTo', () => ({ tellKioskWhoGetsMail: tell }));
vi.mock('../src/services/ingest', () => ({ ingestInboxCore: vi.fn() }));
vi.mock('../src/lib/inbox', () => ({ pollMailbox: vi.fn(async () => ({ scanned: 0, incidents: [] })) }));
vi.mock('../src/lib/mail-auth', () => ({ verifyParentSender: vi.fn() }));

import { pollInbox } from '../src/scheduled/pollInbox';
import { pollMailbox } from '../src/lib/inbox';

const poll = pollInbox as unknown as () => Promise<void>;
beforeEach(() => {
  vi.stubEnv('GMAIL_USER', 'otto@example.test');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'fixture-only');
});
afterEach(() => vi.unstubAllEnvs());

it('says once who has no address, tells the kiosk, and still reads the mail if that fails', async () => {
  vi.stubEnv('OTTO_PARENTS', '{"dad":"dad@example.test"}');
  await poll();
  await poll();
  expect(log.warn.mock.calls).toEqual([[expect.stringContaining('no usable address for "mom"')]]);
  expect(JSON.stringify(log.warn.mock.calls)).not.toContain('@');
  expect(tell).toHaveBeenCalledTimes(2);

  tell.mockRejectedValueOnce(new Error('firestore down'));
  await poll();
  expect(pollMailbox).toHaveBeenCalledTimes(3);
});
