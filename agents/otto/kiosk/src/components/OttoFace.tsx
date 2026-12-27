import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import type { Mood } from '../types';

export type OttoState = 'idle' | 'happy' | 'alert';

/**
 * Otto — an original geometric tech character (unbranded). Behaviors:
 *   idle   → float + blink + occasional gaze shift
 *   happy  → arced eyes + grin (tasks done)
 *   alert  → wide amber eyes + shake (phase transition due)
 *   night  → sleepy half-lids (quiet hours)
 * Same API will drive the Pixi scene in Phase 2e.
 */
export function OttoFace({ mood = 'day', state = 'idle' }: { mood?: Mood; state?: OttoState }) {
  const [blink, setBlink] = useState(false);
  const [gaze, setGaze] = useState(0);

  useEffect(() => {
    let bt = 0;
    let gt = 0;
    const blinkLoop = () => {
      bt = window.setTimeout(
        () => {
          setBlink(true);
          window.setTimeout(() => setBlink(false), 130);
          blinkLoop();
        },
        2200 + Math.random() * 3000,
      );
    };
    const gazeLoop = () => {
      gt = window.setTimeout(
        () => {
          setGaze([-1, 0, 1, 0][Math.floor(Math.random() * 4)]);
          gazeLoop();
        },
        2600 + Math.random() * 3400,
      );
    };
    blinkLoop();
    gazeLoop();
    return () => {
      window.clearTimeout(bt);
      window.clearTimeout(gt);
    };
  }, []);

  const sleepy = mood === 'night';
  const alert = state === 'alert';
  const happy = state === 'happy';
  const c = alert ? 'var(--amber)' : 'var(--cyan)';
  const eyeScaleY = happy ? 1 : sleepy ? 0.32 : blink ? 0.1 : alert ? 1.15 : 1;
  const gx = happy || alert ? 0 : gaze * 6;

  return (
    <motion.svg
      viewBox="0 0 240 240"
      style={{ width: '100%', height: '100%', overflow: 'visible' }}
      animate={alert ? { x: [0, -3, 3, -2, 2, 0] } : { y: [0, -9, 0] }}
      transition={
        alert
          ? { duration: 0.5, repeat: Infinity }
          : { duration: 4.2, repeat: Infinity, ease: 'easeInOut' }
      }
      aria-label="Otto"
    >
      <defs>
        <linearGradient id="ottoHead" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#16233f" />
          <stop offset="1" stopColor="#0a1120" />
        </linearGradient>
      </defs>

      {/* antenna */}
      <line x1="120" y1="46" x2="120" y2="30" stroke={c} strokeWidth="3" strokeLinecap="round" />
      <circle cx="120" cy="26" r="5" fill={c} style={{ filter: `drop-shadow(0 0 6px ${c})` }} />

      {/* head + screen */}
      <rect x="36" y="46" width="168" height="166" rx="40" fill="url(#ottoHead)" stroke={c} strokeWidth="2.5" />
      <rect x="58" y="72" width="124" height="98" rx="26" fill="#060c17" stroke="rgba(56,225,255,0.18)" strokeWidth="1.5" />

      {/* eyes */}
      <motion.g animate={{ x: gx }} transition={{ type: 'spring', stiffness: 200, damping: 18 }}>
        {happy ? (
          <>
            <path d="M82 128 q14 -20 28 0" fill="none" stroke={c} strokeWidth="8" strokeLinecap="round" />
            <path d="M130 128 q14 -20 28 0" fill="none" stroke={c} strokeWidth="8" strokeLinecap="round" />
          </>
        ) : (
          <>
            <motion.rect
              x="86"
              y="103"
              width="20"
              height="36"
              rx="10"
              fill={c}
              animate={{ scaleY: eyeScaleY }}
              transition={{ duration: 0.11 }}
              style={{ transformBox: 'fill-box', transformOrigin: 'center', filter: `drop-shadow(0 0 7px ${c})` }}
            />
            <motion.rect
              x="134"
              y="103"
              width="20"
              height="36"
              rx="10"
              fill={c}
              animate={{ scaleY: eyeScaleY }}
              transition={{ duration: 0.11 }}
              style={{ transformBox: 'fill-box', transformOrigin: 'center', filter: `drop-shadow(0 0 7px ${c})` }}
            />
          </>
        )}
      </motion.g>

      {/* mouth */}
      {happy ? (
        <path d="M98 150 q22 22 44 0" fill="none" stroke={c} strokeWidth="7" strokeLinecap="round" />
      ) : alert ? (
        <circle cx="120" cy="152" r="8" fill="none" stroke={c} strokeWidth="5" />
      ) : sleepy ? (
        <line x1="106" y1="152" x2="134" y2="152" stroke={c} strokeWidth="5" strokeLinecap="round" />
      ) : (
        <path d="M104 150 q16 12 32 0" fill="none" stroke={c} strokeWidth="6" strokeLinecap="round" />
      )}
    </motion.svg>
  );
}
