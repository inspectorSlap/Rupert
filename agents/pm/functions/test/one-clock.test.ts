// What PM's chat, his tickets and his counts once said in UTC. The converter itself is tested in agents/life/test/one-clock.test.ts.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../src/firestore/admin', () => ({ get db() { return fs.current.db; }, get admin() { return fs.current.admin; } }));

import { fakeFirestore } from './helpers/fake-firestore';
import { bulkUpdateTasks, queryClickupTasks } from '../src/clickup/bulk';
import { gmailDaysInLocalTime } from '../src/gchat/bot';
import { formatPriorThreadContext } from '../src/gmail/reader';

const at = (iso: string) => String(Date.parse(iso));
const sent = vi.fn(async (_url: string, _init: { body: string }) => new Response('{}'));
beforeEach(() => {
  fs.current = fakeFirestore();
  vi.stubGlobal('fetch', sent.mockClear());
  vi.stubEnv('CLICKUP_API_TOKEN', 'test');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const ticket = (taskId: string, dateCreated: string) =>
  fs.current.db.collection('clickupTasks').doc(taskId).set({ taskId, taskName: taskId, listName: 'Work', status: 'open', assignees: [], dateCreated, dateClosed: null, dueDate: null });

it('a due date is that day, and a due time is that time', async () => {
  await ticket('T1', at('2026-12-01T15:00:00Z'));
  await bulkUpdateTasks({ listName: 'Work' }, { dueDate: '2026-12-23' }, true);
  await bulkUpdateTasks({ listName: 'Work' }, { dueDate: '2026-12-23T17:00:00' }, true);
  expect(sent.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { due_date: Date.parse('2026-12-23T17:00:00Z'), due_date_time: false },   // noon in New York
    { due_date: Date.parse('2026-12-23T22:00:00Z'), due_date_time: true },
  ]);
  await expect(bulkUpdateTasks({ listName: 'Work' }, { dueDate: 'soon' }, true)).rejects.toThrow('not a date');
});

it('a ticket made on New Year\'s Eve in the evening belongs to December', async () => {
  await ticket('eve', at('2027-01-01T01:00:00Z'));
  const count = async (filter: object) => (await queryClickupTasks(filter)).matchedCount;
  expect([await count({ createdBefore: '2027-01-01' }), await count({ createdAfter: '2027-01-01' })]).toEqual([1, 0]);
});

it('a day in a Gmail search starts at local midnight, not California\'s', () => {
  expect(gmailDaysInLocalTime('from:a@example.test after:2026/12/22 before:2026-12-23 newer_than:3d'))
    .toBe(`from:a@example.test after:${Date.parse('2026-12-22T05:00:00Z') / 1000} before:${Date.parse('2026-12-23T05:00:00Z') / 1000} newer_than:3d`);
});

it('an earlier message in a thread is dated on the local clock', () => {
  expect(formatPriorThreadContext([{ author: 'sender', from: 'A', date: 'Wed, 23 Dec 2026 01:30:00 +0000', body: 'Hi', messageId: 'm' }]))
    .toContain('Tuesday, December 22, 2026 at 8:30 PM EST');
});
