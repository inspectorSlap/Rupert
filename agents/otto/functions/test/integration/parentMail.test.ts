import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { notifyParentsCore } from '../../src/services/comms';
import type { NotifyParentsInput } from '../../src/lib/types';

const mock = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../src/lib/email', async original => ({
  ...await original<typeof import('../../src/lib/email')>(),
  sendEmail: mock.send,
}));

const projectId = 'demo-otto-mail-fixture';
const now = new Date('2026-11-20T12:00:00Z');
let app: App;
let db: Firestore;
const input = (over: Partial<NotifyParentsInput> = {}): NotifyParentsInput => ({
  operationId: randomUUID(), to: 'dad', urgency: 'normal', method: 'chat', body: 'Fixture message', ...over,
});

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Parent mail tests require a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId }, 'itest-parent-mail');
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  vi.stubEnv('GMAIL_USER', 'otto@example.test');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'fixture-only');
  vi.stubEnv('OTTO_PARENTS', '{"dad":"dad@example.test","mom":"mom@example.test"}');
  mock.send.mockReset().mockImplementation(async (mail: { to: string[] }) => ({ accepted: mail.to, failed: [] }));
});
afterEach(() => vi.unstubAllEnvs());

it('reserves just three sends under simultaneous contention and never recharges a replay', async () => {
  const sends = Array.from({ length: 5 }, () => input());
  const results = await Promise.allSettled(sends.map(item => notifyParentsCore(db, item, now)));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(3);
  for (const result of results) {
    if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'resource-exhausted' });
  }
  const completed = sends[results.findIndex(result => result.status === 'fulfilled')];
  await expect(notifyParentsCore(db, completed, now)).resolves.toMatchObject({ status: 'accepted', delivered: true });
  expect(mock.send).toHaveBeenCalledTimes(3);
  expect((await db.collection('messages').get()).size).toBe(3);
  await expect(notifyParentsCore(db, input({ urgency: 'emergency', to: 'mom' }), now))
    .resolves.toMatchObject({ recipients: { mom: 'accepted' } });
});

it('fences a single send across concurrent replays and surfaces an expired attempt as unknown', async () => {
  let release!: () => void;
  let start!: () => void;
  const entered = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  mock.send.mockImplementationOnce(async () => {
    start();
    await held;
    throw new Error('connection outcome unknown');
  });

  const operation = input();
  const first = notifyParentsCore(db, operation, now);
  await entered;
  try {
    await expect(notifyParentsCore(db, operation, now)).resolves.toMatchObject({ status: 'pending' });
    await expect(notifyParentsCore(db, { ...operation, body: 'Different message' }, now))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(notifyParentsCore(db, operation, new Date(now.getTime() + 46_000)))
      .resolves.toMatchObject({ status: 'unknown', delivered: false, recipients: { dad: 'unknown' } });
  } finally { release(); }
  await expect(first).resolves.toMatchObject({ status: 'unknown' });
  await expect(notifyParentsCore(db, operation, now)).resolves.toMatchObject({ status: 'unknown' });
  expect(mock.send).toHaveBeenCalledOnce();
  expect((await db.doc(`messages/${operation.operationId}`).get()).get('recipientStatuses')).toEqual({ dad: 'unknown' });
});

it('preserves partial SMTP evidence and a missing recipient without duplicate delivery', async () => {
  mock.send.mockResolvedValueOnce({ accepted: ['dad@example.test'], failed: ['mom@example.test'] });
  const both = input({ to: 'both' });
  const expected = { messageId: both.operationId, delivered: false, status: 'partial', recipients: { dad: 'accepted', mom: 'failed' } };
  await expect(notifyParentsCore(db, both, now)).resolves.toEqual(expected);
  await expect(notifyParentsCore(db, both, now)).resolves.toEqual(expected);
  expect(mock.send).toHaveBeenCalledOnce();
  expect((await db.doc(`messages/${both.operationId}`).get()).get('deliveredAt')).toBeNull();

  vi.stubEnv('OTTO_PARENTS', '{"dad":"dad@example.test","mom":"invalid, other@example.test"}');
  await expect(notifyParentsCore(db, input({ to: 'both' }), now)).resolves.toMatchObject({
    status: 'partial', recipients: expected.recipients,
  });
  expect(mock.send.mock.calls[1][0].to).toEqual(['dad@example.test']);
});

it('uses stored recipients and reply headers and rejects mismatched or raw input', async () => {
  await db.doc('messages/stored-reply').set({
    from: 'mom', participants: ['mom'], conversationId: 'original-thread', emailMessageId: '<mom-msg@example.test>',
  });
  const reply = { replyToMessageId: 'stored-reply', conversationId: 'original-thread' };
  await expect(notifyParentsCore(db, input({ ...reply, to: 'dad' }), now)).rejects.toMatchObject({ code: 'failed-precondition' });
  await expect(notifyParentsCore(db, input({ ...reply, to: 'mom', conversationId: 'forged' }), now))
    .rejects.toMatchObject({ code: 'failed-precondition' });
  await expect(notifyParentsCore(db, { ...input({ to: 'mom' }), inReplyTo: '<injected@example.test>' } as NotifyParentsInput, now))
    .rejects.toMatchObject({ code: 'invalid-argument' });
  expect(mock.send).not.toHaveBeenCalled();

  const correct = input({ ...reply, to: 'mom' });
  await expect(notifyParentsCore(db, correct, now)).resolves.toMatchObject({ status: 'accepted' });
  expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    to: ['mom@example.test'], inReplyTo: '<mom-msg@example.test>', messageId: `<otto-${correct.operationId}@example.test>`,
  }));
  const projected = (await db.doc(`messages/${correct.operationId}`).get()).data();
  expect(projected).toMatchObject({ conversationId: 'original-thread', participants: ['mom'], deliveryStatus: 'accepted' });
});

