import { createHash } from 'node:crypto';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { INBOX_RAW_MAX_BYTES, MailParseTimeout, type InboxMetadata, type InboxSession, type InboundEmail } from '../../src/lib/inbox';
import { INBOX_MAX_ATTEMPTS, INBOX_START_WINDOW, ingestInboxCore } from '../../src/services/ingest';

const account = 'fixture@otto.test';
const validity = '777';
const now = new Date('2026-11-19T13:00:00Z');
const retryTime = new Date(now.getTime() + 120_000);
const signal = new AbortController().signal;
const projectId = 'demo-otto';
let app: App;
let db: Firestore;

const hash = (...parts: (string | number)[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const cursor = (epoch = validity) => db.collection('mailInbox').doc(hash(account, 'INBOX', epoch));
const messageKey = (uid: number, epoch = validity) => hash(cursor(epoch).id, uid);
const receipt = (uid: number, epoch = validity) => cursor(epoch).collection('receipts').doc(messageKey(uid, epoch));
const pending = (uid: number, epoch = validity) => cursor(epoch).collection('pending').doc(messageKey(uid, epoch));
const wall = (uid: number, epoch = validity) => db.collection('messages').doc(`email-${messageKey(uid, epoch)}`);

function mailbox(uids: number[], epoch = validity, seen: number[] = []) {
  const metadata: InboxMetadata[] = uids.map(uid => ({ uid, size: 3, seen: seen.includes(uid) }));
  return {
    metadata,
    signal,
    uidValidity: epoch,
    lastAvailableUid: Math.max(0, ...uids),
    scan: vi.fn(async (first: number, last: number) => metadata.filter(({ uid }) => uid >= first && uid <= last)),
    source: vi.fn(async ({ uid }: InboxMetadata): Promise<Buffer | 'oversized'> => Buffer.from(String(uid))),
    acknowledge: vi.fn(async (_uid: number) => {}),
  } satisfies InboxSession & { metadata: InboxMetadata[] };
}

function email(uid: number, overrides: Partial<InboundEmail> = {}): InboundEmail {
  return {
    messageId: `<mail-${uid}@fixture.test>`,
    inReplyTo: null,
    fromEmail: 'dad@fixture.test',
    subject: 'A local test',
    text: `Message ${uid}`,
    date: now,
    ...overrides,
  };
}

function dependencies() {
  return {
    resolveParents: (address: string) => address === 'dad@fixture.test' ? ['dad'] : address === 'mom@fixture.test' ? ['mom'] : [],
    verifyParent: vi.fn(async (_raw: Buffer, _expected: string) => true),
    parse: vi.fn(async (raw: Buffer) => email(Number(raw.toString()))),
    readSender: vi.fn(async (_raw: Buffer) => 'dad@fixture.test'),
  };
}

beforeAll(() => {
  if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Inbox durability tests require a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId }, 'inbox-durability');
  db = getFirestore(app);
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(['messages', 'mailInbox'].map(collection => db.recursiveDelete(db.collection(collection))));
});
afterAll(async () => { if (app) await deleteApp(app); });

it('writes one durable identity per UID and generation despite RFC Message-ID collisions or concurrency', async () => {
  const session = mailbox([1, 2, 3]);
  const deps = dependencies();
  deps.parse.mockImplementation(async raw => {
    const uid = Number(raw.toString());
    return email(uid, { messageId: uid === 3 ? null : '<same-id@fixture.test>' });
  });
  await Promise.all([
    ingestInboxCore(db, account, session, deps, now),
    ingestInboxCore(db, account, session, deps, now),
  ]);
  expect((await db.collection('messages').get()).size).toBe(3);
  expect((await wall(1).get()).data()?.body).toBe('Message 1');
  expect((await wall(2).get()).data()?.body).toBe('Message 2');
  expect((await wall(3).get()).data()?.emailMessageId).toBeNull();
  expect((await cursor().get()).data()?.throughUid).toBe(3);
  await ingestInboxCore(db, account, mailbox([1], '778'), dependencies(), now);
  expect((await cursor('778').get()).data()?.throughUid).toBe(1);
  expect((await wall(1, '778').get()).exists).toBe(true);
  expect((await db.collection('messages').get()).size).toBe(4);
});

