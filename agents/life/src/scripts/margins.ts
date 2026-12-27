export interface Margin {
  script: string;
  label: string;
  value: string;
  fireKey: string;
  clearKey?: string;
  dir: 'below' | 'above';
  bandPct?: number;
}

export const MARGINS: Margin[] = [
  { script: 'hrv-analysis',  label: 'HRV drop vs your 7-day average', value: 'baselineDropPct', fireKey: 'baselineWarningDropPct', dir: 'above', bandPct: 0.34 },
  { script: 'sleep-quality', label: 'sleep score',  value: 'sleepScore',   fireKey: 'scoreLowThreshold',    dir: 'below' },
  { script: 'sleep-quality', label: 'total sleep',  value: 'totalMinutes', fireKey: 'durationShortMinutes', dir: 'below' },
  { script: 'sleep-quality', label: 'deep sleep',   value: 'deepMinutes',  fireKey: 'deepMinMinutes',       dir: 'below' },
  { script: 'sleep-quality', label: 'REM',          value: 'remMinutes',   fireKey: 'remMinMinutes',        dir: 'below' },
  { script: 'daily-metrics', label: 'resting HR (elevated)', value: 'restingHR', fireKey: 'hrElevatedBpm', clearKey: 'hrElevatedClearBpm', dir: 'above' },
  { script: 'daily-metrics', label: 'resting HR (low)',      value: 'restingHR', fireKey: 'hrLowBpm',      clearKey: 'hrLowClearBpm',      dir: 'below' },
];

export function nearFiring(v: number, fire: number, dir: 'below' | 'above', clear?: number | null, bandPct = 0.15): boolean {
  const fired = dir === 'below' ? v < fire : v > fire;
  if (fired) return false;
  if (clear != null && Number.isFinite(clear) && clear !== fire) return dir === 'below' ? v < clear : v > clear;
  const edge = dir === 'below' ? fire * (1 + bandPct) : fire * (1 - bandPct);
  return dir === 'below' ? v <= edge : v >= edge;
}
