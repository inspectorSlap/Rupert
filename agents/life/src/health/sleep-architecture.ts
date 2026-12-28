import { localDay } from '../platform/local-time';
import { settings } from '../profile/settings';
export interface SleepArchitecture {
  night:          string | null;
  sleepScore:     number | null;
  totalMin:       number | null;
  deepMin:        number | null;
  remMin:         number | null;
  lightMin:       number | null;
  awakeMin:       number | null;
  efficiencyPct:  number | null;
  restorativePct: number | null;
}

const num = (v: unknown): number | null =>
  (typeof v === 'number' && Number.isFinite(v)) ? v : null;

export function readSleepArchitecture(session: any): SleepArchitecture | null {
  if (!session || typeof session !== 'object') return null;

  const agg: Record<string, number> = {};
  if (Array.isArray(session.stages)) {
    for (const s of session.stages) {
      if (!s || typeof s.type !== 'string') continue;
      agg[s.type] = (agg[s.type] ?? 0) + (num(s.durationMinutes) ?? 0);
    }
  }
  const fromStages = (type: string): number | null => (type in agg ? agg[type] : null);
  const pick = (top: unknown, stageType: string): number | null => num(top) ?? fromStages(stageType);

  return {
    night:          typeof session.sessionDate === 'string' ? session.sessionDate
                    : (localDay(session.startTime, settings.static.timezone) || null),
    sleepScore:     (num(session.sleepScore) != null && session.sleepScore > 0) ? session.sleepScore : null,
    totalMin:       num(session.totalDurationMinutes) ?? num(session.durationMinutes),
    deepMin:        pick(session.deepMinutes,  'DEEP_SLEEP'),
    remMin:         pick(session.remMinutes,   'REM'),
    lightMin:       pick(session.lightMinutes, 'LIGHT_SLEEP'),
    awakeMin:       fromStages('AWAKE'),
    efficiencyPct:  num(session.efficiencyPct),
    restorativePct: num(session.restorativePct),
  };
}

export const SLEEP_STAGE_REFERENCE = {
  deepLowMin: 45,
  remLowMin:  60,
} as const;
