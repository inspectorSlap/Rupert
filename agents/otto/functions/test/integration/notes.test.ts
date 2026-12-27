import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { addNoteCore } from '../../src/services/notes';

const project = 'demo-otto';
let app: App;
let db: Firestore;
const submit = (uid: string, note: { body: string; operationId: string }) => addNoteCore(db, uid, { note });

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Local emulator required');
  }
  app = initializeApp({ projectId: project }, 'note-idempotency');
  db = getFirestore(app);
});
afterAll(async () => { if (app) await deleteApp(app); });
beforeEach(async () => {
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  expect(res.ok).toBe(true);
});

it('retries an ambiguously acknowledged save without changing its timestamp', async () => {
  const operationId = randomUUID();
  await submit('device-a', { body: '  Tomorrow’s note ', operationId });
  const saved = (await db.collection('notes').get()).docs[0];
  const retry = await submit('device-a', { body: 'Tomorrow’s note', operationId: operationId.toUpperCase() });
  expect(retry.id).toBe(saved.id);
  const after = await db.collection('notes').get();
  expect(after.size).toBe(1);
  expect(after.docs[0].data()).toEqual({ body: 'Tomorrow’s note', author: 'kid', createdAt: saved.get('createdAt') });
  expect(after.docs[0].updateTime?.isEqual(saved.updateTime!)).toBe(true);
});

it('coalesces concurrent equivalent requests, and scopes the operation to the authenticated device', async () => {
  const input = { body: 'Bring the red bag', operationId: randomUUID() };
  const ids = await Promise.all(Array.from({ length: 3 }, () => submit('device-a', input)));
  expect(new Set(ids.map(result => result.id)).size).toBe(1);
  const other = await submit('device-b', { ...input, body: 'A second note' });
  expect(other.id).not.toBe(ids[0].id);
  expect((await db.collection('notes').get()).size).toBe(2);
});

it('commits one original payload when conflicting callers race on the same operation', async () => {
  const operationId = randomUUID();
  const bodies = ['red', 'blue'];
  const results = await Promise.allSettled(bodies.map(body => submit('device-a', { body, operationId })));
  const winner = results.findIndex(result => result.status === 'fulfilled');
  expect(winner).toBeGreaterThanOrEqual(0);
  expect(results[1 - winner]).toMatchObject({ status: 'rejected', reason: { code: 'already-exists' } });
  const notes = await db.collection('notes').get();
  expect(notes.size).toBe(1);
  expect(notes.docs[0].get('body')).toBe(bodies[winner]);
  await expect(submit('device-a', { body: bodies[1 - winner], operationId })).rejects.toMatchObject({ code: 'already-exists' });
  expect((await notes.docs[0].ref.get()).get('body')).toBe(bodies[winner]);
});

it('rejects legacy and mixed requests without creating a note', async () => {
  const note = { body: 'Fixture note', operationId: randomUUID() };
  await expect(addNoteCore(db, 'device-a', note)).rejects.toMatchObject({ code: 'invalid-argument' });
  await expect(addNoteCore(db, 'device-a', { body: 'Old format', note })).rejects.toMatchObject({ code: 'invalid-argument' });
  expect((await db.collection('notes').get()).empty).toBe(true);
});
