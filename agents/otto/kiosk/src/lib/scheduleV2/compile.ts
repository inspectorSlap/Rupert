import { compileDay as compileSchedule } from '../../../../functions/src/lib/scheduleV2/compile';
import { ACCENT } from '../../data/accents';
import type { Baseline, DayState, Fixture, Itinerary, Occurrence, OneOff } from './types';

export { dateKey } from '../../../../functions/src/lib/scheduleV2/compile';

/** Add presentation colors to the same pure compiler used by functions. */
export function compileDay(
  baseline: Baseline,
  fixtures: Fixture[],
  occurrences: Occurrence[],
  oneoffs: OneOff[],
  state: DayState,
  date: Date,
): Itinerary {
  const { flags, phases } = compileSchedule(baseline, fixtures, occurrences, oneoffs, state, date);
  return { flags, phases: phases.map((phase) => ({ ...phase, accent: ACCENT[phase.kind] ?? 'var(--ink-dim)' })) };
}
