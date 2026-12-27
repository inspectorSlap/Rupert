import { useLayoutEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { Note } from '../types';
import { fmt12 } from '../lib/phases';
import { NOTE_LIMIT } from '../lib/noteDraft';
import { holdSoftReload } from '../lib/softReload';
import type { NoteEditor } from '../store/noteDraft';
import { OnscreenKeyboard } from './OnscreenKeyboard';

/** The child's own notes to Otto. Adding opens a full-screen keyboard compose. */
export function NotesPanel({ notes, editor }: { notes: Note[]; editor: NoteEditor }) {
  const [composing, setComposing] = useState(false);

  return (
    <div className="card">
      <div className="card-h">MY NOTES</div>
      <button className="note-add" onClick={() => setComposing(true)}>
        {editor.body ? 'Open note draft' : '+ Add a note'}
      </button>
      <div className="scrolllist">
        {notes.map((n) => (
          <div key={n.id} className="note">
            <div>
              <div className="body">{n.body}</div>
              <div className="time">{fmt12(n.at)}</div>
            </div>
          </div>
        ))}
      </div>

      <AnimatePresence>
        {composing && <NoteComposer onClose={() => setComposing(false)} editor={editor} />}
      </AnimatePresence>
    </div>
  );
}

/** Full-screen note compose with the on-screen keyboard — same shell as the message compose. */
function NoteComposer({ onClose, editor }: { onClose: () => void; editor: NoteEditor }) {
  const { body, pending, locked, busy, message } = editor;
  const editing = !!body;
  useLayoutEffect(() => editing ? holdSoftReload() : undefined, [editing]);
  const save = async () => { if (await editor.save()) onClose(); };
  return (
    <motion.div className="compose" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        className="compose-card"
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 22 }}
      >
        <div className="compose-head">
          <div className="compose-title">New note</div>
          <button className="compose-x" onClick={onClose} aria-label="close">
            ✕
          </button>
        </div>
        <textarea
          className="transcript"
          value={body}
          readOnly={locked}
          maxLength={NOTE_LIMIT}
          onChange={(e) => editor.edit(e.target.value)}
          placeholder="Tap the keys to write your note…"
        />
        {message && <p role="status">{message}</p>}
        <OnscreenKeyboard
          onInsert={(ch) => editor.edit((body + ch).slice(0, NOTE_LIMIT))}
          onBackspace={() => editor.edit(body.slice(0, -1))}
          onSubmit={() => void save()}
          submitLabel={busy ? 'Saving…' : pending ? 'Retry save' : 'Save note'}
          submitDisabled={busy || !body.trim()}
        />
      </motion.div>
    </motion.div>
  );
}
