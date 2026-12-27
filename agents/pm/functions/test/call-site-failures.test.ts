import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const lens = vi.hoisted(() => ({ deps: null as any }));
vi.mock('../src/platform/lens-call', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/platform/lens-call')>();
  return { ...actual, lensCall: (surfaceId: any, req: any) => actual.lensCall(surfaceId, req, lens.deps) };
});
vi.mock('../src/firestore/admin', () => ({ db: { runTransaction: async () => false, collection: () => ({ doc: () => ({}) }) }, admin: {} }));
vi.mock('../src/firestore/config', () => ({
  getConfig: async () => ({ classificationModel: 'claude-sonnet-5', chatModel: 'claude-sonnet-5', emergencyMonitoringAddresses: [] }),
}));
vi.mock('../src/firestore/traces', () => ({ saveTrace: vi.fn(async () => {}) }));
vi.mock('../src/firestore/traces_v2', () => ({ runSpan: (_o: unknown, fn: () => unknown) => fn() }));
vi.mock('../src/firestore/db', () => ({ getClickUpListsMap: async () => ({}) }));
vi.mock('../src/gmail/labeler', () => ({ moveToFolder: vi.fn(async () => {}), applyFilterLabel: vi.fn(async () => {}) }));
vi.mock('../src/gchat/proactive', () => ({ sendProactiveChatMessage: vi.fn(async () => {}) }));
vi.mock('../src/calendar/scheduling-lessons', () => ({ getSchedulingLessons: async () => [], formatLessonsForPrompt: () => '' }));
vi.mock('../src/calendar/scheduling-grounding', () => ({
  assembleSchedulingGrounding: () => ({ 'grounding.requester': 'r', 'grounding.meeting_purpose': 'p', 'grounding.raw_constraint': 'c' }),
  toOperatorISO: (s: string) => s,
}));
vi.mock('../src/reconciliation/prompts', () => ({ formatThreadHistory: () => '', buildReconciliationPrompt: () => ({ system: 'S', user: 'U' }) }));

import { FakeLens, lensDeps, overloaded, text, toolCall, type LensReply } from './helpers/fake-lens';
import { GMAIL_LABELS } from '../src/config';
import { moveToFolder, applyFilterLabel } from '../src/gmail/labeler';
import { sendProactiveChatMessage } from '../src/gchat/proactive';
import { saveTrace } from '../src/firestore/traces';
import { processEmergencyMonitoring } from '../src/filter/emergency-monitor';
import { writeTicketComment, writeTicketDescription } from '../src/clickup/ticket-writer';
import { generateTaskForList } from '../src/classifier/classify';
import { decideScheduling } from '../src/calendar/scheduling-producer';
import { parseDateConstraintWithFallback } from '../src/calendar/date-parser';
import { classifySms } from '../src/sms/classifier';
import { getReconciliationAnalysis } from '../src/reconciliation/analyzer';

const EMAIL = {
  messageId: 'm-1', threadId: 't-1', subject: 'Subject', from: 'Sender <sender@example.com>', fromEmail: 'sender@example.com',
  toEmails: ['a@example.com'], ccEmails: [], body: 'Body', snippet: 'Body', date: 'today', sender: { brand: 'b1' },
} as any;

const FAILED: Array<[string, LensReply, string]> = [
  ['an unreachable lens', { network: 'ECONNRESET' }, 'ECONNRESET'],
  ['a lens 500', { http: 500, error: 'lens exploded' }, 'lens exploded'],
  ['a vendor failure', overloaded(529), 'overloaded_error'],
];
const UNUSABLE: Array<[string, LensReply]> = [
  ['an empty reply', { content: [], stopReason: 'max_tokens' }],
  ['a tool call where text was asked for', toolCall('something', { a: 1 })],
];

let fake: FakeLens;
const answers = (...replies: LensReply[]) => fake.reply(...replies);