it('does not acknowledge a failed display transaction and later UIDs continue beyond a durably queued retry', async () => {
  const deps = dependencies();
  const session = mailbox([1, 2]);
  // The first transaction saves the new cursor's start; the second (message 1's display) fails.
  const runTransaction = db.runTransaction.bind(db);
  vi.spyOn(db, 'runTransaction')
    .mockImplementationOnce(((fn: never) => runTransaction(fn)) as never)
    .mockRejectedValueOnce(new Error('fixture write failure'));
  session.acknowledge.mockImplementation(async uid => {
    expect((await receipt(uid).get()).exists).toBe(true);
    expect((await wall(uid).get()).exists).toBe(true);
  });
  const result = await ingestInboxCore(db, account, session, deps, now);
  expect(result).toMatchObject({ displayed: 1, deferred: 1, throughUid: 2 });
  expect(session.acknowledge.mock.calls).toEqual([[2]]);
  expect((await pending(1).get()).data()?.uid).toBe(1);

  const followup = mailbox([1, 2, 3]);
  await ingestInboxCore(db, account, followup, deps, retryTime);
  expect(followup.acknowledge.mock.calls).toEqual([[1], [3]]);
  expect((await wall(1).get()).exists).toBe(true);
  expect((await pending(1).get()).exists).toBe(false);
});

it('leaves the checkpoint before a UID when even its retry record cannot be persisted', async () => {
  const deps = dependencies();
  deps.verifyParent.mockImplementationOnce(async () => { throw new Error('temporary DNS failure'); });
  const queued = pending(1);
  const prototype = Object.getPrototypeOf(queued) as typeof queued;
  const set = prototype.set;
  vi.spyOn(prototype, 'set').mockImplementation(function (this: typeof queued, ...args: Parameters<typeof set>) {
    if (this.path === queued.path) return Promise.reject(new Error('fixture retry write failure'));
    return set.apply(this, args);
  });
  const session = mailbox([1, 2]);
  expect(await ingestInboxCore(db, account, session, deps, now)).toMatchObject({ deferred: 1, throughUid: 0 });
  expect(session.acknowledge.mock.calls).toEqual([[2]]);
  expect((await cursor().get()).data()?.throughUid).toBe(0); // only the saved start
  expect((await receipt(2).get()).exists).toBe(true);
  vi.restoreAllMocks();
  const followup = mailbox([1, 2]);
  expect(await ingestInboxCore(db, account, followup, deps, retryTime)).toMatchObject({ displayed: 1, throughUid: 2 });
  expect(followup.source).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ uid: 1 }));
});

it('quarantines oversized, malformed, and spoofed records independently and retries transient verification', async () => {
  const session = mailbox([1, 2, 3, 4, 5]);
  session.source.mockImplementationOnce(async () => 'oversized');
  const deps = dependencies();
  deps.readSender.mockImplementationOnce(async () => { throw new Error('bad MIME header'); });
  deps.verifyParent.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('DNS outage'));
  expect(await ingestInboxCore(db, account, session, deps, now))
    .toMatchObject({ scanned: 5, displayed: 1, skipped: 3, deferred: 1, throughUid: 5 });
  for (const [uid, outcome] of [[1, 'oversized'], [2, 'malformed'], [3, 'unverified-sender'], [5, 'displayed']] as const) {
    expect((await receipt(uid).get()).data()).toEqual(expect.objectContaining({ uid, outcome }));
  }
  expect((await receipt(4).get()).exists).toBe(false);
  expect((await pending(4).get()).data()?.uid).toBe(4);
  expect(session.acknowledge.mock.calls).toEqual([[1], [2], [3], [5]]);
  expect(deps.parse).toHaveBeenCalledExactlyOnceWith(Buffer.from('5'), signal);
  expect((await db.collection('messages').get()).size).toBe(1);
});

it('retries a failed Seen acknowledgement using the receipt without reprocessing MIME', async () => {
  const failed = mailbox([1]);
  failed.acknowledge.mockRejectedValue(new Error('IMAP disconnected'));
  await ingestInboxCore(db, account, failed, dependencies(), now);
  expect((await wall(1).get()).exists).toBe(true);
  expect((await pending(1).get()).exists).toBe(true);
  const replay = mailbox([1]);
  await ingestInboxCore(db, account, replay, dependencies(), retryTime);
  expect(replay.source).not.toHaveBeenCalled();
  expect(replay.acknowledge.mock.calls).toEqual([[1]]);
  expect((await pending(1).get()).exists).toBe(false);
});

