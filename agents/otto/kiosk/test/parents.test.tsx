/** The message screens for one parent, the usual two, and three. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kioskSettings } from '../../functions/src/profile/kiosk';
import example from '../../functions/src/profile/example.json';
import type { ParentProfile } from '../../functions/src/profile/parents';

vi.mock('../src/firebase', () => ({}));
beforeEach(() => vi.resetModules());
afterEach(() => vi.doUnmock('../src/installation'));

const THREE = [{ id: 'papa', name: 'Papa' }, { id: 'nana', name: 'Nana' }, { id: 'sam', name: 'Sam' }];
const DAD_MOM_NANA = [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }, { id: 'nana', name: 'Nana' }];

/** The kiosk with these parents in its page. Null: a page from before there was a choice. */
async function kiosk(parents: ParentProfile[] | null) {
  vi.doMock('../src/installation', () => ({ installation: { ...kioskSettings(example), parents: parents ?? undefined } }));
  const { ComposeView } = await import('../src/components/ComposeView');
  const { MessageRow } = await import('../src/components/MessageRow');
  const { ConversationView } = await import('../src/components/ConversationView');
  const mail = await import('../src/lib/composeMail');
  const { mapMessage } = await import('../src/store/otto');
  const { toThreads, threadReply } = await import('../src/lib/threads');
  const look = await import('../src/lib/parents');
  type View = Parameters<typeof ComposeView>[0];
  const row = (id: string, data: Record<string, unknown>) =>
    mapMessage({ id, data: () => ({ createdAt: { toDate: () => new Date(0) }, ...data }) } as unknown as Parameters<typeof mapMessage>[0]);
  const thread = (...rows: ReturnType<typeof row>[]) => toThreads(rows)[0]!;
  return {
    ...mail, look, row, thread, threadReply,
    compose: (over: Partial<View> = {}) => renderToStaticMarkup(
      <ComposeView method="chat" mood="day" owner={undefined} onSend={vi.fn()} onClose={vi.fn()} {...over} />),
    bubble: (data: Record<string, unknown>) => renderToStaticMarkup(<MessageRow m={row('m', data)} />),
    conversation: (t: ReturnType<typeof thread>, mailTo = look.PARENT_IDS) =>
      renderToStaticMarkup(<ConversationView thread={t} mailTo={mailTo} onBack={vi.fn()} onReply={vi.fn()} />),
  };
}
/** The buttons that choose who: each label, and * on the one chosen. */
const choices = (html: string) => [...html.matchAll(/<button class="toseg( on)?"[^>]*>([^<]*)</g)].map(([, on, label]) => label + (on ? '*' : ''));

describe('a page from before there was a choice', () => {
  it('offers Dad, Mom and Both, Dad first', async () => {
    const k = await kiosk(null);
    expect(choices(k.compose())).toEqual(['Dad*', 'Mom', 'Both']);
    expect(choices(k.compose({ initialTo: 'both' }))).toEqual(['Dad', 'Mom', 'Both*']);
    expect(k.addressed({ to: 'both', body: 'Hi' }, k.look.PARENT_IDS).people).toBeUndefined(); // what it sends is what it always sent
  });

  it('keeps the colours', async () => {
    const { look } = await kiosk(null);
    expect([look.tagStyle('dad'), look.tagStyle('mom'), look.tagStyle('you')]).toEqual([{ '--who': 'var(--blue)' }, { '--who': 'var(--magenta)' }, undefined]);
    expect([look.nudgeStyle('dad'), look.nudgeStyle('mom'), look.nudgeStyle('otto')]).toEqual([{ '--nudge': 'var(--lime)' }, { '--nudge': 'var(--magenta)' }, undefined]);
  });
});

it('with one parent there is nothing to choose', async () => {
  const k = await kiosk([{ id: 'sam', name: 'Sam' }]);
  const html = k.compose();
  expect(choices(html)).toEqual([]);
  expect(html).toContain('To Sam');
  expect(k.compose({ method: 'facechat' })).toContain('Email a Google Meet invite to Sam.');
  const t = k.thread(k.row('a', { from: 'sam', participants: ['sam'], body: 'Hi' }));
  expect(k.threadReply(t)).toEqual({ to: 'sam', method: 'email', reply: { conversationId: 'a', replyToMessageId: 'a' } });
});

