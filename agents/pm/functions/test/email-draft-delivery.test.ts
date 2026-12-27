import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import { FakeLens, lensDeps, text } from './helpers/fake-lens';
import { fakeFirestore } from './helpers/fake-firestore';

const fixture = vi.hoisted(() => ({
  fs: null as ReturnType<typeof fakeFirestore> | null,
  lens: null as ReturnType<typeof lensDeps> | null,
  getThread: vi.fn(),
  headers: vi.fn(),
  draft: vi.fn(),
  modify: vi.fn(),
  send: vi.fn(),
  responseMode: 'automated',
}));
vi.mock('../src/platform/lens-call', async original => {
  const actual = await original<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surface: string, request: Parameters<typeof actual.lensCall>[1]) =>
    actual.lensCall(surface, request, fixture.lens!) };
});
vi.mock('../src/firestore/admin', () => ({
  get admin() { return fixture.fs!.admin; },
  get db() { return fixture.fs!.db; },
}));
vi.mock('firebase-admin', () => ({
  default: { get firestore() { return fixture.fs!.admin.firestore; } },
}));
vi.mock('../src/firestore/config', async original => {
  const actual = await original<typeof import('../src/firestore/config')>();
  return { ...actual, getConfig: async () =>
    ({ ...actual.DEFAULT_CONFIG, responseMode: fixture.responseMode, responseTimingEnabled: false }) };
});
vi.mock('../src/gmail/auth', () => ({
  getGmailApi: () => ({ users: {
    threads: { get: fixture.getThread },
    drafts: { create: fixture.draft },
    messages: { get: fixture.headers, modify: fixture.modify, send: fixture.send },
  } }),
}));
vi.mock('../src/skills/voice-reader', () => ({ loadVoiceSkill: async () => null }));
vi.mock('../src/skills/narrative-reader', () => ({ loadNarrativeSkill: async () => null }));
vi.mock('../src/personas/schema', () => ({ getPersonaDoc: async () => null }));
vi.mock('../src/hil/retriever', () => ({
  fetchFewShotExamples: async () => [],
  buildFewShotSection: () => '',
}));
vi.mock('../src/hil/embeddings', () => ({ buildQueryEmbedText: () => '' }));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

import { createEmailDraft, type DraftInput } from '../src/gmail/drafts';

const INPUT: DraftInput = {
  toEmail: 'contact@example.test', toName: 'Contact', subject: 'Subject',
  emailBody: 'Original request', taskName: 'Task', taskComments: [],
  threadId: 'thread', messageId: 'original', brandId: 'test',
};
const QUEUE = 'pendingAutoSend';
let lens: FakeLens;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-token');
  fixture.fs = fakeFirestore();
  lens = new FakeLens().reply(text('Hi Contact,\n\nThanks.\n\nRobin'));
  fixture.lens = lensDeps(lens);
  fixture.responseMode = 'automated';
  fixture.getThread.mockResolvedValue({ data: { messages: [
    { id: 'prior', payload: {} }, { id: 'original' }, { id: 'outside-context' },
  ] } });
  fixture.headers.mockResolvedValue({ data: { payload: { headers: [{ name: 'Message-ID', value: '<original@example.test>' }] } } });
  fixture.draft.mockResolvedValue({ data: { id: 'gmail-draft' } });
  fixture.modify.mockResolvedValue({});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('keeps an explicitly requested meeting reply in Gmail Drafts under automated mode', async () => {
  const beforeDelivery = vi.fn(async () => {
    expect(lens.requests).toHaveLength(1);
    expect(fixture.draft).not.toHaveBeenCalled();
  });
  const draft = await createEmailDraft({ ...INPUT, meetingStart: '2026-11-30T10:00:00-05:00', forceDraft: true, beforeDelivery });
  expect(beforeDelivery).toHaveBeenCalledOnce();
  expect(fixture.draft).toHaveBeenCalledOnce();
  expect(fixture.draft.mock.calls[0][1]).toEqual({ retry: false });
  expect(fixture.send).not.toHaveBeenCalled();
  expect(fixture.fs!.ids(QUEUE)).toEqual([]);
  expect(draft).toMatchObject({ draftId: 'gmail-draft', delivery: 'draft', autoSent: false });
});

it('queues zero-delay automatic delivery with context captured before generation', async () => {
  const started = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(started);
  fixture.getThread.mockImplementationOnce(async () => {
    clock.mockReturnValue(started + 1_000);
    return { data: { messages: [{ id: 'prior', payload: {} }, { id: 'original' }, { id: 'outside-context' }] } };
  });
  const result = await createEmailDraft(INPUT);
  expect(lens.requests).toHaveLength(1);
  expect(fixture.draft).not.toHaveBeenCalled();
  expect(fixture.send).not.toHaveBeenCalled();
  expect(result).toMatchObject({ delivery: 'scheduled', autoSent: false, draftId: '', draftUrl: '' });
  if (result.delivery !== 'scheduled') throw new Error('Expected queue metadata');
  const queued = fixture.fs!.doc(QUEUE, result.autoSendQueueId);
  expect(queued).toMatchObject({
    status: 'pending', delayMs: 0, contextReadStartedAtMs: started, contextMessageIds: ['prior'], brandId: 'test',
  });
  expect(queued.createdAt.toMillis()).toBe(started + 1_000);
  expect(queued.sendBy.toMillis()).toBe(queued.scheduledAt.toMillis() + 24 * 60 * 60_000);
});

it('keeps a generated reply in Drafts when no usable thread snapshot was returned', async () => {
  fixture.getThread.mockRejectedValueOnce(new Error('Read unavailable'));
  await expect(createEmailDraft(INPUT)).resolves.toMatchObject({ delivery: 'draft', autoSent: false });
  expect(logger.warn).toHaveBeenCalledWith('Automatic reply saved as a draft because thread context was unavailable',
    expect.objectContaining({ threadId: INPUT.threadId, messageId: INPUT.messageId }));
  expect(fixture.fs!.ids(QUEUE)).toEqual([]);
  expect(fixture.send).not.toHaveBeenCalled();
});
