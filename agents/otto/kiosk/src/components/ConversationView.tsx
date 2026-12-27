import { threadReply, type Thread } from '../lib/threads';
import type { ParentId } from '../types';
import { MessageRow } from './MessageRow';

import { names, recipients } from '../lib/parents';

export type Reply = NonNullable<ReturnType<typeof threadReply>>;

/**
 * A full conversation opened in the right pane — the whole back-and-forth, with
 * a reply that continues it (a follow-up never just scrolls away).
 */
export function ConversationView({
  thread,
  mailTo,
  onBack,
  onReply,
}: {
  thread: Thread;
  mailTo: readonly ParentId[];
  onBack: () => void;
  onReply: (reply: Reply) => void;
}) {
  const answer = threadReply(thread);
  const response = answer && recipients(answer).some((id) => mailTo.includes(id)) ? answer : null;
  return (
    <div className="card conv-view">
      <div className="conv-head">
        <button className="conv-back" onClick={onBack} aria-label="Back to messages">
          ←
        </button>
        <div className="card-h">CONVERSATION</div>
      </div>
      <div className="scrolllist conv-msgs">
        {thread.messages.map((m) => (
          <MessageRow key={m.id} m={m} />
        ))}
      </div>
      {response ? (
        <button className="conv-reply" onClick={() => onReply(response)}>
          Reply to {names(recipients(response))}
        </button>
      ) : <p className="time">No reply is available for this conversation.</p>}
    </div>
  );
}
