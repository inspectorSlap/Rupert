/** One parent, the usual two, and three: what the child sends, what each answers, and messages from before there was a choice. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import example from '../../src/profile/example.json';

const mock = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../src/lib/email', async original => ({
  ...await original<typeof import('../../src/lib/email')>(),
  sendEmail: mock.send,
}));

const projectId = 'demo-otto-parents';
const now = new Date('2026-11-20T12:00:00Z');
const THREE = [{ id: 'papa', name: 'Papa' }, { id: 'nana', name: 'Nana' }, { id: 'sam', name: 'Sam' }];
const DAD_MOM_NANA = [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }, { id: 'nana', name: 'Nana' }];
let app: App;
let db: Firestore;
let dir: string;

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Parent tests require a loopback Firestore emulator.');
  }
  app = initializeApp({ projectId }, 'itest-parents');
  db = getFirestore(app);
  dir = mkdtempSync(join(tmpdir(), 'otto-parents-'));
});
afterAll(async () => { rmSync(dir, { recursive: true, force: true }); if (app) await deleteApp(app); });
beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  vi.stubEnv('GMAIL_USER', 'otto@example.test');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'fixture-only');
  mock.send.mockReset().mockImplementation(async (mail: { to: string[] }) => ({ accepted: mail.to, failed: [] }));
});
afterEach(() => vi.unstubAllEnvs());

/** Otto as this family set him up. `parents` null: settings from before the choice existed. */
async function otto(parents: { id: string; name: string }[] | null, addresses: Record<string, string>) {
  const { parents: _, ...before } = example;
  const file = join(dir, `${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify({ ...before, ...(parents && { parents }) }));
  vi.stubEnv('RUPERT_OTTO_PROFILE', file);
  vi.stubEnv('OTTO_PARENTS', JSON.stringify(addresses));
  vi.resetModules();
  const { notifyParentsCore } = await import('../../src/services/comms');
  const { ingestInboxCore } = await import('../../src/services/ingest');
  const { parentsForEmail, parentWarnings } = await import('../../src/lib/parents');
  const { tellKioskWhoGetsMail } = await import('../../src/services/mailTo');
  const { sendNudgeCore, getScheduleCore } = await import('../../src/services/adminSchedule');
  let uid = 0;
  return {
    parentWarnings, getScheduleCore,
    sendNudge: (from: string) => sendNudgeCore(db, { context: 'free', from, text: 'Hi' }),
    tellKiosk: () => tellKioskWhoGetsMail(db),
    send: (over: Record<string, unknown>) =>
      notifyParentsCore(db, { operationId: randomUUID(), urgency: 'normal', method: 'chat', body: 'Hello', ...over } as never, now),
    /** An email arrives; the message it became, or why it is not shown. */
    receive: async (fromEmail: string, inReplyTo: string | null = null) => {
      uid += 1;
      const validity = randomUUID();
      await ingestInboxCore(db, 'otto@example.test', {
        signal: new AbortController().signal, uidValidity: validity, lastAvailableUid: uid,
        scan: async () => [{ uid, size: 3, seen: false }], source: async () => Buffer.from('raw'), acknowledge: async () => {},
      }, {
        resolveParents: parentsForEmail, verifyParent: async () => true, readSender: async () => fromEmail,
        parse: async () => ({ messageId: `<${validity}@example.test>`, inReplyTo, fromEmail, subject: 'Re', text: 'Answer', date: now }),
      }, now);
      const shown = (await db.collection('messages').where('emailMessageId', '==', `<${validity}@example.test>`).get()).docs[0];
      return shown ? { id: shown.id, ...shown.data() } as Record<string, any> : null;
    },
  };
}
const sentTo = () => mock.send.mock.calls.map(([mail]) => mail.to);
const stored = async (id: string) => (await db.doc(`messages/${id}`).get()).data()!;

describe('settings from before there was a choice', () => {
  const addresses = { dad: 'dad@example.test', mom: 'mom@example.test', kid: 'kid@example.test' };

  it('send, store and answer as they always did', async () => {
    const o = await otto(null, addresses);
    expect(o.parentWarnings()).toEqual([]);
    const both = await o.send({ to: 'both' });
    expect(both).toMatchObject({ status: 'accepted', recipients: { dad: 'accepted', mom: 'accepted' } });
    expect(sentTo()).toEqual([['dad@example.test', 'mom@example.test']]);
    const row = await stored(both.messageId);
    expect(row).toMatchObject({ to: 'both', participants: ['dad', 'mom'] });
    for (const who of ['dad', 'mom']) {
      const answer = (await o.receive(`${who}@example.test`, row.emailMessageId))!;
      expect(answer).toMatchObject({ from: who, participants: ['dad', 'mom'], conversationId: both.messageId });
      expect(answer).not.toHaveProperty('fromAny');
    }
    expect(await o.receive('stranger@example.test')).toBeNull();
    await expect(o.send({ to: 'nana' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(o.sendNudge('nana')).rejects.toThrow("from must be 'dad', 'mom', or 'otto'");
    await o.sendNudge('mom');
  });

  it('write nothing new where the kiosk reads its settings', async () => {
    const o = await otto(null, addresses);
    await db.doc('appConfig/kiosk').set({ theme: 'day' });
    await o.tellKiosk();
    expect((await db.doc('appConfig/kiosk').get()).data()).toEqual({ theme: 'day' });
  });
});

it('one parent sends and answers', async () => {
  const o = await otto([{ id: 'sam', name: 'Sam' }], { sam: 'sam@example.test' });
  const sent = await o.send({ to: 'sam' });
  expect(sent).toMatchObject({ status: 'accepted', recipients: { sam: 'accepted' } });
  const answer = (await o.receive('sam@example.test', (await stored(sent.messageId)).emailMessageId))!;
  expect(answer).toMatchObject({ from: 'sam', participants: ['sam'], conversationId: sent.messageId });
  await expect(o.send({ to: 'sam', replyToMessageId: answer.id })).resolves.toMatchObject({ status: 'accepted' });
  expect((await o.getScheduleCore(db)).parents).toEqual([{ id: 'sam', name: 'Sam' }]);
});

describe('three parents', () => {
  const addresses = { papa: 'papa@example.test', nana: 'nana@example.test', sam: 'sam@example.test' };

  it('all get a message to everyone, and each can answer it', async () => {
    const o = await otto(THREE, addresses);
    const sent = await o.send({ to: 'both' });
    expect(sentTo()).toEqual([Object.values(addresses)]);
    const row = await stored(sent.messageId);
    expect(row).toMatchObject({ to: 'both', participants: ['papa', 'nana', 'sam'] });
    for (const { id } of THREE) {
      expect(await o.receive(`${id}@example.test`, row.emailMessageId)).toMatchObject({ from: id, participants: ['papa', 'nana', 'sam'] });
    }
  });

  it('can be written to in twos, and only to those in the conversation', async () => {
    const o = await otto(THREE, addresses);
    const sent = await o.send({ to: 'both', people: ['sam', 'papa'] });
    expect(sentTo()).toEqual([['papa@example.test', 'sam@example.test']]);
    expect(await stored(sent.messageId)).toMatchObject({ participants: ['papa', 'sam'] });
    const reply = { replyToMessageId: sent.messageId };
    await expect(o.send({ ...reply, to: 'both' })).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(o.send({ ...reply, to: 'both', people: ['papa', 'nana'] })).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(o.send({ ...reply, to: 'both', people: ['papa', 'sam'] })).resolves.toMatchObject({ status: 'accepted' });
    for (const bad of [{ to: 'papa', people: ['papa', 'sam'] }, { to: 'both', people: ['papa'] }, { to: 'both', people: ['papa', 'mom'] }, { to: 'both', people: ['papa', 'papa'] }]) {
      await expect(o.send(bad)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
  });

  it('one without an address is not offered, and the log says who, never an address', async () => {
    const o = await otto(THREE, { papa: 'papa@example.test', nana: 'not an address', sam: 'sam@example.test', mom: 'mom@example.test' });
    expect(o.parentWarnings()).toEqual([
      'OTTO_PARENTS has no usable address for "nana", so the kiosk doesn\'t offer them',
      'OTTO_PARENTS has "mom", who isn\'t in the settings\' parents',
    ]);
    const kiosk = db.doc('appConfig/kiosk');
    await o.tellKiosk();
    expect((await kiosk.get()).exists).toBe(false); // nothing set up yet
    await kiosk.set({ theme: 'day' });
    await o.tellKiosk();
    expect((await kiosk.get()).data()).toEqual({ theme: 'day', mailTo: ['papa', 'sam'] });
    vi.stubEnv('OTTO_PARENTS', JSON.stringify(addresses));
    await o.tellKiosk();
    expect((await kiosk.get()).get('mailTo')).toEqual(['papa', 'nana', 'sam']);
  });
});

it("a third parent is never brought into the first two's old messages", async () => {
  const o = await otto(DAD_MOM_NANA, { dad: 'dad@example.test', mom: 'mom@example.test', nana: 'nana@example.test' });
  await db.doc('messages/old').set({ from: 'otto-device', to: 'both', emailMessageId: '<old@example.test>' }); // no participants, as the first ones were stored
  await db.doc('messages/later').set({ from: 'otto-device', to: 'both', participants: ['dad', 'mom'], emailMessageId: '<later@example.test>' });
  for (const id of ['old', 'later']) {
    expect(await o.receive('mom@example.test', `<${id}@example.test>`)).toMatchObject({ from: 'mom', participants: ['dad', 'mom'], conversationId: id });
    expect(await o.receive('nana@example.test', `<${id}@example.test>`)).toBeNull();
    await expect(o.send({ to: 'both', replyToMessageId: id })).rejects.toMatchObject({ code: 'failed-precondition' });
  }
  await o.send({ to: 'both', people: ['dad', 'mom'], replyToMessageId: 'old' });
  expect(sentTo()).toEqual([['dad@example.test', 'mom@example.test']]);
});

it('someone taken off the list gets nothing more, and the others keep the conversation', async () => {
  await db.doc('messages/old').set({ from: 'otto-device', to: 'both', participants: ['dad', 'mom'], emailMessageId: '<old@example.test>' });
  const o = await otto([{ id: 'dad', name: 'Papa' }], { dad: 'dad@example.test', mom: 'mom@example.test' });
  expect(await o.receive('mom@example.test', '<old@example.test>')).toBeNull();
  expect(await o.receive('dad@example.test', '<old@example.test>')).toMatchObject({ from: 'dad', participants: ['dad'], conversationId: 'old' });
  await o.send({ to: 'dad', replyToMessageId: 'old' });
  expect(sentTo()).toEqual([['dad@example.test']]);
});

it('two who share an address get one email, and an answer says who it is from only when that is known', async () => {
  const o = await otto(null, { dad: 'home@example.test', mom: 'home@example.test' });
  const both = await o.send({ to: 'both' });
  expect(both).toMatchObject({ status: 'accepted', recipients: { dad: 'accepted', mom: 'accepted' } });
  const toMom = await o.send({ to: 'mom' });
  expect(sentTo()).toEqual([['home@example.test'], ['home@example.test']]);

  const either = { from: 'dad', fromAny: ['dad', 'mom'], participants: ['dad', 'mom'] };
  expect(await o.receive('home@example.test', (await stored(both.messageId)).emailMessageId)).toMatchObject(either);
  const fresh = (await o.receive('home@example.test'))!;
  expect(fresh).toMatchObject(either);
  await expect(o.send({ to: 'both', replyToMessageId: fresh.id })).resolves.toMatchObject({ status: 'accepted' });

  const moms = (await o.receive('home@example.test', (await stored(toMom.messageId)).emailMessageId))!;
  expect(moms).toMatchObject({ from: 'mom', participants: ['mom'] });
  expect(moms).not.toHaveProperty('fromAny');
});
