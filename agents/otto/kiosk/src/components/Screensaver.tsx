import { motion } from 'framer-motion';
import { OttoFace } from './OttoFace';

function clock(now: Date): string {
  const h = now.getHours();
  const m = now.getMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 || 12;
  return `${hh}:${m.toString().padStart(2, '0')} ${ampm}`;
}

/**
 * Screensaver. Two moods:
 *   sleep → past bedtime: black, a small sleepy Otto + the time. A night-light.
 *   away  → weekday school hours: lighter, an awake Otto quietly floating —
 *           nobody's home to use it, so Otto just idles until someone's back.
 * A touch anywhere wakes it (App re-arms after inactivity). Everything fades;
 * no hard cuts on the bedroom's big screen.
 */
export function Screensaver({
  now,
  mode,
  onWake,
}: {
  now: Date;
  mode: 'sleep' | 'away';
  onWake: () => void;
}) {
  const away = mode === 'away';
  return (
    <motion.div
      className={`screensaver${away ? ' away' : ''}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.9, ease: 'easeInOut' }}
      onPointerDown={onWake}
      role="button"
      aria-label={away ? 'Otto is idle — tap to use' : 'Otto is asleep — tap to wake'}
    >
      <div className="ss-otto">
        <OttoFace mood={away ? 'day' : 'night'} state="idle" />
      </div>
      <div className="ss-time">{clock(now)}</div>
      <div className="ss-hint">{away ? 'see you after school' : 'tap to wake'}</div>
    </motion.div>
  );
}