it('starts a new cursor just behind the newest UID and reconciles matching Seen legacy rows there', async () => {
  const total = INBOX_START_WINDOW + 5;
  const first = total - INBOX_START_WINDOW + 1;
  await db.doc(`messages/email-mail${first}fixturetest`).set({
    source: 'email', from: 'dad', emailMessageId: `<mail-${first}@fixture.test>`, body: `Message ${first}`,
  });
  const session = mailbox(Array.from({ length: total }, (_, i) => i + 1), validity, [first, first + 1]);
  expect(await ingestInboxCore(db, account, session, dependencies(), now))
    .toMatchObject({ displayed: INBOX_START_WINDOW - 1, skipped: 1, scanned: INBOX_START_WINDOW, throughUid: total });
  expect((await receipt(first).get()).data()?.outcome).toBe('already-displayed');
  expect((await wall(first).get()).exists).toBe(false);
  expect((await wall(first + 1).get()).exists).toBe(true);
  // The mailbox's history before the window is never read.
  expect((await receipt(1).get()).exists).toBe(false);
  expect(session.scan.mock.calls).toEqual([[first, total]]);
  expect(await ingestInboxCore(db, account, session, dependencies(), now)).toMatchObject({ scanned: 0, throughUid: total });
});

it('saves a new cursor\'s start before processing, so a failed first save never slides the window', async () => {
  const total = INBOX_START_WINDOW + 5;
  const first = mailbox(Array.from({ length: total }, (_, i) => i + 1));
  const deps = dependencies();
  // Every message fails and even its retry record can't be written: the poll saves no progress.
  deps.verifyParent.mockRejectedValue(new Error('DNS outage'));
  const queued = pending(total - INBOX_START_WINDOW + 1);
  const prototype = Object.getPrototypeOf(queued) as typeof queued;
  const set = prototype.set;
  vi.spyOn(prototype, 'set').mockImplementation(function (this: typeof queued, ...args: Parameters<typeof set>) {
    if (this.path.includes('/pending/')) return Promise.reject(new Error('fixture retry write failure'));
    return set.apply(this, args);
  });
  await ingestInboxCore(db, account, first, deps, now);
  vi.restoreAllMocks();
  expect((await cursor().get()).data()?.throughUid).toBe(total - INBOX_START_WINDOW);
  // Five more messages arrive; the next poll still starts where the first one did.
  const later = mailbox(Array.from({ length: total + 5 }, (_, i) => i + 1));
  await ingestInboxCore(db, account, later, dependencies(), retryTime);
  expect(later.scan.mock.calls[0]).toEqual([total - INBOX_START_WINDOW + 1, total + 5]);
});

it('retries a parser timeout instead of calling the message malformed', async () => {
  const deps = dependencies();
  deps.parse.mockRejectedValueOnce(new MailParseTimeout());
  expect(await ingestInboxCore(db, account, mailbox([1]), deps, now)).toMatchObject({ deferred: 1, displayed: 0 });
  expect((await receipt(1).get()).exists).toBe(false);
  expect((await pending(1).get()).data()).toMatchObject({ uid: 1, attempts: 1, lastFailure: 'parse-timeout' });
  expect(await ingestInboxCore(db, account, mailbox([1]), deps, retryTime)).toMatchObject({ displayed: 1 });
});

it('quarantines a message that keeps failing, with a logged reason, after backing off', async () => {
  const deps = dependencies();
  deps.verifyParent.mockRejectedValue(new Error('DNS outage'));
  let at = now;
  for (let attempt = 1; attempt < INBOX_MAX_ATTEMPTS; attempt++) {
    const result = await ingestInboxCore(db, account, mailbox([1]), deps, at);
    expect(result).toMatchObject({ deferred: 1, incidents: [] });
    const queued = (await pending(1).get()).data()!;
    expect(queued.attempts).toBe(attempt);
    at = queued.retryAfter.toDate();
  }
  const session = mailbox([1]);
  const last = await ingestInboxCore(db, account, session, deps, at);
  expect(last.incidents).toEqual([{ uid: 1, outcome: 'quarantined', reason: `error after ${INBOX_MAX_ATTEMPTS} tries` }]);
  expect((await receipt(1).get()).data()).toMatchObject({ outcome: 'quarantined', reason: 'error' });
  expect((await pending(1).get()).exists).toBe(false);
  expect(session.acknowledge.mock.calls).toEqual([[1]]);
});

