import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest';

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '') || process.env.GCLOUD_PROJECT !== 'demo-rupert-pm-rules') {
  throw new Error('Run test:operations against the local demo Firestore emulator');
}
vi.mock('../../src/calendar/reader', () => ({
  findCalendarBookingEvent: vi.fn(async () => null),
  createCalendarEvent: vi.fn(async (_event, booking) => {
    await booking.beforeInsert();
    return { id: booking.id, title: 'Fixture', start: '2026-11-20T15:00:00Z', end: '2026-11-20T15:30:00Z', htmlLink: 'https://calendar.invalid' };
  }),
  updateCalendarEventLocation: vi.fn(),
}));
import { db, admin } from '../../src/firestore/admin';
import { claimAutoSend, beginAutoSend, finishAutoSend } from '../../src/firestore/auto-send-queue';
import { claimCompletionDraft, beginCompletionDelivery, abandonCompletionDraft } from '../../src/firestore/completion-draft-claims';
import { approveBooking, runBookingOperation } from '../../src/calendar/booking-operations';
import { createCalendarEvent, findCalendarBookingEvent } from '../../src/calendar/reader';
import { bookedEvents } from '../../src/calendar/booking-claims';
import { appendChatHistory, getChatHistory } from '../../src/firestore/db';
import { getOrCreateTranscriptAnalysis } from '../../src/transcript/analysis-session';
import { pushTranscriptItems } from '../../src/transcript/push';
import { claimJudgeJob, settleJudgeJob, sweepJudgeJobs, JUDGE_JOBS, JUDGE_MAX_ATTEMPTS } from '../../src/judges/queue';

