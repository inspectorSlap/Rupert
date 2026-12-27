export interface StepRecord { origin: string; start: string; end: string; count: number }

export const PHONE_STEP_ORIGINS = ['com.android.healthconnect.phone'];
export const isPhoneOrigin = (origin: string, prefixes: string[] = PHONE_STEP_ORIGINS): boolean =>
  prefixes.some(p => origin === p || origin.startsWith(p + '.'));

export function phoneStepsSince(records: StepRecord[], phoneOrigins: string[], resetAtMs: number): number {
  let total = 0;
  for (const r of records) {
    if (!isPhoneOrigin(r.origin, phoneOrigins) || !(r.count > 0)) continue;
    const s = new Date(r.start).getTime(), e = new Date(r.end).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= resetAtMs) continue;
    total += s >= resetAtMs || e <= s ? r.count : r.count * (e - resetAtMs) / (e - s);
  }
  return Math.floor(total);
}

export function wakeFires(x: { phoneStepsSinceReset: number; floor: number }): boolean {
  return x.phoneStepsSinceReset >= x.floor;
}
