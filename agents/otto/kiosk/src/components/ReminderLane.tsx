import type { Reminder } from '../lib/headline';
import { chipLabel, type RiddleView } from '../lib/riddle';

/**
 * The top-bar REMINDER lane — day/week "things to remember" (wear green, spirit week,
 * picture day). These are NOT timed calendar events (those live in DayHeadline); they're
 * standing notes, so they get their own slim band with the violet "note" accent. A note
 * active today reads prominently ("TODAY · Wear green" / "THIS WEEK · Spirit week"); an
 * upcoming one is ghosted and carries its day ("THU · Wear green"). Nothing to remember →
 * nothing shown (the band collapses, like the headline).
 *
 * An open riddle rides at the front of the lane as a tappable chip ("MORNING RIDDLE · tap to
 * read") that opens the riddle sheet.
 */
export function ReminderLane({
  reminders,
  riddle,
  now,
  onOpenRiddle,
}: {
  reminders: Reminder[];
  riddle?: RiddleView | null;
  now?: Date;
  onOpenRiddle?: () => void;
}) {
  const showRiddle = riddle?.status === 'open' && onOpenRiddle && now;
  if (reminders.length === 0 && !showRiddle) return null;
  return (
    <div className="reminders" role="note" aria-label="Reminders">
      <span className="rm-k">📌 REMEMBER</span>
      <div className="rm-list">
        {showRiddle && (
          <button className="rm-chip rm-riddle" onClick={onOpenRiddle}>
            <span className="rm-tag">🧩 {chipLabel(riddle, now)}</span>
            <span className="rm-lbl">{now.getHours() < 12 ? 'think on it today · answer after school' : 'tap to answer'}</span>
          </button>
        )}
        {reminders.map((r) => (
          <span key={r.id} className={`rm-chip${r.today ? ' now' : ''}`}>
            <span className="rm-tag">{r.today ? (r.scope === 'week' ? 'THIS WEEK' : 'TODAY') : r.dayLabel}</span>
            <span className="rm-lbl">{r.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