beforeEach(() => {
  vi.clearAllMocks();
  process.env['HOLONOGRAPH_AGENT_TOKEN'] = 'tok';
  fake = new FakeLens();
  lens.deps = lensDeps(fake);
});
afterEach(() => { delete process.env['HOLONOGRAPH_AGENT_TOKEN']; });

describe('emergency monitoring: a critical alert must never be archived on a failure', () => {
  const expectFlagged = () => {
    expect(moveToFolder).not.toHaveBeenCalled();
    expect(applyFilterLabel).toHaveBeenCalledWith('m-1', GMAIL_LABELS.monitor);
    expect(sendProactiveChatMessage).toHaveBeenCalledTimes(1);
  };

  it.each(FAILED)('%s flags it and tells Robin', async (_n, reply) => {
    answers(reply);
    await processEmergencyMonitoring(EMAIL);
    expectFlagged();
  });

  it.each(UNUSABLE)('%s flags it and tells Robin', async (_n, reply) => {
    answers(reply);
    await processEmergencyMonitoring(EMAIL);
    expectFlagged();
  });

  it('prose flags it and tells Robin', async () => {
    answers(text('This looks routine to me.'));
    await processEmergencyMonitoring(EMAIL);
    expectFlagged();
  });

  it('a verdict of the wrong shape flags it and tells Robin', async () => {
    answers(text('{"isEmergency":"perhaps"}'));
    await processEmergencyMonitoring(EMAIL);
    expectFlagged();
  });

  it('only a real routine verdict archives', async () => {
    answers(text('{"isEmergency":false,"category":"routine","reasoning":"a receipt"}'));
    await processEmergencyMonitoring(EMAIL);
    expect(moveToFolder).toHaveBeenCalledWith('m-1', GMAIL_LABELS.spamMonitored);
    expect(sendProactiveChatMessage).not.toHaveBeenCalled();
  });

  it('a real critical verdict flags it', async () => {
    answers(text('{"isEmergency":true,"category":"outage","reasoning":"site down"}'));
    await processEmergencyMonitoring(EMAIL);
    expectFlagged();
  });
});

describe('the ticket writers: a throw is what stops a blank ticket', () => {
  const writers: Array<[string, () => Promise<unknown>]> = [
    ['description', () => writeTicketDescription(EMAIL, 'List', 'Title')],
    ['comment', () => writeTicketComment(EMAIL, 'Title')],
    ['generated task', () => generateTaskForList(EMAIL, 'list-1' as any, 'List')],
  ];

  describe.each(writers)('the %s', (_name, write) => {
    it.each(FAILED)('%s throws', async (_n, reply, message) => {
      answers(reply);
      await expect(write()).rejects.toThrow(message);
      expect(saveTrace).not.toHaveBeenCalled();
    });

    it.each(UNUSABLE)('%s throws, with a reason a reader can use', async (_n, reply) => {
      answers(reply);
      await expect(write()).rejects.toThrow(/Unexpected response type/);
      expect(saveTrace).not.toHaveBeenCalled();
    });

    it('prose throws', async () => {
      answers(text('Sorry, I cannot write that.'));
      await expect(write()).rejects.toThrow('Cannot parse JSON');
    });

    it('JSON of the wrong shape throws', async () => {
      answers(text('{"nope":true}'));
      await expect(write()).rejects.toThrow('schema validation');
    });
  });
});

