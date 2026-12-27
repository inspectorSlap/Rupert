/**
 * DEV-only debugging harness bar (never ships — App renders it under
 * `import.meta.env.DEV`). Time-travel the whole kiosk: freeze at any moment, step
 * forward/back, jump straight to a phase ("shower", "bedtime"), fast-forward, or drop
 * back to the live clock. Pairs with the `ottoctl` CLI (holidays / events / occurrences /
 * done / flips) — the CLI mutates Firestore, this drives the clock + view.
 */
import { type CSSProperties } from 'react';
import type { ClockApi } from '../lib/devClock';
import type { Phase } from '../types';
import { fmt12 } from '../lib/phases';

/** A Date on `base`'s calendar day at "HH:mm". */
function atTimeOn(base: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0);
}
const pad = (n: number) => String(n).padStart(2, '0');
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function DevBar({
  now,
  clock,
  phases,
  engine,
  noSaver,
  onNoSaver,
}: {
  now: Date;
  clock: ClockApi;
  phases: Phase[];
  engine: 'v1' | 'v2';
  noSaver: boolean;
  onNoSaver: (b: boolean) => void;
}) {
  const dow = now.toLocaleDateString(undefined, { weekday: 'short' });
  const date = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const jumps = phases.filter((p) => p.kind !== 'free');

  return (
    <div className="devbar" style={{ ['--dev' as string]: '#7cf' } as CSSProperties}>
      <div className="devbar-row">
        <span className="dev-tag">DEV</span>
        <span className={`dev-now${clock.active ? ' on' : ''}`}>
          {dow} {date} · {fmt12(timeValue(now))}
          <span className="dev-mode">{!clock.active ? 'LIVE' : clock.running ? '▶ running' : '❚❚ frozen'}</span>
        </span>

        <input
          className="dev-time"
          type="time"
          value={timeValue(now)}
          onChange={(e) => e.target.value && clock.setAt(atTimeOn(now, e.target.value))}
          aria-label="set time"
        />

        <span className="dev-grp">
          <button className="dev-b" onClick={() => clock.step(-24 * 60)} title="prev day">
            ◀ day
          </button>
          <button className="dev-b" onClick={() => clock.step(24 * 60)} title="next day">
            day ▶
          </button>
        </span>

        <span className="dev-grp">
          {[-60, -10, -1, 1, 10, 60].map((d) => {
            const sign = d > 0 ? '+' : '−';
            const label = Math.abs(d) === 60 ? `${sign}1h` : `${sign}${Math.abs(d)}m`;
            return (
              <button key={d} className="dev-b" onClick={() => clock.step(d)}>
                {label}
              </button>
            );
          })}
        </span>

        <span className="dev-grp">
          {clock.running ? (
            <button className="dev-b" onClick={clock.pause} title="freeze">
              ❚❚
            </button>
          ) : (
            <button className="dev-b" onClick={clock.play} title="run at real speed">
              ▶
            </button>
          )}
          <button className="dev-b" onClick={clock.live} title="back to the real clock">
            ● live
          </button>
        </span>

        <label className="dev-check">
          <input type="checkbox" checked={noSaver} onChange={(e) => onNoSaver(e.target.checked)} />
          no&nbsp;saver
        </label>
        <span className={`dev-engine ${engine}`}>engine {engine}</span>
      </div>

      {jumps.length > 0 && (
        <div className="devbar-row jumps">
          <span className="dev-jlabel">jump to:</span>
          {jumps.map((p) => (
            <button
              key={p.id}
              className="dev-chip"
              style={{ ['--acc' as string]: p.accent } as CSSProperties}
              onClick={() => clock.setAt(atTimeOn(now, p.start))}
              title={`${fmt12(p.start)}${p.end ? `–${fmt12(p.end)}` : ''}`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
