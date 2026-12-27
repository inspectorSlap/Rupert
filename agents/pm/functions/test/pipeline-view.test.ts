import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fs: null as any }));
vi.mock('../src/firestore/admin', async () => {
  const { fakeFirestore } = await import('./helpers/fake-firestore');
  h.fs = fakeFirestore();
  return { db: h.fs.db, admin: h.fs.admin };
});

import { buildTickets, draftTypeOf, loadPipelineView, outcomeStats } from '../src/gmail/pipeline-view';

const T0 = Date.parse('2026-12-01T15:00:00Z');
const HOUR = 3_600_000;
const at = (ms: number) => ({ toMillis: () => ms });
const draft = (id: string, over: Record<string, any> = {}): any => ({
  id, taskId: 't1', threadId: 'th1', draftId: `gd-${id}`, draftUrl: `https://mail/${id}`, toEmail: 'maya.lin@harbor.example',
  toName: 'Maya Lin <maya.lin@harbor.example>', subject: 'Re: banner out of date', taskName: 'Update banner',
  taskUrl: 'https://app.clickup.com/t/t1', triggerStatus: 'receipt_ack', dismissed: false, createdAt: at(T0), ...over,
});
const facets = (over: Record<string, any> = {}) => ({
  brandId: 'harbor', clientEmail: 'maya.lin@harbor.example', clientDomain: 'harbor.example', listId: 'L1', listName: 'tideline Pro',
  listKey: 'tideline_pro', urgencyTier: 'high', suggestedMode: 'draft', classifiedAction: 'create', ...over,
});

describe('one line per ticket', () => {
  it('carries every event type in the order it happened', () => {
    const [ticket] = buildTickets({
      drafts: [
        draft('receipt', { dismissed: true, outcome: 'superseded', outcomeAt: at(T0 + 5 * HOUR) }),
        draft('done', { triggerStatus: 'complete', createdAt: at(T0 + 5 * HOUR), dismissed: true, outcome: 'sent-edited', editRatio: 0.31, outcomeAt: at(T0 + 6 * HOUR) }),
      ],
      tasks: new Map([['t1', { taskId: 't1', taskName: 'Update banner', status: 'complete', listName: 'tideline Pro', dateCreated: String(T0 - HOUR / 2), dateClosed: T0 + 4 * HOUR }]]),
      emails: [{ threadId: 'th1', taskId: 't1', subject: 'banner out of date', fromEmail: 'maya.lin@harbor.example', atMs: T0 - HOUR }],
    });
    expect(ticket.events.map(e => e.type)).toEqual(['email-in', 'ticket-created', 'draft', 'ticket-closed', 'superseded', 'draft', 'sent-edited']);
    expect(ticket.events.at(-1)).toMatchObject({ label: 'Sent with edits', detail: '31% changed' });
    expect(ticket).toMatchObject({ state: 'closed', taskName: 'Update banner', status: 'complete', clientName: 'Maya Lin', openDrafts: [] });
  });

  it('held in the inbox sorts first, then waiting, then closed', () => {
    const tickets = buildTickets({
      drafts: [
        draft('c', { taskId: 't3', dismissed: true, outcome: 'not-sent', outcomeReason: 'aged-out', outcomeAt: at(T0 + HOUR) }),
        draft('w', { taskId: 't2', pipelineStatus: 'waiting' }),
        draft('i', { taskId: 'https://app.clickup.com/t/t1', pipelineStatus: 'in-inbox' }),
      ],
      tasks: new Map(), emails: [],
    });
    expect(tickets.map(t => [t.taskId, t.state])).toEqual([['t1', 'in-inbox'], ['t2', 'waiting'], ['t3', 'closed']]);
    expect(tickets[0].openDrafts).toEqual([{ id: 'i', type: 'receipt', draftUrl: 'https://mail/i', createdAt: new Date(T0).toISOString() }]);
    expect(tickets[2].events.at(-1)).toMatchObject({ type: 'not-sent', detail: 'read, no reply' });
  });

  it('shows the client writing again after the last draft', () => {
    const [ticket] = buildTickets({
      drafts: [draft('a', { pipelineStatus: 'in-inbox', thread: { inInbox: true, messageCount: 3, lastInboundAt: new Date(T0 + 2 * HOUR).toISOString(), lastOutboundAt: null } })],
      tasks: new Map(), emails: [],
    });
    expect(ticket.events.map(e => e.type)).toEqual(['draft', 'client-replied']);
    expect(ticket.lastActivityAt).toBe(new Date(T0 + 2 * HOUR).toISOString());
  });

  it('puts a meeting offered in the ticket\'s thread on the ticket\'s line', () => {
    const args = {
      drafts: [draft('offer', { taskId: 'meeting-1', taskUrl: '', triggerStatus: 'meeting_offer' }), draft('done', { triggerStatus: 'complete', createdAt: at(T0 + HOUR) })],
      tasks: new Map([['t1', { taskId: 't1', taskName: 'Update banner', status: 'complete' }]]),
      emails: [{ threadId: 'th1', taskId: 't1', subject: 'banner', fromEmail: 'maya.lin@harbor.example', atMs: T0 }, { threadId: 'th1', taskId: null, subject: 'Re: banner', fromEmail: 'maya.lin@harbor.example', atMs: T0 + HOUR }],
    };
    const tickets = buildTickets(args);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ taskId: 't1', taskName: 'Update banner', openDrafts: [{ type: 'meeting offer' }, { type: 'complete' }] });
    expect(tickets[0].events.filter(e => e.type === 'email-in')).toHaveLength(2);
    expect(buildTickets({ ...args, drafts: args.drafts.slice(0, 1), emails: [] })).toMatchObject([{ taskId: 'meeting-1' }]);
  });

  it('a draft with no task is its own line, keyed by thread', () => {
    const [ticket] = buildTickets({ drafts: [draft('a', { taskId: '', triggerStatus: 'meeting_booked' })], tasks: new Map(), emails: [] });
    expect(ticket).toMatchObject({ key: 'thread:th1', taskId: null, state: 'unchecked' });
    expect(draftTypeOf({ triggerStatus: 'in review' })).toBe('in review');
  });
});