describe('the scheduling producer: no decision falls back to the deterministic scorer', () => {
  const slot = { start: '2030-01-07T15:00:00Z', end: '2030-01-07T15:30:00Z' };
  const input = { email: EMAIL, meetingReq: {}, events: [], resolved: {}, userPrefs: {}, clientPrefs: null, pendingStack: [], cleanPool: [slot], tz: 'UTC' } as any;
  const decision = (over: Record<string, unknown>) => toolCall('report_scheduling_decision', { intent: 'propose', proposed_times: [slot.start], surface_now: true, target_meeting_id: null, request_type: 'general', rationale: 'r', ...over });

  it.each(FAILED)('%s → null', async (_n, reply) => {
    answers(reply);
    await expect(decideScheduling(input)).resolves.toBeNull();
  });

  it.each([['an empty reply', { content: [] }], ['prose', text('Tuesday works.')]] as Array<[string, LensReply]>)('%s → null', async (_n, reply) => {
    answers(reply);
    await expect(decideScheduling(input)).resolves.toBeNull();
  });

  it('a proposal with no time from the pool → null, never an invented slot', async () => {
    answers(decision({ proposed_times: ['2030-01-08T09:00:00Z'] }));
    await expect(decideScheduling(input)).resolves.toBeNull();
  });

  it('a hold with no times is still a decision', async () => {
    answers(decision({ intent: 'hold', proposed_times: [] }));
    await expect(decideScheduling(input)).resolves.toMatchObject({ intent: 'hold', proposedSlots: [] });
  });

  it('keeps only the pool\'s times from a real proposal', async () => {
    answers(decision({ proposed_times: [slot.start, 'invented'] }));
    await expect(decideScheduling(input)).resolves.toMatchObject({ intent: 'propose', proposedSlots: [slot] });
  });

  it('reaches the lens forced, on Sonnet 5', async () => {
    answers(decision({}));
    await decideScheduling(input);
    expect(fake.requests[0]).toMatchObject({ surfaceId: 'pm.scheduling-v1', toolChoice: { type: 'tool', name: 'report_scheduling_decision' } });
    expect(fake.events[0].substrate.columns).toMatchObject({ 'light_source.model': 'anthropic/claude-sonnet/5', 'sched.intent': 'propose' });
  });
});

describe('the date parser: it never throws, and a miss is the default window', () => {
  const CONSTRAINT = 'around the time the quarter wraps up';

  it.each(FAILED)('%s falls through to the default window', async (_n, reply) => {
    answers(reply);
    await expect(parseDateConstraintWithFallback(CONSTRAINT)).resolves.toMatchObject({ parsedBy: 'default' });
  });

  it.each([
    ['an empty reply', { content: [] }],
    ['prose', text('Sometime next spring.')],
    ['JSON with no date', text('{"searchDays":3}')],
    ['JSON that won\'t parse', text('{"searchFrom":')],
  ] as Array<[string, LensReply]>)('%s falls through to the default window', async (_n, reply) => {
    answers(reply);
    await expect(parseDateConstraintWithFallback(CONSTRAINT)).resolves.toMatchObject({ parsedBy: 'default' });
  });

  it('a real answer is used', async () => {
    answers(text('{"searchFrom":"2030-03-04","searchDays":5,"workdayStart":null,"workdayEnd":null}'));
    await expect(parseDateConstraintWithFallback(CONSTRAINT)).resolves.toMatchObject({ parsedBy: 'claude', searchDays: 5 });
  });
});

describe('SMS and reconciliation: their callers log the throw', () => {
  it.each(FAILED)('SMS: %s throws', async (_n, reply, message) => {
    answers(reply);
    await expect(classifySms('Sam', ['the app is down'])).rejects.toThrow(message);
  });

  it.each(UNUSABLE)('SMS: %s throws', async (_n, reply) => {
    answers(reply);
    await expect(classifySms('Sam', ['the app is down'])).rejects.toThrow('Unexpected response type');
  });

  const reconcile = () => getReconciliationAnalysis(EMAIL, {} as any, { taskId: 't' } as any, null, []);

  it.each(FAILED)('reconciliation: %s throws, and takes no action', async (_n, reply, message) => {
    answers(reply);
    await expect(reconcile()).rejects.toThrow(message);
  });

  it('reconciliation: an empty reply throws rather than acting on nothing', async () => {
    answers({ content: [] });
    await expect(reconcile()).rejects.toThrow();
  });
});
