import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { motion } from 'framer-motion';
import { OttoFace, type OttoState } from './OttoFace';
import type { Mood } from '../types';

export type TakeoverTone = 'alert' | 'confirm' | 'celebrate';

export interface AlarmPhase {
  label: string;
  accent: string;
  sub?: string;
  kicker?: string; // overrides the default banner (e.g. "◤ GET READY ◥")
}

// How long an untouched takeover holds before it auto-returns to the home viewport.
// A get-ready / time-to-leave alarm holds 3 min, then returns on its own; the
// celebrate "nice work" is a quick beat. A confirm lock never auto-dismisses.
const ALARM_TIMEOUT_MS = 3 * 60 * 1000;
const CELEBRATE_TIMEOUT_MS = 12 * 1000;

/**
 * Full-screen takeover. NEVER carries checkboxes — the get-ready checklist lives on
 * the home TILE (the GET READY screen), not here. Three tones:
 *   'alert'     — flashy "time to get ready" / "time to leave" (Otto alert, chevrons
 *                 + pulse). A short prose line, then GOT IT → back to the tile.
 *   'confirm'   — homework-style, calm + BLOCKING, two screens: an announce
 *                 ("do homework now → OK") then a PLAIN, FLAT hold
 *                 ("done with homework?"). No flashing during the work.
 *   'celebrate' — the positive counterpart (Otto happy, "nice work") — the reward.
 */
export function TransitionAlarm({
  phase,
  mood,
  tone = 'alert',
  sound = true,
  onConfirm,
  onDismiss,
}: {
  phase: AlarmPhase;
  mood: Mood;
  tone?: TakeoverTone;
  sound?: boolean;
  onConfirm?: (done: boolean) => void; // confirm lock: true = "YES — done", false = "Not yet"
  onDismiss: () => void;
}) {
  const celebrate = tone === 'celebrate';
  const confirm = tone === 'confirm';
  const [stage, setStage] = useState<'announce' | 'hold'>('announce');
  const flat = confirm && stage === 'hold';

  // Auto-return to the home viewport after the timeout. Keep onDismiss in a ref so the
  // parent's 10s clock re-render (a fresh onDismiss closure each tick) can't restart the
  // timer — listing onDismiss in the deps cleared it every 10s, so it never fired and
  // the alarm stuck on screen.
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  useEffect(() => {
    if (confirm) return; // a lock waits until confirmed
    const t = window.setTimeout(() => onDismissRef.current(), celebrate ? CELEBRATE_TIMEOUT_MS : ALARM_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [celebrate, confirm]);

  useEffect(() => {
    if (!sound || flat) return; // no chime on the calm flat screen
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      const notes = celebrate ? [523, 659, 784, 1047] : confirm ? [523, 392] : [660, 660, 880];
      const beep = (t0: number, freq: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = celebrate ? 'triangle' : 'square';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + t0);
        gain.gain.exponentialRampToValueAtTime(confirm ? 0.09 : 0.14, ctx.currentTime + t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t0 + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + t0);
        osc.stop(ctx.currentTime + t0 + 0.24);
      };
      notes.forEach((f, i) => beep(i * 0.18, f));
      const close = window.setTimeout(() => void ctx.close(), 1600);
      return () => window.clearTimeout(close);
    } catch {
      /* audio blocked (no gesture) — visual only */
    }
  }, [sound, celebrate, confirm, flat]);

  const kicker = phase.kicker ?? (celebrate ? '◣ NICE WORK ◢' : confirm ? '◇ HEADS UP ◇' : '◤ IT’S TIME ◥');
  const ottoState: OttoState = celebrate ? 'happy' : 'alert';

  return (
    <motion.div
      className={`alarm-overlay${celebrate ? ' celebrate' : ''}${confirm ? ' confirm' : ''}${flat ? ' flat' : ''}`}
      style={{ '--acc': phase.accent } as CSSProperties}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      {!confirm && <div className="alarm-stripes" />}

      {flat ? (
        <motion.div className="flatlock" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <div className="flatq">Done with your {phase.label.toLowerCase()}?</div>
          <div className="lock-actions">
            <button
              className="alarm-go allset"
              onClick={() => {
                onConfirm?.(true); // records it done — no more "nice work" on homework that wasn't done
                onDismiss();
              }}
            >
              YES — DONE
            </button>
            <button
              className="lock-not"
              onClick={() => {
                onConfirm?.(false); // leaves it open → surfaces as "⏳ waiting"
                onDismiss();
              }}
            >
              Not yet
            </button>
          </div>
        </motion.div>
      ) : (
        <motion.div
          className="alarm-card"
          initial={{ scale: 0.84, y: 24 }}
          animate={{ scale: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 260, damping: 18 }}
        >
          <div className="alarm-k">{kicker}</div>
          <div className="alarm-otto">
            <OttoFace mood={mood} state={ottoState} />
          </div>
          <div className="alarm-phase">{phase.label}</div>

          {confirm ? (
            <>
              <div className="alarm-sub big">Time to do your {phase.label.toLowerCase()} now.</div>
              <button className="alarm-go" onClick={() => setStage('hold')}>
                OK
              </button>
            </>
          ) : (
            <>
              {phase.sub && <div className="alarm-sub">{phase.sub}</div>}
              <button className={`alarm-go${celebrate ? ' allset' : ''}`} onClick={onDismiss}>
                {celebrate ? 'AWESOME!' : 'GOT IT!'}
              </button>
            </>
          )}
        </motion.div>
      )}
    </motion.div>
  );
}
