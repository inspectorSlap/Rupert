import { holdSoftReload } from '../lib/softReload';
import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { OttoFace } from './OttoFace';
import { OnscreenKeyboard } from './OnscreenKeyboard';
import type { ContactMethod } from './ContactBar';
import type { Mood, NotifyTarget, ParentId, ReplyContext } from '../types';
import {
  addressed, alternateComposeKey, deliveryLabel, loadComposeMail, MAX_MAIL_CHARS, saveComposeMail, submitComposeMail,
  type ComposeMailDraft, type ComposeMailSender,
} from '../lib/composeMail';
import { names, PARENT_IDS, parentName, recipients } from '../lib/parents';

const TITLE: Record<ContactMethod, string> = { chat: 'Chat', facechat: 'Meet invite', email: 'Email' };

// Minimal SpeechRecognition surface (not in TS DOM lib).
interface SR {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

function MicIcon() {
  return (
    <svg className="cgi" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0 M12 18v3" />
    </svg>
  );
}

/**
 * Compose an email-backed chat message, email, or Meet invitation.
 * The saved submission stays tied to one delivery operation across remounts.
 */
export function ComposeView({
  method,
  mood,
  onClose,
  onSend,
  inline = false,
  initialTo,
  people,
  offered = PARENT_IDS,
  reply,
  owner,
}: {
  method: ContactMethod;
  mood: Mood;
  onClose: () => void;
  onSend: ComposeMailSender;
  inline?: boolean;
  initialTo?: NotifyTarget;
  people?: readonly ParentId[]; // a reply to these, when that isn't every parent
  offered?: readonly ParentId[]; // the parents who can get mail
  reply?: ReplyContext;
  owner: string | undefined;
}) {
  useEffect(() => holdSoftReload(), []);
  const baseKey = owner ? JSON.stringify([owner, method, reply?.conversationId ?? null]) : '';
  const alternateKey = baseKey && alternateComposeKey(baseKey);
  const [different, setDifferent] = useState(() => {
    try {
      return !!baseKey && !loadComposeMail(window.localStorage, baseKey) &&
        !!loadComposeMail(window.localStorage, alternateKey);
    } catch {
      return false;
    }
  });
  const key = different ? alternateKey : baseKey;
  const isInvite = method === 'facechat';
  const initial = (): ComposeMailDraft => ({
    to: initialTo ?? offered[0] ?? PARENT_IDS[0]!, people, body: isInvite ? 'Google Meet invite' : '', reply,
  });
  const [draft, setDraft] = useState<ComposeMailDraft>(() => {
    try {
      return (key && loadComposeMail(window.localStorage, key)) || initial();
    } catch {
      return initial();
    }
  });
  const draftRef = useRef(draft);
  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const [savingError, setSavingError] = useState('');
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);
  const recRef = useRef<SR | null>(null);

