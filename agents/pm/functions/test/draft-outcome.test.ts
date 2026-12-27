import { describe, expect, it } from 'vitest';
import { classifyReply, decideOutcome, sentToClient, type DraftFacts } from '../src/gmail/draft-outcome';

const DAY = 86_400_000;
const T0 = 1_800_000_000_000;
const draftBody = 'Hey Maya-\n\nThe spring banner is published and live, so the home page is current and no longer showing the old offer.\n\nTalk soon!\nRobin';
const thread = (over: Partial<NonNullable<DraftFacts['thread']>> = {}) =>
  ({ inInbox: false, lastInboundMs: T0 - DAY, lastOutboundMs: null, messageCount: 2, ...over });
const facts = (over: Partial<DraftFacts> = {}): DraftFacts => ({ thread: thread(), draftExists: true, replies: [], newerDraft: false, ...over });
const decide = (f: DraftFacts, ageDays = 1) => decideOutcome({ createdAtMs: T0, facts: f, nowMs: T0 + ageDays * DAY, staleDays: 7 });

describe('classifyReply', () => {
  it('the draft sent as written', () => {
    expect(classifyReply(draftBody, draftBody)).toEqual({ kind: 'sent', editRatio: 0 });
  });
  it('the draft sent with a sentence changed', () => {
    const edited = draftBody.replace('so the home page is current and no longer showing the old offer', 'and I confirmed it on phone and desktop');
    expect(classifyReply(draftBody, edited).kind).toBe('sent-edited');
  });
  it('a reply in their own words is not an edit of the draft (seen live: "here is the missing file!")', () => {
    expect(classifyReply(draftBody, "here is the missing file!\n\nRobin").kind).toBe('own-reply');
  });
});

describe('sentToClient', () => {
  it('matches the draft recipient in To or Cc, ignoring case', () => {
    expect(sentToClient('Maya.Lin@Harbor.example', ['maya.lin@harbor.example'])).toBe(true);
    expect(sentToClient('maya.lin@harbor.example', ['someone@harbor.example'], ['Maya.Lin@Harbor.example'])).toBe(true);
  });
  it('a forward to the dev team on the same thread is not a reply to the client', () => {
    expect(sentToClient('maya.lin@harbor.example', ['dev@northstar.example'])).toBe(false);
  });
});

describe('decideOutcome', () => {
  it('a reply to the client settles it, as written, edited or in their own words', () => {
    const reply = { messageId: 'm', atMs: T0 + 1, kind: 'sent-edited' as const, editRatio: 0.3 };
    expect(decide(facts({ replies: [reply] }))).toEqual({ closed: true, outcome: 'sent-edited', reply });
  });
  it('with several replies, the one closest to the draft is the draft going out', () => {
    const own = { messageId: 'a', atMs: T0 + 1, kind: 'own-reply' as const, editRatio: 0.9 };
    const sent = { messageId: 'b', atMs: T0 + 2, kind: 'sent' as const, editRatio: 0.02 };
    expect(decide(facts({ replies: [own, sent] }))).toMatchObject({ outcome: 'sent', reply: sent });
  });
  it('a thread held in the inbox stays open however old the draft is', () => {
    expect(decide(facts({ thread: thread({ inInbox: true }) }), 120)).toEqual({ closed: false, status: 'in-inbox' });
  });
  it('out of the inbox and recent: waiting', () => {
    expect(decide(facts())).toEqual({ closed: false, status: 'waiting' });
  });
  it('out of the inbox past the stale window: not sent, aged out', () => {
    expect(decide(facts(), 8)).toEqual({ closed: true, outcome: 'not-sent', reason: 'aged-out' });
  });
  it('the Gmail draft deleted with nothing sent: not sent, even while the thread is in the inbox', () => {
    expect(decide(facts({ draftExists: false, thread: thread({ inInbox: true }) })))
      .toEqual({ closed: true, outcome: 'not-sent', reason: 'draft-deleted' });
  });
  it('a later draft on the thread supersedes this one (receipt, then completion)', () => {
    expect(decide(facts({ newerDraft: true, thread: thread({ inInbox: true }) }))).toEqual({ closed: true, outcome: 'superseded' });
  });
  it('the client wrote again and the thread left the inbox: not sent, the thread moved on', () => {
    expect(decide(facts({ thread: thread({ lastInboundMs: T0 + 5 }) }))).toEqual({ closed: true, outcome: 'not-sent', reason: 'thread-moved-on' });
  });
  it('an unknown draft state never closes on its own', () => {
    expect(decide(facts({ draftExists: null }))).toEqual({ closed: false, status: 'waiting' });
  });
  it('a thread Gmail no longer has: not sent', () => {
    expect(decide(facts({ thread: null }))).toEqual({ closed: true, outcome: 'not-sent', reason: 'thread-gone' });
  });
});
