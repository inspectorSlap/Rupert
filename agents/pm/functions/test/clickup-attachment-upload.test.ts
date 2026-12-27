import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import type { ClassificationResult } from '../src/classifier/classify';
import type { ParsedEmail } from '../src/gmail/reader';
import { createTask } from '../src/clickup/actions';
import { pushTranscriptItems } from '../src/index';
import { transcriptTransactionFixture } from './helpers/transcript-transaction-fixture';

const ledger = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../src/firestore/db', () => ({
  getClickUpListsMap: async () => ({ fixture: { clickupListId: 'list-1' } }),
}));
vi.mock('firebase-admin/firestore', async importOriginal => ({
  ...await importOriginal<typeof import('firebase-admin/firestore')>(),
  getFirestore: ledger.get,
}));
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const firestore = transcriptTransactionFixture();
const fetchMock = vi.fn<typeof fetch>();
const syntheticMarker = Buffer.from('outside-attachment-marker');
const taskUrl = 'https://app.clickup.com/t/task-1';
const attachmentUrl = 'https://api.clickup.com/api/v2/task/task-1/attachment';

const email: ParsedEmail = {
  messageId: 'message-1',
  threadId: 'thread-1',
  subject: 'Fixture email',
  from: 'Fixture sender',
  fromEmail: 'sender@example.test',
  toEmails: [],
  ccEmails: [],
  sender: { brand: 'fixture', name: 'Fixture sender' },
  date: '2026-11-18',
  body: 'Fixture text',
  snippet: 'Fixture text',
  attachments: [],
};
const classification: ClassificationResult = {
  action: 'create',
  label: 'created',
  list: 'fixture',
  task: { title: 'Fixture task', description: 'Fixture description', priority: 3, tags: [] },
  reasoning: 'Fixture classification',
  confidence: 'high',
  meetingRequest: null,
};

beforeEach(() => {
  firestore.reset();
  firestore.seedReview('fixture-session', 'fixture-user', ['fixture-item']);
  ledger.get.mockReturnValue(firestore.db);
  vi.stubEnv('CLICKUP_API_TOKEN', 'test-token');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async (input, options) => {
    const url = String(input);
    if (url.includes('/list/list-1/task?')) return Response.json({ tasks: [], last_page: true });
    if (url.endsWith('/list/list-1/task') && options?.method === 'POST') {
      return Response.json({ id: 'task-1', url: taskUrl });
    }
    if (url === attachmentUrl && options?.method === 'POST') return new Response(null, { status: 200 });
    throw new Error(`Unexpected fixture request to ${url}`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function expectUploads(attachments: { filename: string; mimeType: string; data: Buffer }[]): Promise<void> {
  const uploads = fetchMock.mock.calls.filter(([url]) => url === attachmentUrl);
  expect(uploads).toHaveLength(attachments.length);
  const filenames = [];
  for (const [url, options] of uploads) {
    const form = await new Request(url, options).formData();
    const file = form.get('attachment');
    expect(file).toBeInstanceOf(File);
    if (!(file instanceof File)) throw new Error('Missing attachment file');
    filenames.push(file.name);
    const expected = attachments.find(attachment => attachment.filename === file.name);
    if (!expected) throw new Error(`Unexpected attachment filename: ${file.name}`);
    expect(file.type).toBe(expected.mimeType);
    expect(file.size).toBe(expected.data.length);
    const uploaded = Buffer.from(await file.arrayBuffer());
    expect(uploaded.equals(expected.data)).toBe(true);
    expect(uploaded.includes(syntheticMarker)).toBe(false);
  }
  expect(filenames.sort()).toEqual(attachments.map(attachment => attachment.filename).sort());
}

describe('ClickUp attachment multipart uploads', () => {
  it('uploads exact email bytes for pooled buffers, nonzero-offset slices, and large buffers', async () => {
    const pooled = Buffer.from([0, 1, 128, 255]);
    expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.byteLength);
    const source = Buffer.concat([syntheticMarker, Buffer.from([9, 8, 0, 255]), syntheticMarker]);
    const slice = source.subarray(syntheticMarker.length, source.length - syntheticMarker.length);
    const large = Buffer.alloc(128 * 1024, 0xe1);

    const attachments = [pooled, slice, large].map((data, index) => ({
      data,
      filename: `email-${index}.bin`,
      mimeType: 'application/octet-stream',
      size: data.length,
    }));
    await expect(createTask({ ...email, attachments }, classification)).resolves.toMatchObject({ taskId: 'task-1' });
    await expectUploads(attachments);
  });

  it('uploads exact bytes decoded from approved transcript attachments', async () => {
    const attachments = [Buffer.from([0, 1, 128, 255]), Buffer.alloc(128 * 1024, 0xea)].map((data, index) => ({
      data,
      filename: `transcript-${index}.bin`,
      mimeType: 'application/octet-stream',
    }));
    const request = {
      auth: {
        uid: 'fixture-user',
        token: {
          email: 'robin.personal@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        },
      },
      data: {
        listKey: 'fixture',
        sessionId: 'fixture-session',
        items: [{
          itemId: 'fixture-item',
          title: 'Fixture transcript task',
          description: 'Fixture description',
          priority: 3,
          attachments: attachments.map(attachment => ({ ...attachment, data: attachment.data.toString('base64') })),
        }],
      },
    } as CallableRequest;
    await expect(pushTranscriptItems.run(request)).resolves.toMatchObject({ count: 1, failed: [] });
    await expectUploads(attachments);
  });
});
