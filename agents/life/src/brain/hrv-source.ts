const HRV_NUMERIC_FIELDS = ['todayAvgRmssd', 'sevenDayAvgRmssd', 'baselineDropPct'] as const;

export function stripDoubleSourceHrv<T = any>(payload: T): T {
  const p = payload as any;
  const fr = p?.fullResult;
  if (!fr || typeof fr !== 'object') return payload;
  const isHrvResult = 'todayAvgRmssd' in fr || 'sevenDayAvgRmssd' in fr;
  if (!isHrvResult) return payload;

  const frClean: Record<string, any> = {};
  for (const [k, v] of Object.entries(fr)) {
    if (!(HRV_NUMERIC_FIELDS as readonly string[]).includes(k)) frClean[k] = v;
  }
  return { ...p, fullResult: frClean };
}
