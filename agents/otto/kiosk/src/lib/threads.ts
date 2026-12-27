import type { Message, MessageChannel, NotifyTarget, ParentId, ReplyContext } from '../types';
import { isParent, PARENT_IDS } from './parents';

export interface Thread {
  id: string; // conversationId
  messages: Message[]; // oldest → newest
  latest: Message;
}

/** Group messages by conversation; each thread oldest→newest, threads newest-first. */
export function toThreads(messages: Message[]): Thread[] {
  const by = new Map<string, Message[]>();
  for (const m of messages) {
    const arr = by.get(m.conversationId) ?? [];
    arr.push(m);
    by.set(m.conversationId, arr);
  }
  const threads = [...by.entries()].map(([id, msgs]) => {
    const sorted = [...msgs].sort((a, b) => a.when.getTime() - b.when.getTime());
    return { id, messages: sorted, latest: sorted[sorted.length - 1] };
  });
  threads.sort((a, b) => b.latest.when.getTime() - a.latest.when.getTime());
  return threads;
}

/** Who a message is between, in the settings' order. Someone since taken off the list is no longer part of it. */
function participantsOf(message: Message): readonly ParentId[] {
  // Rows with no participants are from when the parents were always these two.
  const ids = message.participants ?? (message.who !== 'you' ? [message.who] : message.to === 'both' ? ['dad', 'mom'] : [message.to]);
  return PARENT_IDS.filter(id => ids.includes(id));
}

/** Pick only a stored message that authorizes the same participant set as this reply. */
export function threadReply(thread: Thread): { to: NotifyTarget; people?: readonly ParentId[]; method: MessageChannel; reply: ReplyContext } | null {
  const recent = [...thread.messages].reverse();
  const explicit = recent.find(message => message.participants !== undefined);
  const original = thread.messages.find(message => message.who === 'you' && message.to);
  const basis = explicit ?? original ?? recent.find(message => message.who !== 'you');
  if (!basis) return null;
  const parents = participantsOf(basis);
  if (!parents.length) return null;
  const root = thread.messages.find(candidate => candidate.id === thread.id);
  const anchor = recent.find(message => {
    if (message.deliveryStatus === 'failed' || message.deliveryStatus === 'pending') return false;
    const sender = message.who;
    if (sender !== 'you' && !isParent(sender)) return false;
    const rooted = root && message.id !== root.id && sender !== 'you' && message.participants === undefined;
    const approved = rooted ? participantsOf(root) : participantsOf(message);
    if (rooted && !approved.includes(sender)) return false;
    return approved.length === parents.length && parents.every(parent => approved.includes(parent));
  });
  if (!anchor) return null;
  return {
    to: parents.length > 1 ? 'both' : parents[0]!,
    ...(parents.length > 1 && parents.length < PARENT_IDS.length && { people: parents }),
    method: anchor.channel === 'chat' ? 'chat' : 'email',
    reply: { conversationId: thread.id, replyToMessageId: anchor.id },
  };
}