describe('send rates', () => {
  const drafts = [
    draft('1', { dismissed: true, outcome: 'sent', facets: facets() }),
    draft('2', { dismissed: true, outcome: 'sent-edited', facets: facets() }),
    draft('3', { dismissed: true, outcome: 'not-sent', facets: facets() }),
    draft('4', { dismissed: true, outcome: 'own-reply', triggerStatus: 'complete', facets: facets() }),
    draft('5', { dismissed: true, outcome: 'superseded', facets: facets() }),
    draft('6', { toEmail: 'ines@juniper.example', facets: facets({ brandId: 'juniper', clientEmail: 'ines@juniper.example', clientDomain: 'juniper.example', listName: 'Juniper', urgencyTier: 'low' }) }),
    draft('7', { dismissed: true, toEmail: 'Old@Client.com' }),
  ];
  const stats = outcomeStats(drafts);

  it('used rate is drafts that reached the client over drafts with a decision', () => {
    expect(stats.overall).toEqual({ key: 'all', total: 7, open: 1, sent: 1, sentEdited: 1, ownReply: 1, notSent: 1, superseded: 1, unlabeled: 1, usedRate: 0.5 });
  });
  it('cuts by draft type, client, list, brand and urgency', () => {
    expect(stats.by.draftType.map(r => [r.key, r.total, r.usedRate])).toEqual([['receipt', 6, 0.667], ['complete', 1, 0]]);
    expect(stats.by.clientDomain.map(r => [r.key, r.total])).toEqual([['harbor.example', 5], ['client.com', 1], ['juniper.example', 1]]);
    expect(stats.by.list.map(r => r.key)).toEqual(['tideline Pro', 'Juniper', 'unknown']);
    expect(stats.by.brand.find(r => r.key === 'juniper')).toMatchObject({ total: 1, open: 1, usedRate: null });
    expect(stats.by.urgency.map(r => r.key)).toEqual(['high', 'low', 'unknown']);
  });
});

describe('loadPipelineView', () => {
  it('shows open tickets and recently closed ones, leaves automatic sends out, and counts every draft in the rates', async () => {
    const DAY = 24 * HOUR;
    h.fs.seed('emailDrafts', 'open', { ...draft('open', { pipelineStatus: 'in-inbox', lastCheckedAt: at(T0 + HOUR) }), id: undefined });
    h.fs.seed('emailDrafts', 'old', draft('old', { taskId: 't9', threadId: 'th9', createdAt: at(T0 - 90 * DAY), dismissed: true, outcome: 'sent' }));
    h.fs.seed('emailDrafts', 'auto', draft('auto', { taskId: 't8', threadId: 'th8', delivery: 'sent', autoSent: true }));
    h.fs.seed('clickupTasks', 't1', { taskName: 'Update banner', status: 'in progress', listName: 'tideline Pro', dateCreated: T0 - HOUR });
    h.fs.seed('classifications', 'c1', { threadId: 'th1', taskId: 't1', subject: 'banner out of date', timestamp: at(T0 - 2 * HOUR) });
    h.fs.seed('classifications', 'dry', { threadId: 'th1', taskId: 't1', subject: 'dry run', timestamp: at(T0 - 2 * HOUR), dryRun: true });

    const view = await loadPipelineView(new Date(T0 + DAY));
    expect(view.tickets.map(t => t.key)).toEqual(['t1']);
    expect(view.tickets[0].events.map(e => e.type)).toEqual(['email-in', 'ticket-created', 'draft']);
    expect(view.counts).toEqual({ 'in-inbox': 1, unchecked: 0, waiting: 0, closed: 0 });
    expect(view.stats.overall).toMatchObject({ total: 2, sent: 1, open: 1 });
    expect(view.lastSweepAt).toBe(new Date(T0 + HOUR).toISOString());
    h.fs.seed('systemHealth', 'pipeline-sweep', { at: at(T0 + 5 * HOUR) });
    expect((await loadPipelineView(new Date(T0 + DAY))).lastSweepAt).toBe(new Date(T0 + 5 * HOUR).toISOString());
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });
});