  const update = useCallback((next: ComposeMailDraft) => {
    draftRef.current = next;
    setDraft(next);
  }, []);
  const edit = useCallback((patch: Partial<Pick<ComposeMailDraft, 'body' | 'to'>>) => {
    if (busy.current || draftRef.current.operationId) return;
    const next = {
      ...draftRef.current, ...patch,
      body: (patch.body ?? draftRef.current.body).slice(0, MAX_MAIL_CHARS),
    };
    update(next);
    try {
      if (key) saveComposeMail(window.localStorage, key, next.body ? next : null);
    } catch {
      // Saving the operation itself must succeed before a send can start.
    }
  }, [key, update]);

  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setSupported(false);
      return;
    }
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (e) => {
      let full = '';
      for (let i = 0; i < e.results.length; i++) full += e.results[i][0].transcript;
      edit({ body: full });
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    return () => {
      try {
        rec.stop();
      } catch {
        /* noop */
      }
    };
  }, [edit]);

  const toggleMic = () => {
    const rec = recRef.current;
    if (!rec) {
      setSupported(false);
      return;
    }
    if (listening) {
      try {
        rec.stop();
      } catch {
        /* noop */
      }
      setListening(false);
    } else {
      try {
        rec.start();
        setListening(true);
      } catch {
        setListening(false);
      }
    }
  };

  const { to, body, operationId, receipt, feedback } = draft;
  const aim = addressed(draft, offered);
  const going = recipients(aim);
  const nobody = !offered.length && !operationId;
  const status = sending ? 'pending' : receipt?.status ?? (operationId ? 'unknown' : undefined);
  const accepted = status === 'accepted';
  const canEdit = !operationId && !sending;
  const send = async () => {
    if (busy.current || accepted || nobody || !draftRef.current.body.trim()) return;
    if (!key) {
      setSavingError('Otto needs to sign in before sending. Ask a grown-up for help.');
      return;
    }
    busy.current = true;
    setSavingError('');
    try { recRef.current?.stop(); } catch { /* Speech recognition can already be stopped. */ }
    setListening(false);
    try {
      const finished = await submitComposeMail({
        storage: window.localStorage, key, draft: addressed(draftRef.current, offered), method, send: onSend,
        pending: next => { update(next); setSending(true); },
      });
      update(finished);
    } catch {
      setSavingError('Otto couldn’t save this message on this device. Keep it open and try again.');
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const editFailed = () => {
    if (busy.current) return;
    try {
      const next = { ...initial(), to, people: draft.people, body, reply: draft.reply };
      if (key) saveComposeMail(window.localStorage, key, next, Date.now(), operationId);
      update(next);
      setSavingError('');
    } catch {
      setSavingError('Otto couldn’t update the saved draft.');
    }
  };

  const switchDraft = (useDifferent: boolean) => {
    if (busy.current || !baseKey) return;
    try {
      const next = loadComposeMail(window.localStorage, useDifferent ? alternateKey : baseKey) ?? initial();
      setDifferent(useDifferent);
      update(next);
      setSavingError('');
    } catch {
      setSavingError('Otto couldn’t open the other draft.');
    }
  };

  // Buttons only where there is a choice, and only if they can say who it goes to: a reply to two of three can't.
  const shown = going.every(id => offered.includes(id)) && (going.length === 1 || going.length === offered.length);
  const choices: NotifyTarget[] = offered.length > 1 && shown ? [...offered, 'both'] : [];

  const inner = (
    <>
      <div className="compose-head">
        <div className="compose-title">{TITLE[method]}</div>
        {choices.length ? (
          <div className="to-toggle">
            {choices.map(parent => (
              <button
                key={parent} className={`toseg${aim.to === parent ? ' on' : ''}`} onClick={() => edit({ to: parent })}
                disabled={!canEdit || !!reply} aria-pressed={aim.to === parent}
              >
                {parent !== 'both' ? parentName(parent) : offered.length > 2 ? 'Everyone' : 'Both'}
              </button>
            ))}
          </div>
        ) : !nobody && <div className="to-one">To {names(going)}</div>}
        <button className="compose-x" onClick={onClose} disabled={sending} aria-label="Close and keep draft">
          ✕
        </button>
      </div>

      {nobody ? (
        <div className="calltext" role="status">Otto can’t send messages yet. Ask a grown-up to add an email address.</div>
      ) : isInvite ? (
        <div className="callstage">
          <div className="callotto"><OttoFace mood={mood} state={accepted ? 'happy' : 'idle'} /></div>
          <div className="calltext">Email a Google Meet invite to {names(going)}.</div>
          {canEdit && <button className="bigmic call" onClick={send}>Send Meet invite</button>}
        </div>
      ) : (
        <>
          <textarea
            className="transcript" value={body} readOnly={!canEdit} maxLength={MAX_MAIL_CHARS}
            onChange={e => edit({ body: e.target.value })}
            placeholder="Tap the keys to write your message…"
          />
          {canEdit && supported && (
            <button className={`bigmic mic-inline${listening ? ' on' : ''}`} onClick={toggleMic}>
              <MicIcon />
              {listening ? 'Listening… tap to stop' : 'Tap to talk instead'}
            </button>
          )}
          {canEdit && (
            <OnscreenKeyboard
              onInsert={ch => edit({ body: draftRef.current.body + ch })}
              onBackspace={() => edit({ body: draftRef.current.body.slice(0, -1) })}
              onSubmit={send}
              submitLabel={method === 'email' ? 'Send email' : 'Send'}
              submitDisabled={!body.trim()}
            />
          )}
        </>
      )}

      {status && (
        <div className="calltext" role="status">
          <div>{isInvite && accepted ? 'Meet invite accepted by the email service' : deliveryLabel(status)}</div>
          {feedback && <div>{feedback}</div>}
          {!sending && receipt && going.some(parent => receipt.recipients[parent]) && (
            <div>{going.map(parent => `${parentName(parent)}: ${receipt.recipients[parent] ?? 'unknown'}`).join(' · ')}</div>
          )}
        </div>
      )}
      {savingError && <div className="calltext" role="alert">{savingError}</div>}
      {operationId && !sending && (
        <div className="to-toggle">
          {accepted ? <button className="toseg" onClick={onClose}>Done</button> : (
            <>
              <button className="toseg" onClick={send}>Check delivery</button>
              {status === 'failed' ? <button className="toseg" onClick={editFailed}>Edit before trying again</button>
                : !different && (status === 'partial' || status === 'unknown') ? (
                  <button className="toseg" onClick={() => switchDraft(true)}>Open a different draft</button>
                ) : null}
            </>
          )}
        </div>
      )}
      {different && !sending && (
        <button className="toseg" onClick={() => switchDraft(false)}>Return to the other message</button>
      )}
    </>
  );

  if (inline) return <div className="card compose-inline">{inner}</div>;

  return (
    <motion.div className="compose" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        className="compose-card"
        initial={{ scale: 0.9, y: 20 }}
        animate={{ scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 22 }}
      >
        {inner}
      </motion.div>
    </motion.div>
  );
}