const prefix = `ownership-${randomUUID()}`;
const refs: FirebaseFirestore.DocumentReference[] = [];
const track = (collection: string, id: string) => { const ref = db.collection(collection).doc(id); refs.push(ref); return ref; };
const receipt = { requestId: 'request-fixture', eventId: 'event-fixture', bookedStart: '2026-11-20T15:00:00Z', bookedEnd: '2026-11-20T15:30:00Z', attendeeEmail: 'guest@example.test' };
const now = Date.now();
beforeAll(async () => { await track('settings', 'appConfig').set({ responseMode: 'automated' }); });
beforeEach(() => vi.clearAllMocks());
afterAll(async () => { await Promise.all(refs.map(ref => ref.delete())); await db.terminate(); });
async function queue(suffix: string, extra = {}) {
  const id = `${prefix}-${suffix}`;
  await track('pendingAutoSend', id).set({ status: 'pending', scheduledAt: admin.firestore.Timestamp.fromMillis(now - 1), createdAt: admin.firestore.Timestamp.fromMillis(now - 1000), contextReadStartedAtMs: now - 2000, contextMessageIds: ['original'], raw: 'eA', threadId: 'thread', messageId: 'original', toEmail: 'fixture@example.test', subject: 'Fixture', body: 'Fixture', ...extra });
  track('emailDrafts', `auto-send-${id}`);
  return id;
}
it('real Firestore: concurrent send claims have one owner and stale owners cannot send or finalize', async () => {
  const id = await queue('send');
  const claims = await Promise.all(Array.from({ length: 5 }, () => claimAutoSend(id)));
  const owned = claims.filter(Boolean); expect(owned).toHaveLength(1);
  const winner = owned[0]!;
  expect(await beginAutoSend({ ...winner, owner: 'stale' })).toBeNull();
  expect(await beginAutoSend(winner)).toHaveProperty('attemptMessageId');
  expect(await finishAutoSend({ ...winner, owner: 'stale' }, 'sending', { status: 'sent' })).toBe(false);
  expect(await finishAutoSend(winner, 'sending', { status: 'sent', sentMessageId: 'provider-receipt', deliveryState: { delivery: 'sent', autoSent: true } })).toBe(true);
  expect(await claimAutoSend(id)).toBeNull();
});
it('real Firestore: a judge attempt that lost its job cannot settle it, and spent jobs hide no other', async () => {
  const job = track(JUDGE_JOBS, `${prefix}-z`);
  await job.set({ status: 'queued', attempts: 0, queuedAt: admin.firestore.Timestamp.now() });
  const first = (await claimJudgeJob(job.id))!;
  await job.update({ leaseUntil: admin.firestore.Timestamp.fromMillis(Date.now() - 1) });
  const batch = db.batch();
  for (let i = 0; i < 150; i++) batch.set(track(JUDGE_JOBS, `${prefix}-a${i}`), { status: 'failed', attempts: JUDGE_MAX_ATTEMPTS, error: 'lens down' });
  await batch.commit();
  expect(await sweepJudgeJobs()).toEqual({ requeued: 1, gaveUp: 150 });
  expect(await sweepJudgeJobs()).toEqual({ requeued: 0, gaveUp: 0 });
  const second = (await claimJudgeJob(job.id))!;
  expect(await settleJudgeJob(job.id, second.attemptId, { ok: true, verdictEventId: 'v', score: 8 })).toBe(true);
  expect(await settleJudgeJob(job.id, first.attemptId, { ok: true, verdictEventId: 'v', score: 1 })).toBe(false);
  expect(await settleJudgeJob(job.id, first.attemptId, { ok: false, error: 'late' })).toBe(false);
  expect((await job.get()).data()).toMatchObject({ status: 'done', score: 8, attempts: 2, error: null });
});
it('real Firestore: expired sends are reconciled and never granted a second send', async () => {
  const id = await queue('uncertain', { status: 'sending', owner: 'old', attemptMessageId: 'known@rupert.invalid' });
  const claimed = await claimAutoSend(id); expect(claimed?.status).toBe('checking');
  expect(await beginAutoSend(claimed!)).toBeNull();
});
it('real Firestore: current draft-only policy holds queued work atomically', async () => {
  const id = await queue('policy');
  const claimed = await claimAutoSend(id); expect(claimed).not.toBeNull();
  await db.doc('settings/appConfig').set({ responseMode: 'draft-only' });
  expect(await beginAutoSend(claimed!)).toBeNull();
  expect((await db.doc(`emailDrafts/auto-send-${id}`).get()).get('delivery')).toBe('held');
  await db.doc('settings/appConfig').set({ responseMode: 'automated' });
});
it('real Firestore: concurrent completion claims and pre-effect failure recovery', async () => {
  const key = `${prefix}-completion`; track('operationClaims', `draft__${key}`);
  const claims = await Promise.all([claimCompletionDraft(key), claimCompletionDraft(key)]);
  expect(claims.filter(c => c.state === 'owned')).toHaveLength(1);
  const owner = claims.find(c => c.state === 'owned')!;
  if (owner.state !== 'owned') throw new Error('Missing owner');
  await abandonCompletionDraft(key, 'wrong-owner', true);
  expect((await claimCompletionDraft(key)).state).toBe('already-claimed');
  await abandonCompletionDraft(key, owner.owner, true);
  const second = await claimCompletionDraft(key); expect(second.state).toBe('owned');
  if (second.state !== 'owned') throw new Error('Missing second owner');
  await beginCompletionDelivery(key, second.owner);
  await abandonCompletionDraft(key, second.owner, false);
  expect((await claimCompletionDraft(key)).state).toBe('uncertain');
});
it('real Firestore: concurrent booking approvals and execution produce one calendar attempt', async () => {
  const id = createHash('sha256').update(`${prefix}-booking`).digest('hex'); track('bookingOperations', id);
  const details = { source: 'swarm' as const, calendar: { title: 'Fixture', startTime: receipt.bookedStart, endTime: receipt.bookedEnd }, zoom: 'none' as const };
  await Promise.all(Array.from({ length: 4 }, () => approveBooking(id, 'approval', details, async () => {})));
  await expect(approveBooking(id, 'other-approval', details, async () => {})).rejects.toThrow();
  await Promise.all(Array.from({ length: 4 }, () => runBookingOperation(id, true)));
  expect(createCalendarEvent).toHaveBeenCalledTimes(1);
  expect((await db.doc(`bookingOperations/${id}`).get()).get('event.id')).toBe(id);
  await runBookingOperation(id, true); expect(createCalendarEvent).toHaveBeenCalledTimes(1);
});
it('real Firestore: a lost Calendar receipt is recovered by stable identity without reinsertion', async () => {
  const id = createHash('sha256').update(`${prefix}-recover`).digest('hex'); const ref = track('bookingOperations', id);
  await approveBooking(id, 'approval', { source: 'swarm', calendar: { title: 'Fixture', startTime: receipt.bookedStart, endTime: receipt.bookedEnd }, zoom: 'none' }, async () => {});
  await ref.update({ attempted: true });
  vi.mocked(findCalendarBookingEvent).mockResolvedValueOnce({ id, title: 'Fixture', start: receipt.bookedStart, end: receipt.bookedEnd, htmlLink: 'https://calendar.invalid' });
  await runBookingOperation(id, true);
  expect(createCalendarEvent).not.toHaveBeenCalled(); expect((await ref.get()).get('event.id')).toBe(id);
});

