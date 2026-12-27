import { useEffect, useMemo, useState } from 'react';
import { TWO_TRUTHS } from '../data/twoTruths';
import { LIE_DETECTOR_GOAL, ROUNDS_PER_SESSION, dealRound, parseProgress, pickSession, recordRound, type TruthProgress } from '../lib/twoTruths';

const KEY = 'otto.twoTruths';

/** The session in play, kept for the app session so leaving the tab mid-round doesn't lose it. */
let inPlay: { ids: string[]; i: number; score: number } | null = null;
const byId = new Map(TWO_TRUTHS.map((r) => [r.id, r]));

function load(): TruthProgress {
  try {
    return parseProgress(localStorage.getItem(KEY));
  } catch {
    return parseProgress(null);
  }
}
function save(p: TruthProgress) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage blocked: progress lasts this session */
  }
}

/**
 * Chapter 4, part 1: Two Truths and a Lie. Otto says three things; two are true, one is a lie. He
 * taps the lie, then every claim flips to show TRUE / LIE and how we know. Five rounds a session.
 * `onCaught(total)` reports the running total of caught lies (the Lie Detector badge is at 25).
 */
export function TwoTruths({ onCaught }: { onCaught?: (total: number) => void }) {
  const [progress, setProgress] = useState<TruthProgress>(load);
  const [session, setSession] = useState(() => {
    const kept = inPlay?.ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    return kept && kept.length === inPlay?.ids.length ? kept : pickSession(TWO_TRUTHS, progress.seen, Math.random);
  });
  const [i, setI] = useState(() => (inPlay && session.length ? inPlay.i : 0));
  const [picked, setPicked] = useState<number | null>(null);
  const [score, setScore] = useState(() => (inPlay ? inPlay.score : 0));
  useEffect(() => {
    inPlay = i < session.length ? { ids: session.map((r) => r.id), i: picked === null ? i : i + 1, score } : null;
  }, [session, i, picked, score]);
  const dealt = useMemo(() => (session[i] ? dealRound(session[i], Math.random) : null), [session, i]);
  const done = i >= session.length;

  const pick = (k: number) => {
    if (picked !== null || !dealt) return;
    setPicked(k);
    const caught = !dealt.claims[k].truth;
    if (caught) setScore((s) => s + 1);
    const next = recordRound(progress, dealt.round.id, caught, TWO_TRUTHS.length);
    setProgress(next);
    save(next);
    if (caught) onCaught?.(next.caught);
  };

  const nextRound = () => {
    setPicked(null);
    setI((n) => n + 1);
  };

  const again = () => {
    setSession(pickSession(TWO_TRUTHS, progress.seen, Math.random));
    setI(0);
    setPicked(null);
    setScore(0);
  };

  if (done) {
    const toGo = Math.max(0, LIE_DETECTOR_GOAL - progress.caught);
    return (
      <div className="tt tt-summary">
        <div className="tt-k">SESSION COMPLETE</div>
        <div className="tt-score">
          {score}
          <span>/ {session.length}</span>
        </div>
        <div className="tt-verdict">
          {score === session.length ? 'Otto couldn’t fool you once.' : score >= 3 ? 'You caught most of Otto’s lies.' : 'Otto got a few past you. Rematch?'}
        </div>
        <div className="tt-total">
          {progress.caught} lies caught in all{toGo > 0 ? ` · ${toGo} more for Lie Detector Lv 1` : ' · Lie Detector ✓'}
        </div>
        <button className="lbtn primary wide" onClick={again}>
          Play again ▶
        </button>
      </div>
    );
  }

  if (!dealt) return null;
  const revealed = picked !== null;
  const caught = revealed && !dealt.claims[picked].truth;
  return (
    <div className="tt">
      <div className="tt-head">
        <span className="tt-k">
          ROUND {i + 1} / {ROUNDS_PER_SESSION} · {dealt.round.topic.toUpperCase()}
        </span>
        <span className="tt-pips" aria-hidden>
          {session.map((_, n) => (
            <i key={n} className={n < i ? 'done' : n === i ? 'now' : ''} />
          ))}
        </span>
      </div>
      <div className="tt-ask">{revealed ? (caught ? 'Caught him! That was the lie.' : 'Otto fooled you — that one’s true.') : 'Two are true. One is Otto lying. Tap the lie.'}</div>
      <div className="tt-claims">
        {dealt.claims.map((c, k) => {
          const state = !revealed ? '' : c.truth ? ' is-true' : ' is-lie';
          return (
            <button key={k} className={`tt-claim${state}${picked === k ? ' picked' : ''}`} onClick={() => pick(k)} disabled={revealed}>
              {revealed && <span className="tt-tag">{c.truth ? 'TRUE' : 'LIE'}</span>}
              <span className="tt-text">{c.text}</span>
              {revealed && <span className="tt-why">{c.why}</span>}
            </button>
          );
        })}
      </div>
      <div className="tt-foot">
        {revealed && (
          <button className="lbtn primary" onClick={nextRound}>
            {i + 1 < session.length ? 'Next round ▶' : 'See score ▶'}
          </button>
        )}
      </div>
    </div>
  );
}
