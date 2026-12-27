import { ScriptContext, ScriptDoc } from './types';
import { readSleepArchitecture } from '../health/sleep-architecture';

export function isSessionSettled(endIso: string | null, wakeConfirmedEnd: string | null): boolean {
  return endIso != null && wakeConfirmedEnd != null && wakeConfirmedEnd === endIso;
}

export interface SleepQualityResult {
  available:         boolean;
  sessionDate:       string | null;
  sleepScore:        number | null;
  totalMinutes:      number | null;
  deepMinutes:       number | null;
  remMinutes:        number | null;
  awakeMinutes:      number | null;
  sessionEndIso:      string | null;
  sessionDurationMin: number | null;
  awakeFraction:      number | null;
  completenessOk:     boolean;
  scoreLow:          boolean;
  scoreCritical:     boolean;
  durationShort:     boolean;
  deepInsufficient:  boolean;
  remInsufficient:   boolean;
}

export async function sleepQualityScript(ctx: ScriptContext): Promise<SleepQualityResult> {
  const session = await ctx.getLatestSleepSession();

  if (!session) {
    return {
      available: false, sessionDate: null, sleepScore: null,
      totalMinutes: null, deepMinutes: null, remMinutes: null, awakeMinutes: null,
      sessionEndIso: null, sessionDurationMin: null, awakeFraction: null, completenessOk: false,
      scoreLow: false, scoreCritical: false, durationShort: false,
      deepInsufficient: false, remInsufficient: false,
    };
  }

  const arch     = readSleepArchitecture(session);
  const score    = arch?.sleepScore ?? null;
  const totalMin = arch?.totalMin   ?? null;
  const deepMin  = arch?.deepMin    ?? 0;
  const remMin   = arch?.remMin     ?? 0;
  const awakeMin = arch?.awakeMin   ?? 0;

  const scoreLowThreshold      = ctx.config.scoreLowThreshold      ?? 60;
  const scoreCriticalThreshold = ctx.config.scoreCriticalThreshold ?? 40;
  const durationShortMinutes   = ctx.config.durationShortMinutes   ?? 360;
  const deepMinMinutes         = ctx.config.deepMinMinutes         ?? 45;
  const remMinMinutes          = ctx.config.remMinMinutes          ?? 60;

  const endIso        = ((session as any).endTime as string | undefined) ?? null;
  const confirmedEnd  = ((session as any).wakeConfirmedEnd as string | undefined) ?? null;
  const awakeFraction = (totalMin != null && totalMin > 0) ? Number((awakeMin / totalMin).toFixed(3)) : null;
  const completenessOk = isSessionSettled(endIso, confirmedEnd);

  return {
    available:          true,
    sessionDate:        session.sessionDate ?? null,
    sleepScore:         score,
    totalMinutes:       totalMin,
    deepMinutes:        deepMin   > 0 ? deepMin  : null,
    remMinutes:         remMin    > 0 ? remMin   : null,
    awakeMinutes:       awakeMin  > 0 ? awakeMin : null,
    sessionEndIso:      endIso,
    sessionDurationMin: totalMin,
    awakeFraction,
    completenessOk,
    scoreLow:          completenessOk && score != null && score < scoreLowThreshold,
    scoreCritical:     completenessOk && score != null && score < scoreCriticalThreshold,
    durationShort:     completenessOk && totalMin != null && totalMin < durationShortMinutes,
    deepInsufficient:  completenessOk && deepMin > 0 && deepMin < deepMinMinutes,
    remInsufficient:   completenessOk && remMin  > 0 && remMin  < remMinMinutes,
  };
}

export const SLEEP_QUALITY_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:            'Sleep Quality Check',
  description:     'Reads the latest sleep session and flags poor score, short duration, or insufficient deep/REM stages.',
  ownerType:       'signal',
  functionName:    'sleep-quality',
  dataInputs:      ['sleep'],
  thresholds:      [],
  cooldownMinutes: 1440,
  enabled:         true,
  currentState:    {},
  config: {
    scoreLowThreshold:      60,
    scoreCriticalThreshold: 40,
    durationShortMinutes:   360,
    deepMinMinutes:         45,
    remMinMinutes:          60,
    sleepSource:            'ultrahuman',
  },
};