it('real Firestore: canonical transcript identity owns one task across overlapping pushes and rejects another operator', async () => {
  const userId = `${prefix}-transcript`;
  const listKey = `${prefix}-list`;
  await track('clickupLists', listKey).set({ clickupListId: 'fixture-list', sortOrder: 0 });
  const analyzed = { recommended: [{
    id: 'model-generated', title: 'Fixture', description: 'Approved task', priority: 3,
    category: 'action', confidence: 0.9, speaker: 'Fixture', reasoning: 'Fixture',
  }], nearMiss: [], transcriptLength: 1, totalExtracted: 1 } as const;
  const extract = async () => ({ ...analyzed, recommended: [...analyzed.recommended], nearMiss: [] });
  const [a, b] = await Promise.all([
    getOrCreateTranscriptAnalysis(userId, 'Fixture transcript', ['fixture-list'], extract),
    getOrCreateTranscriptAnalysis(userId, 'Fixture transcript', ['fixture-list'], extract),
  ]);
  expect(b).toEqual(a);
  track('transcriptAnalyses', a.sessionId);
  const item = a.recommended[0];
  const opId = createHash('sha256').update(JSON.stringify([userId, a.sessionId, item.id])).digest('hex');
  track('transcriptPushOperations', opId);
  track('transcriptPushLog', opId);
  track('classifications', `transcript_${opId}`);
  const request = {
    auth: { uid: userId, token: {
      email: 'robin.personal@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' },
    } },
    data: { sessionId: a.sessionId, listKey, items: [{ ...item, itemId: item.id }] },
  } as unknown as CallableRequest;
  vi.stubEnv('CLICKUP_API_TOKEN', 'emulator-test-token');
  const provider = vi.fn(async (_url: string, opts?: RequestInit) => opts?.method === 'POST'
    ? Response.json({ id: 'fixture-clickup-task' }) : Response.json({ tasks: [] }));
  vi.stubGlobal('fetch', provider);
  try {
    await expect(pushTranscriptItems.run({ ...request, auth: { ...request.auth!, uid: 'different-fixture-operator' } }))
      .rejects.toMatchObject({ code: 'invalid-argument' });
    const results = await Promise.all([pushTranscriptItems.run(request), pushTranscriptItems.run(request)]);
    expect(results.some(result => result.created[0]?.taskId === 'fixture-clickup-task')).toBe(true);
    expect((await pushTranscriptItems.run(request)).created[0].taskId).toBe('fixture-clickup-task');
    const independent = await getOrCreateTranscriptAnalysis(userId, 'Re-exported transcript', ['fixture-list'], extract);
    track('transcriptAnalyses', independent.sessionId);
    const secondItem = independent.recommended[0];
    track('transcriptPushOperations', createHash('sha256').update(JSON.stringify([userId, independent.sessionId, secondItem.id])).digest('hex'));
    const duplicated = await pushTranscriptItems.run({ ...request, data: { ...request.data, sessionId: independent.sessionId } });
    expect(duplicated.results[0]).toMatchObject({ status: 'duplicate', taskId: 'fixture-clickup-task' });
    expect(provider.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

const exchangePath = fileURLToPath(new URL('../../../../exchange/functions/lib/booking-delivery.js', import.meta.url));
const hasExchange = existsSync(exchangePath);
it.skipIf(!hasExchange)('real Firestore: Exchange callback keys are immutable, fenced, and retryable', async () => {
  const requireExchange = createRequire(exchangePath);
  const exchangeAdmin = requireExchange('firebase-admin');
  if (!exchangeAdmin.apps.length) exchangeAdmin.initializeApp({ projectId: 'demo-rupert-pm-rules' });
  const { claimBookingDelivery, updateBookingDelivery } = requireExchange(exchangePath);
  const key = `${prefix}-exchange`; const commandId = 'booking-result-' + createHash('sha256').update(key).digest('hex'); track('commands', commandId);
  const claims = await Promise.all([claimBookingDelivery(key, receipt, 'production'), claimBookingDelivery(key, receipt, 'production')]);
  expect(claims.filter((c: any) => c.status === 'claimed')).toHaveLength(1);
  const winner = claims.find((c: any) => c.status === 'claimed');
  expect((await claimBookingDelivery(key, { ...receipt, eventId: 'wrong' }, 'production')).status).toBe('conflict');
  await expect(updateBookingDelivery(commandId, 'wrong-owner', { status: 'done' })).rejects.toThrow();
  await updateBookingDelivery(commandId, winner.attemptId, { status: 'dead' });
  const retry = await claimBookingDelivery(key, receipt, 'production'); expect(retry.status).toBe('claimed');
  await expect(updateBookingDelivery(commandId, winner.attemptId, { status: 'done' })).rejects.toThrow();
  await updateBookingDelivery(commandId, retry.attemptId, { status: 'done' });
  expect((await claimBookingDelivery(key, receipt, 'production')).status).toBe('accepted');
  await exchangeAdmin.firestore().terminate();
});

const lifePath = fileURLToPath(new URL('../../../../life/src/swarm/booking-result.ts', import.meta.url));
// Life's code needs Life's packages. They are missing where only PM is installed.
const lifeHere = existsSync(lifePath) && existsSync(fileURLToPath(new URL('../../../../life/node_modules/firebase-admin', import.meta.url)));
it.skipIf(!lifeHere)('real Firestore: Life records one immutable receipt and recovers delivery from its stable feed card', async () => {
  const { acceptBookingResult } = await import(lifePath);
  const input = { ...receipt, requestId: `${prefix}-life` };
  const ref = track('pendingBookings', input.requestId);
  await ref.set({ status: 'confirmed', selectedStart: input.bookedStart, selectedEnd: input.bookedEnd, attendeeEmail: input.attendeeEmail });
  const results = await Promise.allSettled([acceptBookingResult(input), acceptBookingResult(input)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const won = results.find(result => result.status === 'fulfilled');
  if (won?.status !== 'fulfilled') throw new Error('Missing Life owner');
  expect(won.value.notify).toBe(true);
  await expect(acceptBookingResult({ ...input, eventId: 'other-event' })).rejects.toThrow();
  await won.value.finish(false);
  const cardKey = `booking:${input.requestId}:${input.eventId}`;
  const cardId = 'k-' + createHash('sha256').update(cardKey).digest('hex').slice(0, 32);
  await track('feed', cardId).set({ cardKey, source: 'scheduling', title: 'Meeting Booked' });
  const recovered = await acceptBookingResult(input); expect(recovered.notify).toBe(false);
  expect((await ref.get()).get('resultDelivery')).toBe('done');
});
it('real Firestore: a notice and a chat reply landing together are both kept', async () => {
  const space = `${prefix}-space`; track('chatHistory', space);
  await Promise.all(Array.from({ length: 6 }, (_, i) => appendChatHistory(space, i % 2
    ? [{ role: 'assistant', content: `Notice ${i}`, notice: true }]
    : [{ role: 'user', content: `Question ${i}` }, { role: 'assistant', content: `Answer ${i}` }])));
  const kept = (await getChatHistory(space)).map(m => m.content).join(' ');
  for (const text of ['Question 0', 'Answer 0', 'Notice 1', 'Question 2', 'Notice 3', 'Answer 4', 'Notice 5']) expect(kept).toContain(text);
});
it('real Firestore: only a booking that created its event is on record as booked', async () => {
  const event = { id: 'e', title: `${prefix} booked`, start: '2031-01-03T15:00:00Z', end: '2031-01-03T15:30:00Z' };
  const calendar = { title: event.title, timeZone: 'America/New_York', attendees: ['guest@example.test'] };
  await track('bookingOperations', `${prefix}-made`).set({ stage: 'done', calendar, event });
  await track('bookingOperations', `${prefix}-failed`).set({ stage: 'review', calendar: { ...calendar, title: `${prefix} failed` } });
  const titles = (await bookedEvents()).map(e => e.title);
  expect(titles).toContain(`${prefix} booked`);
  expect(titles).not.toContain(`${prefix} failed`);
});