describe('three parents', () => {
  it('are each offered, and Everyone', async () => {
    const k = await kiosk(THREE);
    expect(choices(k.compose())).toEqual(['Papa*', 'Nana', 'Sam', 'Everyone']);
    expect(k.compose({ method: 'facechat', initialTo: 'both' })).toContain('invite to Papa, Nana and Sam.');
  });

  it('each have a tag and a colour of their own, and one the family chose', async () => {
    const k = await kiosk([THREE[0]!, { ...THREE[1]!, color: 'blue' }, THREE[2]!]);
    expect(k.bubble({ from: 'nana', body: 'Hi' })).toContain('NANA');
    expect(['papa', 'nana', 'sam'].map(id => Object.values(k.look.tagStyle(id)!)[0])).toEqual(['var(--magenta)', 'var(--blue)', 'var(--amber)']);
    expect(k.look.nudgeStyle('nana')).toEqual({ '--nudge': 'var(--blue)' });
  });

  it('can each be answered, alone or together', async () => {
    const k = await kiosk(THREE);
    for (const { id, name } of THREE) {
      const t = k.thread(k.row('a', { from: id, participants: [id], body: 'Hi' }));
      expect(k.threadReply(t)).toMatchObject({ to: id });
      expect(k.conversation(t)).toContain(`Reply to ${name}`);
    }
    const all = k.thread(k.row('a', { from: 'sam', participants: ['papa', 'nana', 'sam'], body: 'Hi' }));
    expect(k.threadReply(all)).toEqual({ to: 'both', method: 'email', reply: { conversationId: 'a', replyToMessageId: 'a' } });
  });

  it('one who has no address is not offered', async () => {
    const k = await kiosk(THREE);
    expect(choices(k.compose({ offered: ['papa', 'sam'] }))).toEqual(['Papa*', 'Sam', 'Both']);
    expect(k.addressed({ to: 'both', body: 'Hi' }, ['papa', 'sam'])).toMatchObject({ to: 'both', people: ['papa', 'sam'] });
    expect(k.addressed({ to: 'nana', body: 'Hi' }, ['papa', 'sam']).to).toBe('papa');
    expect(k.compose({ offered: ['sam'] })).toContain('To Sam');
    const nanas = k.thread(k.row('a', { from: 'nana', participants: ['nana'], body: 'Hi' }));
    expect(k.conversation(nanas, ['papa', 'sam'])).toContain('No reply is available');
    const none = k.compose({ offered: [] });
    expect(none).toContain('Ask a grown-up to add an email address');
    expect(none).not.toContain('textarea');
  });
});

describe('old messages', () => {
  it("to both, from before Nana, are answered to those two alone", async () => {
    const k = await kiosk(DAD_MOM_NANA);
    for (const participants of [undefined, ['dad', 'mom']]) {
      const t = k.thread(k.row('a', { from: 'otto-device', to: 'both', participants, method: 'chat', body: 'Hi' }));
      const reply = k.threadReply(t)!;
      expect(reply).toMatchObject({ to: 'both', people: ['dad', 'mom'] });
      expect(k.conversation(t)).toContain('Reply to Dad and Mom');
      const html = k.compose({ initialTo: reply.to, people: reply.people, reply: reply.reply });
      expect(choices(html)).toEqual([]); // Everyone would be wrong
      expect(html).toContain('To Dad and Mom');
      const send = vi.fn(async () => ({ messageId: 'x', delivered: true, status: 'accepted', recipients: { dad: 'accepted', mom: 'accepted' } }) as const);
      const saved = new Map<string, string>();
      const storage = { getItem: (i: string) => saved.get(i) ?? null, setItem: (i: string, v: string) => { saved.set(i, v); } };
      const done = await k.submitComposeMail({ storage, key: 'k', draft: { ...reply, body: 'Yes' }, method: 'chat', send, pending: vi.fn(), newOperation: () => 'op' });
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: 'both', people: ['dad', 'mom'], replyToMessageId: 'a' }));
      expect(done.receipt?.status).toBe('accepted');
    }
  });

  it('from someone since taken off the list still say who wrote them, and are never the child\'s', async () => {
    const k = await kiosk([{ id: 'dad', name: 'Papa' }]);
    expect(k.bubble({ from: 'mom', body: 'Hi' })).toContain('MOM');
    expect(k.bubble({ from: 'dad', body: 'Hi' })).toContain('PAPA');
    expect(k.threadReply(k.thread(k.row('a', { from: 'mom', participants: ['mom'], body: 'Hi' })))).toBeNull();
    const joint = k.thread(
      k.row('a', { from: 'otto-device', to: 'both', participants: ['dad', 'mom'], body: 'Hi' }),
      { ...k.row('b', { from: 'mom', participants: ['dad', 'mom'], conversationId: 'a', body: 'Hello' }), when: new Date(1) });
    expect(k.threadReply(joint)).toMatchObject({ to: 'dad', reply: { replyToMessageId: 'a' } });
  });

  it('from an address two people share name them both', async () => {
    const k = await kiosk(null);
    expect(k.bubble({ from: 'dad', fromAny: ['dad', 'mom'], body: 'Hi' })).toContain('DAD OR MOM');
  });
});
