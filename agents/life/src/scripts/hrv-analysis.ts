import { ScriptContext, ScriptDoc } from './types';
import { computeNightlyHrv } from '../signals/derive/health';

export interface HrvAnalysisResult {
  available:          boolean;
  sessionDate:        string | null;
  todayAvgRmssd:      number | null;
  sevenDayAvgRmssd:   number | null;
  baselineDropPct:    number | null;
  absoluteLow:        boolean;
  baselineDrop25:     boolean;
  baselineDrop15:     boolean;
}

const NO_DATA = (sessionDate: string | null): HrvAnalysisResult => ({
  available: false, sessionDate, todayAvgRmssd: null, sevenDayAvgRmssd: null, baselineDropPct: null,
  absoluteLow: false, baselineDrop25: false, baselineDrop15: false,
});

export async function hrvAnalysisScript(ctx: ScriptContext): Promise<HrvAnalysisResult> {
  const session = await ctx.getLatestSleepSession();
  const sessionDate: string | null = session ? String(session.sessionDate ?? session.id ?? '') || null : null;
  if (!sessionDate) return NO_DATA(null);

  const recent = await ctx.getRecentDailyMetrics(40);
  const night = recent.find(d => d?.date === sessionDate) ?? null;
  if (typeof night?.avgSleepHrv !== 'number') return NO_DATA(sessionDate);

  const hrv = computeNightlyHrv(night, recent);
  const absoluteLowMs           = Number(ctx.config.absoluteLowMs           ?? 25);
  const baselineCriticalDropPct = Number(ctx.config.baselineCriticalDropPct ?? 25);
  const baselineWarningDropPct  = Number(ctx.config.baselineWarningDropPct  ?? 15);
  const dropPct = hrv.deltaPct != null ? -hrv.deltaPct : null;

  const absoluteLow = hrv.nightlyHrvMs! < absoluteLowMs;
  const critical    = !absoluteLow && dropPct != null && dropPct > baselineCriticalDropPct;
  const warning     = !absoluteLow && !critical && dropPct != null && dropPct > baselineWarningDropPct;

  return {
    available:        true,
    sessionDate,
    todayAvgRmssd:    hrv.nightlyHrvMs,
    sevenDayAvgRmssd: hrv.sevenDayBaselineMs,
    baselineDropPct:  dropPct,
    absoluteLow,
    baselineDrop25:   critical,
    baselineDrop15:   warning,
  };
}

export const HRV_ANALYSIS_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:            'HRV Analysis',
  description:     'Compares the woken night\'s nightly sleep HRV against its 7-day nightly baseline. Flags the single highest tier crossed: critically low, significant drop, or mild drop.',
  ownerType:       'signal',
  functionName:    'hrv-analysis',
  dataInputs:      ['hrv'],
  thresholds:      [],
  cooldownMinutes: 1440,
  enabled:         true,
  currentState:    {},
  config: {
    absoluteLowMs:          25,
    baselineCriticalDropPct: 25,
    baselineWarningDropPct:  15,
  },
};
