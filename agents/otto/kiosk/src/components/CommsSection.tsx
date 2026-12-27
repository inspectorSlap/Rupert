import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { Message, Note, Mood, ParentId } from '../types';
import type { ComposeMailSender } from '../lib/composeMail';
import { toThreads } from '../lib/threads';
import { PARENT_IDS, tagStyle, whoLabel } from '../lib/parents';
import { CHANNEL_LABEL, fmtWhen } from '../lib/commsFormat';
import { ContactBar, type ContactMethod } from './ContactBar';
import { ConversationView, type Reply } from './ConversationView';
import { ComposeView } from './ComposeView';
import type { NoteEditor } from '../store/noteDraft';
import { NotesPanel } from './NotesPanel';

type Right = { kind: 'notes' } | { kind: 'thread'; id: string };
type Compose = { method: ContactMethod } & Partial<Reply>;

/**
 * Comms as a master–detail: a list of conversations on the left (with a compact icon column
 * to start Chat / Face Chat / Email), and the open conversation or Notes in the right pane.
 * Composing opens a FULL-SCREEN modal with the on-screen keyboard — the kiosk has no physical
 * keyboard, so a cramped inline box won't do.
 */
export function CommsSection({
  messages,
  notes,
  mood,
  onSend,
  noteEditor,
  owner,
  mailTo = PARENT_IDS,
}: {
  messages: Message[];
  notes: Note[];
  mood: Mood;
  onSend: ComposeMailSender;
  owner: string | undefined;
  noteEditor: NoteEditor;
  mailTo?: readonly ParentId[];
}) {
  const [right, setRight] = useState<Right>({ kind: 'notes' });
  const [compose, setCompose] = useState<Compose | null>(null);
  const threads = toThreads(messages);
  const activeId = right.kind === 'thread' ? right.id : null;
  const openThread = threads.find((t) => t.id === activeId) ?? null;

  return (
    <div className="grid2 comms">
      <div className="card commslist">
        <div className="card-h">MESSAGES</div>
        <div className="comms-body">
          <ContactBar onContact={(m) => setCompose({ method: m })} />
          <div className="scrolllist conv-list">
            {threads.map((t) => {
              const multi = t.messages.length > 1;
              return (
                <button
                  key={t.id}
                  className={`conv-cell${activeId === t.id ? ' active' : ''}`}
                  onClick={() => setRight({ kind: 'thread', id: t.id })}
                >
                  <span className={`who ${t.latest.who}`} style={tagStyle(t.latest.who)}>{whoLabel(t.latest)}</span>
                  <div className="conv-body">{t.latest.body}</div>
                  <div className="conv-meta">
                    {multi ? <span className="convcount">{t.messages.length}</span> : null}
                    {t.latest.channel ? <span className="chtag">{CHANNEL_LABEL[t.latest.channel]}</span> : null}
                    <span className="convtime">{fmtWhen(t.latest.when)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {right.kind === 'thread' && openThread ? (
        <ConversationView
          thread={openThread}
          mailTo={mailTo}
          onBack={() => setRight({ kind: 'notes' })}
          onReply={setCompose}
        />
      ) : (
        <NotesPanel notes={notes} editor={noteEditor} />
      )}

      <AnimatePresence>
        {compose && (
          <ComposeView
            key={JSON.stringify([owner, compose.method, compose.reply?.conversationId ?? null])}
            owner={owner}
            method={compose.method}
            initialTo={compose.to}
            people={compose.people}
            offered={mailTo}
            reply={compose.reply}
            mood={mood}
            onClose={() => setCompose(null)}
            onSend={onSend}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