it('reports why a parent-address message was not shown', async () => {
  const deps = dependencies();
  deps.verifyParent.mockResolvedValueOnce({ verified: false, reason: 'domain' } as never);
  const result = await ingestInboxCore(db, account, mailbox([1]), deps, now);
  expect(result.incidents).toEqual([{ uid: 1, parent: 'dad', outcome: 'unverified-sender', reason: 'domain' }]);
  expect((await receipt(1).get()).data()).toMatchObject({ outcome: 'unverified-sender', reason: 'domain' });
});

it('keeps original participants for authentic replies and quarantines foreign or failed recipients', async () => {
  await db.doc('messages/sent-both').set({
    from: 'otto-device', to: 'both', participants: ['dad', 'mom'], emailMessageId: '<both@otto.test>',
    recipientStatuses: { dad: 'accepted', mom: 'failed' }, conversationId: 'family-thread',
  });
  await db.doc('messages/sent-dad').set({
    from: 'otto-device', to: 'dad', participants: ['dad'], emailMessageId: '<dad@otto.test>', conversationId: 'dad-thread',
  });
  const deps = dependencies();
  deps.readSender.mockImplementation(async raw => raw.toString() === '1' ? 'dad@fixture.test' : 'mom@fixture.test');
  deps.parse.mockImplementation(async raw => {
    const uid = Number(raw.toString());
    return email(uid, {
      fromEmail: uid === 1 ? 'dad@fixture.test' : 'mom@fixture.test',
      inReplyTo: uid === 4 ? null : uid === 3 ? '<dad@otto.test>' : '<both@otto.test>',
    });
  });
  await ingestInboxCore(db, account, mailbox([1, 2, 3, 4]), deps, now);
  expect((await wall(1).get()).data()).toMatchObject({ conversationId: 'family-thread', participants: ['dad', 'mom'] });
  expect((await receipt(2).get()).data()?.outcome).toBe('foreign-or-ambiguous-thread');
  expect((await receipt(3).get()).data()?.outcome).toBe('foreign-or-ambiguous-thread');
  expect((await wall(4).get()).data()).toMatchObject({ from: 'mom', participants: ['mom'], conversationId: wall(4).id });
});


it('uses one aggregate raw-byte budget for queued retries and new mail', async () => {
  const deps = dependencies();
  deps.verifyParent.mockRejectedValueOnce(new Error('DNS unavailable'));
  await ingestInboxCore(db, account, mailbox([1]), deps, now);
  const session = mailbox([1, 2, 3, 4, 5]);
  session.metadata.forEach(msg => { msg.size = INBOX_RAW_MAX_BYTES; });
  expect(await ingestInboxCore(db, account, session, deps, retryTime))
    .toMatchObject({ displayed: 3, budgetDeferred: 2, throughUid: 3 });
  expect(session.source.mock.calls.map(([msg]) => msg.uid)).toEqual([1, 2, 3]);
  expect((await wall(4).get()).exists).toBe(false);
  expect(await ingestInboxCore(db, account, session, deps, retryTime))
    .toMatchObject({ displayed: 2, budgetDeferred: 0, throughUid: 5 });
});

it('does not do full MIME parsing for unknown or unverified senders', async () => {
  const deps = dependencies();
  deps.readSender.mockResolvedValueOnce('stranger@fixture.test');
  deps.verifyParent.mockResolvedValueOnce(false);
  const session = mailbox([1, 2]);
  expect(await ingestInboxCore(db, account, session, deps, now)).toMatchObject({ displayed: 0, skipped: 2 });
  expect(deps.verifyParent).toHaveBeenCalledExactlyOnceWith(Buffer.from('2'), 'dad@fixture.test');
  expect(deps.parse).not.toHaveBeenCalled();
  expect((await receipt(1).get()).data()?.outcome).toBe('unknown-sender');
  expect((await receipt(2).get()).data()?.outcome).toBe('unverified-sender');
});
