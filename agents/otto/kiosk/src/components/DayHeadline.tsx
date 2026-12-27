import { fmt12 } from '../lib/phases';
import { heroToday, type HeadlineEvent } from '../lib/headline';

/**
 * The top-of-screen headline (tiers 1 & 2 of the 3-tier focus). Most days it's a slim
 * "COMING UP" strip (the next 7 days; a day past Saturday reads "Next Wed") — the things to get ahead on. On a genuinely big-event
 * day (a SPECIAL today — a game, a trip, an appointment) it escalates into a bold hero
 * banner. Routine practice never forces the hero; it just lists. Nothing scheduled → nothing
 * shown (no faking a big thing on a quiet day).
 */
export function DayHeadline({ events }: { events: HeadlineEvent[] }) {
  if (events.length === 0) return null;

  const hero = heroToday(events);
  if (hero) {
    const next = events.find((e) => e !== hero);
    return (
      <div className="headline hero" role="status">
        <span className="hl-k">⚡ TODAY</span>
        <span className="hl-big">{hero.label}</span>
        {hero.time && <span className="hl-time">{fmt12(hero.time)}</span>}
        {next && (
          <span className="hl-then">
            then {next.dayLabel.toLowerCase()} · {next.label}
          </span>
        )}
      </div>
    );
  }

  const upcoming = events.slice(0, 3);
  return (
    <div className="headline strip">
      <span className="hl-k">COMING UP</span>
      <div className="hl-list">
        {upcoming.map((e) => (
          <span key={`${e.key}-${e.label}`} className={`hl-chip${e.special ? ' special' : ''}`}>
            <span className="hl-day">{e.dayLabel}</span>
            <span className="hl-lbl">{e.label}</span>
            {e.time && <span className="hl-t">{fmt12(e.time)}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}
