import { type CSSProperties } from 'react';
import { dateKey, fmt12, resolveDayPhases } from '../lib/phases';
import { compileDay } from '../lib/scheduleV2/compile';
import type { DayHIL, OttoData } from '../store/otto';

const EMPTY_HIL: DayHIL = { done: [], choices: {}, skipped: [], held: false, heldBlockId: null, tokens: 0 };

/**
 * A day's scheduled items via whichever engine is active. Only TODAY carries live HIL
 * (the child's "already did it" / flips); the other columns are the plain baseline, since
 * there are no runtime signals for a day that isn't happening yet.
 */
function dayPhases(data: OttoData, d: Date, hil: DayHIL) {
  if (data.scheduleEngine === 'v2' && data.scheduleV2) {
    const { baseline, fixtures, occurrences, oneoffs } = data.scheduleV2;
    return compileDay(baseline, fixtures, occurrences, oneoffs, { date: dateKey(d), done: hil.done, choices: hil.choices, skipped: hil.skipped, tokens: hil.tokens }, d).phases;
  }
  return resolveDayPhases(data.routineWeek, data.routineOverrides, d);
}

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/**
 * The whole week at a glance — one column per day (Sun–Sat of the current week),
 * each listing that day's scheduled items with times. Per-date overrides are applied
 * for the actual dates, so "this week's practice moved to Thursday" shows up here.
 * Read-only; today's column is highlighted.
 */
export function WeekView({ data, now, hil }: { data: OttoData; now: Date; hil?: DayHIL }) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()); // Sunday
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const todayKey = now.toDateString();

  const fmtDate = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const range = `${fmtDate(days[0])} – ${fmtDate(days[6])}`;

  return (
    <>
      <div className="topbar">
        <div className="datestack">
          <div className="day">THIS WEEK</div>
          <div className="date">{range}</div>
        </div>
      </div>

      <div className="weekgrid">
        {days.map((d) => {
          const isToday = d.toDateString() === todayKey;
          const phases = dayPhases(data, d, isToday ? hil ?? EMPTY_HIL : EMPTY_HIL);
          return (
            <div className={`wk-day${isToday ? ' today' : ''}`} key={d.toISOString()}>
              <div className="wk-head">
                <span className="wk-dow">{DOW[d.getDay()]}</span>
                <span className="wk-num">{d.getDate()}</span>
                {isToday && <span className="wk-today">TODAY</span>}
              </div>
              <div className="wk-list scrolllist">
                {phases.length === 0 ? (
                  <div className="wk-empty">{data.ready ? 'Free day' : '…'}</div>
                ) : (
                  phases.map((p) => (
                    <div className="wk-item" key={p.id} style={{ '--acc': p.accent } as CSSProperties}>
                      <div className="wk-time">
                        {fmt12(p.start)}
                        {p.end ? `–${fmt12(p.end)}` : ''}
                      </div>
                      <div className="wk-label">{p.label}</div>
                      {p.detail && <div className="wk-detail">{p.detail}</div>}
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
