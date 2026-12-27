import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OnscreenKeyboard } from './OnscreenKeyboard';
import { replyFor, type GuessVerdict, type RiddleView } from '../lib/riddle';
import { sendRiddle, useRiddleOwner } from '../store/riddle';
import {
  deliverSavedRiddle, loadRiddleDraft, prepareRiddleAttempt, reachedRiddleView, recoveryLineFor, saveRiddleDraft,
  settledRiddleDraft, shouldReplayOnMount, visibleGuessVerdict,
  type RiddleAction, type RiddleTarget,
} from '../lib/riddleAttempts';

const storage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  removeItem: (key: string) => window.localStorage.removeItem(key),
};

interface SheetProps {
  riddle: RiddleView | null;
  onClose: () => void;
}

/**
 * The riddle, full screen: the riddle, the hints asked for, a typed answer, and Otto's
 * reply. It can be answered any time — the morning post is a teaser, the after-school nudge asks again.
 * The server checks the answer (a near miss goes through the lens); Otto's replies are fixed lines.
 */
export function RiddleSheet(props: SheetProps) {
  const owner = useRiddleOwner();
  return <RiddleSheetBody key={JSON.stringify([owner, props.riddle?.id])} {...props} owner={owner} />;
}

function RiddleSheetBody({ riddle, onClose, owner }: SheetProps & { owner: string | null }) {
  const [draft, setDraft] = useState(() => owner ? loadRiddleDraft(storage, owner, riddle?.id) : { riddleId: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<{ line: string; verdict: GuessVerdict | 'error'; revision?: number } | null>(null);
  const [requiredView, setRequiredView] = useState<RiddleTarget | null>(null);
  const [confirmGiveUp, setConfirmGiveUp] = useState(false);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const latest = useRef(riddle);
  useLayoutEffect(() => {
    latest.current = riddle;
  }, [riddle]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const open = riddle?.status === 'open';
  const waitingForView = !!riddle && !reachedRiddleView(riddle, requiredView);
  const pending = !!draft.request;
  const blocked = busy || pending || waitingForView || !owner;
  const text = draft.riddleId === riddle?.id ? draft.text : '';
  const [recoveryLine, setRecoveryLine] = useState('');

  async function run(action?: RiddleAction) {
    if (!owner || inFlight.current || (action && waitingForView)) return;
    const replay = action === undefined;
    const saved = loadRiddleDraft(storage, owner, riddle?.id);
    const prepared = prepareRiddleAttempt(saved, riddle, action, text, () => crypto.randomUUID());
    if (!prepared) {
      if (!action) {
        setDraft(saved);
        setRecoveryLine('No saved riddle action is waiting for confirmation.');
      }
      return;
    }
    const { checkpoint, send } = prepared;
    const { request } = checkpoint;
    if (!send) {
      setDraft(checkpoint);
      return;
    }
    setRecoveryLine('');
    try {
      saveRiddleDraft(storage, owner, checkpoint);
    } catch {
      setReply({ line: 'Otto couldn’t save this action on the kiosk. Your answer is still here.', verdict: 'error' });
      return;
    }
    setDraft(checkpoint);
    setReply(null);
    setConfirmGiveUp(false);
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await deliverSavedRiddle(request, (req) => sendRiddle(req, owner), () =>
        mounted.current &&
        loadRiddleDraft(storage, owner, request.riddleId).request?.operationId === request.operationId);
      if (!result) return;
      if (result.status === 'pending' || result.status === 'unknown') {
        setReply({
          line: result.status === 'pending' ? 'Otto is still checking. You can check the status again.' : result.message,
          verdict: 'error',
        });
        return;
      }

      const current = latest.current;
      const verdict = visibleGuessVerdict(current, request, result);
      const next = settledRiddleDraft(current, checkpoint, result);
      // Preserve the original retry checkpoint if the terminal receipt can't be stored.
      try {
        saveRiddleDraft(storage, owner, next);
      } catch {
        setReply({ line: 'Otto couldn’t save the result on this kiosk. Check status to recover it.', verdict: 'error' });
        return;
      }
      setDraft(current?.id === next.riddleId ? next : { riddleId: current?.id ?? '', text: '' });
      if ('current' in result && result.current) setRequiredView(result.current);
      if (current?.id !== request.riddleId || current.status !== 'open') {
        setRecoveryLine(recoveryLineFor(replay, result.status));
      } else if (result.status === 'rejected') setReply({ line: result.message, verdict: 'error' });
      else if (result.status === 'superseded') {
        setReply({ line: 'The riddle changed while Otto checked. Your answer is still here.', verdict: 'error' });
      } else if (verdict && result.settledRevision != null) {
        setReply({ line: replyFor(verdict, current.guesses), verdict, revision: result.settledRevision });
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // A swap's reply can land after this sheet replaced the old one: settle that saved action once, by itself.
  const replayed = useRef(false);
  useEffect(() => {
    if (replayed.current || !owner || !shouldReplayOnMount(draft, riddle?.id)) return;
    replayed.current = true;
    void run();
    // Mount-time only: later saved actions are for the user to check.
  }, []);

  const guess = () => {
    const g = text.trim();
    if (g) void run({ action: 'guess', guess: g });
  };

  const visibleReply = reply?.revision != null && riddle && reply.revision < riddle.revision ? null : reply;
  const statusLine = busy ? 'Otto is checking…'
    : visibleReply ? visibleReply.line
    : waitingForView ? 'Otto is refreshing the riddle…'
    : riddle && riddle.guesses > 0 ? `${riddle.guesses} guess${riddle.guesses === 1 ? '' : 'es'} so far.` : 'Type your answer below.';

  return (
    <div className="riddle-sheet" role="dialog" aria-label="Riddle">
      <div className="rs-bar">
        <span className="rs-k">🧩 RIDDLE</span>
        <span className="rs-sub">{open ? 'answer whenever you’re ready · no timer' : riddle ? 'next riddle: tomorrow morning' : ''}</span>
        <button className="round-back" onClick={() => { mounted.current = false; onClose(); }}>
          Done
        </button>
      </div>

      {(pending || recoveryLine) && (
        <div className="rs-reply" role="status">
          {pending ? (busy ? 'Otto is checking…' : reply?.line ?? 'A saved riddle action is waiting for confirmation.') : recoveryLine}
          {pending && <button className="lbtn" disabled={busy} onClick={() => void run()}>Check status</button>}
        </div>
      )}

      {!riddle && <div className="rs-empty">Your first riddle shows up tomorrow morning. Get your brain warmed up.</div>}

      {riddle && (
        <div className={`rs-body${open ? '' : ' closed'}`}>
          <div className="rs-riddle">{riddle.text}</div>

          {riddle.hints.length > 0 && (
            <ol className="rs-hints">
              {riddle.hints.map((h, i) => (
                <li key={i}>
                  <span>HINT {i + 1}</span>
                  {h}
                </li>
              ))}
            </ol>
          )}

          {open ? (
            <>
              <div className={`rs-reply${visibleReply ? ` v-${visibleReply.verdict}` : ''}`} aria-live="polite">
                {pending ? '' : statusLine}
              </div>
              <div className="rs-input">
                <div className={`rs-field${text ? '' : ' empty'}`}>{text || 'your answer…'}</div>
                <button className="lbtn" disabled={blocked || riddle.hintsLeft === 0} onClick={() => void run({ action: 'hint' })}>
                  {riddle.hintsLeft === 0 ? 'No hints left' : `Hint (${riddle.hintsLeft} left)`}
                </button>
              </div>
              <OnscreenKeyboard
                onInsert={(ch) => { if (!blocked) setDraft((d) => ({ ...d, text: (d.text + ch).slice(0, 80) })); }}
                onBackspace={() => { if (!blocked) setDraft((d) => ({ ...d, text: d.text.slice(0, -1) })); }}
                onSubmit={guess}
                submitLabel={busy ? 'Checking…' : 'Check ▶'}
                submitDisabled={blocked || !text.trim()}
              />
              <div className="rs-foot">
                <button className="rs-link" disabled={blocked} onClick={() => void run({ action: 'known' })}>
                  I already know this one → swap it
                </button>
                {confirmGiveUp ? (
                  <span className="rs-confirm">
                    Really give up?
                    <button className="rs-link warn" disabled={blocked} onClick={() => void run({ action: 'giveUp' })}>
                      Show me the answer
                    </button>
                    <button className="rs-link" onClick={() => setConfirmGiveUp(false)}>
                      Keep trying
                    </button>
                  </span>
                ) : (
                  <button className="rs-link" disabled={blocked} onClick={() => setConfirmGiveUp(true)}>
                    Give up
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className={`rs-result ${riddle.status}`}>
              <div className="rs-result-k">{riddle.status === 'solved' ? 'YOU CRACKED IT 🧠' : 'THE ANSWER'}</div>
              <div className="rs-answer">{riddle.answer}</div>
              {riddle.explain && <div className="rs-explain">{riddle.explain}</div>}
              {riddle.status === 'solved' && riddle.guesses > 0 && (
                <div className="rs-stats">
                  {riddle.guesses} guess{riddle.guesses === 1 ? '' : 'es'} · {riddle.hints.length} hint{riddle.hints.length === 1 ? '' : 's'}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
