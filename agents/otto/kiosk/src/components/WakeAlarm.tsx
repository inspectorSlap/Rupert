import { motion } from 'framer-motion';
import { kidName } from '../data/schedule';
import { OttoFace } from './OttoFace';
import type { Mood } from '../types';

function hhmm(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * WAKE UP — the morning takeover. Sits above the screensaver. Two big answers, no checkboxes:
 * I'M UP ends the alarm (lights stay on); SNOOZE gives nine more minutes with the lights at a glow.
 * While snoozing it shows a calm, dim "snoozing until 7:39" with I'M UP still in reach.
 */
export function WakeAlarm({
  now,
  phase,
  snoozeUntil,
  mood,
  status,
  onUp,
  onSnooze,
}: {
  now: Date;
  phase: 'ringing' | 'snoozed';
  snoozeUntil: number | null;
  mood: Mood;
  status: string;
  onUp: () => void;
  onSnooze: () => void;
}) {
  const snoozed = phase === 'snoozed';
  return (
    <motion.div
      className={`wake-overlay${snoozed ? ' snoozed' : ''}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 1.2 }}
    >
      <div className="wake-sun" />
      <motion.div
        className="wake-card"
        initial={{ scale: 0.9, y: 30 }}
        animate={{ scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 120, damping: 16 }}
      >
        <div className="wake-k">{snoozed ? '◇ SNOOZING ◇' : '☀ GOOD MORNING ☀'}</div>
        <div className="wake-otto">
          <OttoFace mood={mood} state={snoozed ? 'idle' : 'happy'} />
        </div>
        <div className="wake-time">{hhmm(now.getTime())}</div>
        <div className="wake-title">{snoozed ? `Back at ${snoozeUntil ? hhmm(snoozeUntil) : ''}` : `Rise and shine, ${kidName}`}</div>
        {status && <div role="status">{status}</div>}
        <div className="wake-actions">
          <button className="wake-up" onClick={onUp}>
            I’M UP
          </button>
          {!snoozed && (
            <button className="wake-snooze" onClick={onSnooze}>
              SNOOZE · 9 MIN
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