it('refines expiry only from the original owner’s late SMTP receipt', async () => {
  let start!: () => void;
  let finish!: (receipt: { accepted: string[]; failed: string[] }) => void;
  const entered = new Promise<void>(resolve => { start = resolve; });
  const received = new Promise<{ accepted: string[]; failed: string[] }>(resolve => { finish = resolve; });
  mock.send.mockImplementationOnce(() => { start(); return received; });
  const operation = input();
  const first = notifyParentsCore(db, operation, now);
  await entered;
  try {
    await expect(notifyParentsCore(db, operation, new Date(now.getTime() + 46_000))).resolves.toMatchObject({ status: 'unknown' });
  } finally {
    finish({ accepted: ['dad@example.test'], failed: [] });
  }
  await expect(first).resolves.toMatchObject({ status: 'accepted' });
  await expect(notifyParentsCore(db, operation, now)).resolves.toMatchObject({ status: 'accepted' });
  expect(mock.send).toHaveBeenCalledOnce();
});

it.each([undefined, 'https://meet.google.com/new'])(
  'sends Face Chat with a fresh-meeting link when no shared room is set (%s)',
  async value => {
    vi.stubEnv('OTTO_MEET_URL', value);
    await expect(notifyParentsCore(db, input({ method: 'facechat' }), now))
      .resolves.toMatchObject({ status: 'accepted', recipients: { dad: 'accepted' } });
    expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      html: expect.stringContaining('href="https://meet.google.com/new"'),
    }));
  },
);

it.each(['https://meet.google.com/lookup/example', 'https://example.test/aaa-bbbb-ccc'])(
  'does not send Face Chat for an invalid shared room (%s)',
  async value => {
    vi.stubEnv('OTTO_MEET_URL', value);
    await expect(notifyParentsCore(db, input({ method: 'facechat' }), now))
      .resolves.toMatchObject({ status: 'failed', recipients: { dad: 'failed' } });
    expect(mock.send).not.toHaveBeenCalled();
  },
);

it('emails a configured shared Meet room and blocks a retired reservation', async () => {
  vi.stubEnv('OTTO_MEET_URL', 'https://meet.google.com/aaa-bbbb-ccc');
  await expect(notifyParentsCore(db, input({ method: 'facechat' }), now))
    .resolves.toMatchObject({ status: 'accepted' });
  expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    html: expect.stringContaining('href="https://meet.google.com/aaa-bbbb-ccc"'),
  }));

  let reads = 0;
  const clock = () => {
    if (++reads === 2) vi.stubEnv('OTTO_MEET_URL', 'https://meet.google.com/ddd-eeee-fff');
    return 0;
  };
  const second = input({ method: 'facechat' });
  await expect(notifyParentsCore(db, second, now, clock))
    .resolves.toMatchObject({ status: 'failed', recipients: { dad: 'failed' } });
  await expect(notifyParentsCore(db, second, now)).resolves.toMatchObject({ status: 'failed' });
  expect(mock.send).toHaveBeenCalledOnce();
});

it('persists a definite failure when the attempt deadline passes before SMTP', async () => {
  let reads = 0;
  const clock = () => ++reads === 1 ? 0 : 45_000;
  const operation = input();
  await expect(notifyParentsCore(db, operation, now, clock))
    .resolves.toMatchObject({ status: 'failed', recipients: { dad: 'failed' } });
  await expect(notifyParentsCore(db, operation, now)).resolves.toMatchObject({ status: 'failed' });
  expect(mock.send).not.toHaveBeenCalled();
});

it('settles a send whose worker died mid-flight as unknown once its window passes', async () => {
  const { sweepStuckMailOperations } = await import('../../src/services/comms');
  const operation = input();
  mock.send.mockImplementationOnce(() => new Promise(() => {})); // the instance dies inside SMTP
  void notifyParentsCore(db, operation, now);
  await vi.waitFor(() => expect(mock.send).toHaveBeenCalledOnce());
  expect(await sweepStuckMailOperations(db, now)).toBe(0); // still inside its window
  expect(await sweepStuckMailOperations(db, new Date(now.getTime() + 46_000))).toBe(1);
  const row = (await db.collection('messages').doc(operation.operationId).get()).data();
  expect(row).toMatchObject({ deliveryStatus: 'unknown', recipientStatuses: { dad: 'unknown' } });
  expect((await db.collection('mailOperations').doc(operation.operationId).get()).data())
    .toMatchObject({ phase: 'complete', expired: true });
});
