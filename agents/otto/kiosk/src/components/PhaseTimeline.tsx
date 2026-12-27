import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { Phase } from '../types';
import { daySegments, fmt12, nowMinutes, toMinutes } from '../lib/phases';

/**
 * The day as a real rail: events are tiles SIZED BY THEIR REAL DURATION (a 3-hour trip
 * visibly dwarfs a 20-minute shower), spaced by the time between them — the gaps are a thin
 * CONNECTOR LINE showing the base state (free = green, school/sleep = soft bands). A single
 * "YOU ARE HERE" marker sits at the EXACT time point and glides smoothly across tiles and
 * gaps (measured from the rendered rail, animated), never snapping to a midpoint or jumping.
 */

/** Width weight ∝ an event's real duration — floored so a 20-min block stays readable, and
 *  capped so a long trip can't swallow the whole rail. */
function eventWeight(durM: number): number {
  return Math.max(1, Math.min(durM / 30, 7));
}

export function PhaseTimeline({
  phases,
  currentId,
  selectedId,
  now,
  wake,
  bed,
  onSelect,
}: {
  phases: Phase[];
  currentId: string | null;
  selectedId: string | null;
  now: Date;
  wake: string; // "HH:mm" — day rail start
  bed: string; // "HH:mm" — day rail end
  onSelect: (id: string) => void;
}) {
  const t = nowMinutes(now);
  const segs = daySegments(phases, toMinutes(wake), toMinutes(bed));
  const railRef = useRef<HTMLDivElement>(null);
  const [markerX, setMarkerX] = useState<number | null>(null);

  // Place the "you are here" marker at the exact time point by measuring the rendered rail:
  // the segment that holds `now`, offset by the real-time fraction within it. One element
  // across the whole rail → it travels continuously (CSS transition) instead of jumping.
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const kids = Array.from(rail.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !el.classList.contains('rl-now'),
    );
    let x: number | null = null;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (t >= s.startM && t < s.endM && s.endM > s.startM && kids[i]) {
        const f = (t - s.startM) / (s.endM - s.startM);
        x = kids[i].offsetLeft + f * kids[i].offsetWidth;
        break;
      }
    }
    setMarkerX(x);
  });

  return (
    <div className="rail" ref={railRef}>
      {segs.map((s, i) => {
        const nowHere = t >= s.startM && t < s.endM;
        if (s.type === 'base') {
          const dur = s.endM - s.startM;
          const weight = Math.max(0.7, Math.min(dur / 18, 9)); // ∝ duration, capped
          // Free is just a thin green connector line (no box, no label).
          // School/sleep are the "away" states, kept as a soft labeled band.
          const label = s.state === 'school' ? 'School' : s.state === 'sleep' ? 'Sleep' : '';
          return (
            <div
              key={`base-${i}`}
              className={`rl-base ${s.state}${nowHere ? ' now' : ''}`}
              style={{ flexGrow: weight, flexShrink: 1, flexBasis: 6 }}
            >
              {label && weight >= 1.8 && <span className="rl-base-lbl">{label}</span>}
            </div>
          );
        }
        const p = s.phase;
        const sel = p.id === selectedId;
        const past = !sel && s.endM <= t;
        const weight = eventWeight(s.endM - s.startM);
        return (
          <button
            key={p.id}
            className={`rl-ev${sel ? ' cur' : ''}${past ? ' past' : ''}${p.id === currentId ? ' nowev' : ''}`}
            style={{ '--acc': p.accent, flexGrow: weight } as CSSProperties}
            onClick={() => onSelect(p.id)}
          >
            <div className="t">{fmt12(p.start)}</div>
            <div className="n">{p.label}</div>
            {p.detail && <div className="d">{p.detail}</div>}
            <div className="bar" />
          </button>
        );
      })}
      {markerX != null && <span className="rl-now" style={{ left: `${markerX}px` }} aria-label="You are here" />}
    </div>
  );
}
