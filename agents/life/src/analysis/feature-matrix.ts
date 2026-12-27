import { settings } from '../profile/settings';
import { SignalReader } from '../signals/reader';
import { startOfDay } from '../utils/date';

export const SAMSUNG_RING_START = settings.firstRingFrom;
export const SAMSUNG_RING_END = settings.firstRingTo;
export const UH_CLEAN_HRV_FROM = settings.cleanStart;

export type MatrixRow = Record<string, string | number | null>;

export const MATRIX_COLUMNS: Record<string, string> = {
  date: 'YYYY-MM-DD (the WAKE day for sleep/ring metrics; the WORK day for work metrics, 05:00 rollover)',
  dow: 'weekday 0=Mon … 6=Sun', weekend: '1 on Sat/Sun',
  era: `ring device: 'samsung' (${settings.firstRingFrom} → ${settings.firstRingTo}) | 'ultrahuman' (after) | null (no ring) — standardize ring metrics WITHIN an era`,
  sleep_hrv_ms: `nightly sleeping HRV (Samsung vitality shrv | Ultrahuman nightly, clean from ${settings.cleanStart})`,
  sleep_hr_bpm: 'nightly sleeping / resting HR (Samsung shr | Ultrahuman resting HR)',
  sleep_asleep_min: 'minutes asleep (null when the device did not cover the night)',
  sleep_deep_min: 'deep sleep minutes', sleep_rem_min: 'REM minutes', sleep_efficiency: 'asleep / in bed, %',
  bed_local_min: 'bedtime as minutes after 18:00 local (e.g. 300 = 23:00; >360 = after midnight)',
  wake_local_min: 'wake time as minutes after midnight local',
  uh_sleep_score: 'Ultrahuman sleep score', uh_toss_turns: 'Ultrahuman restlessness (toss & turns)', uh_temp_dev: 'Ultrahuman skin temp deviation °C',
  uh_recovery_index: 'Ultrahuman recovery index', uh_movement_index: 'Ultrahuman movement index',
  sam_spo2: 'Samsung overnight SpO2 mean %', sam_resp_rate: 'Samsung overnight respiratory rate', sam_skin_temp_delta: 'Samsung skin temp vs its baseline °C',
  sam_stress: 'Samsung daytime stress mean', sam_vitality: 'Samsung vitality score', sam_sleep_regularity: 'Samsung sleep regularity',
  sam_exercise_min: 'Samsung recorded exercise minutes',
  steps: 'daily steps (phone total; Samsung Health history back to 2018)',
  weight_lb: 'weight (scale)', body_fat_pct: 'body fat %', weight_delta_lb: 'change vs previous weigh-in (bloat signal)',
  commits: 'GitHub commits that work day (all 3 accounts)', commit_repos: 'distinct repos',
  [`commits_${settings.workspaceOne}`]: `commits in ${settings.workspaceOne}`, [`commits_${settings.workspaceTwo}`]: `commits in ${settings.workspaceTwo} (work)`, commits_personal: 'commits in personal repos',
  first_commit_min: 'first commit, minutes after midnight local', last_commit_min: 'last commit, minutes after the work day\'s midnight (>1440 = after midnight)',
  late_commits: 'commits 23:00–04:59',
  temp_mean_f: 'outdoor temp mean °F', temp_max_f: 'outdoor temp max °F', humidity: 'humidity %', pressure_hpa: 'barometric pressure mean',
  pressure_range_hpa: 'pressure range over the day', wet_readings: 'hourly readings with rain/snow', daylight_min: 'daylight minutes',
  kp_max: 'geomagnetic Kp max', kp_mean: 'Kp mean', bz_min: 'IMF Bz minimum nT', bz_south_share: 'share of Bz samples ≤ the sustained-Bz fire value',
  wind_max: 'solar wind speed max km/s', solar_firing_min: 'minutes any Solar Storm rule was FIRING (null before the event log)',
  calendar_events: `calendar events that day (history from ${settings.calendarHistoryFrom})`, calendar_min: 'timed calendar minutes',
  claude_weekly_pct: 'Claude plan weekly usage % (max that day)',
  stops: 'location stops recorded', places: 'distinct places', away_min: 'minutes at non-home stops',
  prints: '3D prints finished',
  life_events: `${settings.operatorName}-labelled events covering the day (kinds, comma-separated) — ground truth`,
  life_event_severity: 'max severity of those events (1–3)',
};

const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const localMinutes = (iso: string | null | undefined) => {
  if (!iso) return null;
  const t = new Date(iso).toLocaleTimeString('en-GB', { timeZone: settings.static.timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
const fromSix = (min: number | null) => (min == null ? null : (min - 18 * 60 + 1440) % 1440);

export async function buildFeatureMatrix(opts: { asOf: string; from?: string; includeLifeEvents?: boolean }): Promise<MatrixRow[]> {
  const from = opts.from ?? settings.historyFrom;
  const w = { from, to: opts.asOf };
  const [sleep, hrv, hr, steps, rec, body, sam, work, weather, solar, cal, ai, printer, life, loc] = await Promise.all([
    SignalReader.series('sleep', w), SignalReader.series('hrv', w), SignalReader.series('heart-rate', w), SignalReader.series('steps', w),
    SignalReader.series('recovery', w), SignalReader.series('body', w), SignalReader.series('samsung-health', w),
    SignalReader.daily('work-activity', w), SignalReader.daily('weather', w), SignalReader.daily('solar', w), SignalReader.daily('calendar', w),
    SignalReader.daily('ai-usage', w), SignalReader.daily('printer', w),
    opts.includeLifeEvents === false ? Promise.resolve([]) : SignalReader.daily('life-events', w),
    SignalReader.locationWindow(new Date(startOfDay(from)).toISOString(), 5000),
  ]);
  const rows = new Map<string, MatrixRow>();
  const row = (d: string) => {
    if (d > opts.asOf || d < from) return null;
    let r = rows.get(d);
    if (!r) {
      const dow = (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
      r = { date: d, dow, weekend: dow >= 5 ? 1 : 0, era: null };
      rows.set(d, r);
    }
    return r;
  };

  for (const v of sam) {
    const r = row(v.key); if (!r) continue; const s = v.value;
    if (v.key >= SAMSUNG_RING_START && v.key <= SAMSUNG_RING_END && (s.sleepingHrv != null || s.sleep)) r.era = 'samsung';
    if (r.era === 'samsung') {
      r.sleep_hrv_ms = n(s.sleepingHrv); r.sleep_hr_bpm = n(s.sleepingHr);
      r.sleep_asleep_min = n(s.sleep?.asleepMinutes); r.sleep_deep_min = n(s.sleep?.deepMinutes); r.sleep_rem_min = n(s.sleep?.remMinutes);
      r.sleep_efficiency = n(s.sleep?.efficiencyPct);
      r.bed_local_min = fromSix(localMinutes(s.sleep?.start)); r.wake_local_min = localMinutes(s.sleep?.end);
    }
    r.sam_spo2 = n(s.spo2Mean); r.sam_resp_rate = n(s.respiratoryRate); r.sam_skin_temp_delta = n(s.skinTempDeltaC);
    r.sam_stress = n(s.stressMean); r.sam_vitality = n(s.vitalityScore); r.sam_sleep_regularity = n(s.sleepRegularity);
    r.sam_exercise_min = n(s.exerciseMinutes);
    if (n(s.steps) != null) r.steps = n(s.steps);
    if (n(s.weightLb) != null) { r.weight_lb = n(s.weightLb); r.body_fat_pct = n(s.bodyFatPct); }
  }
  for (const v of sleep) {
    const r = row(v.key); if (!r || v.key <= SAMSUNG_RING_END) continue; const s = v.value;
    r.era = 'ultrahuman';
    r.sleep_asleep_min = n(s.totalDurationMinutes); r.sleep_deep_min = n(s.deepMinutes); r.sleep_rem_min = n(s.remMinutes);
    r.sleep_efficiency = n(s.efficiencyPct); r.uh_sleep_score = n(s.sleepScore); r.uh_toss_turns = n(s.tossTurns); r.uh_temp_dev = n(s.tempDeviationC);
    r.bed_local_min = fromSix(localMinutes(s.startTime)); r.wake_local_min = localMinutes(s.endTime);
  }
  for (const v of hrv) { const r = row(v.key); if (r && v.key >= UH_CLEAN_HRV_FROM) r.sleep_hrv_ms = n(v.value.nightlyHrvMs); }
  for (const v of hr) { const r = row(v.key); if (r && v.key > SAMSUNG_RING_END) r.sleep_hr_bpm = n(v.value.restingHeartRate); }
  for (const v of rec) { const r = row(v.key); if (r && v.key > SAMSUNG_RING_END) { r.uh_recovery_index = n(v.value.recoveryIndex); r.uh_movement_index = n(v.value.movementIndex); } }
  for (const v of steps) { const r = row(v.key); if (r && r.steps == null) r.steps = n(v.value.steps); }
  for (const v of body) { const r = row(v.key); if (r) { r.weight_lb = n(v.value.weight_lb) ?? r.weight_lb ?? null; r.body_fat_pct = n(v.value.body_fat) ?? r.body_fat_pct ?? null; r.weight_delta_lb = n(v.value.deltaLb); } }

  for (const v of work) {
    const r = row(v.key); if (!r) continue; const x = v.value;
    r.commits = x.commits; r.commit_repos = x.repos;
    r[`commits_${settings.workspaceOne}`] = x.byWorkspace[settings.workspaceOne] ?? 0; r[`commits_${settings.workspaceTwo}`] = x.byWorkspace[settings.workspaceTwo] ?? 0; r.commits_personal = x.byWorkspace.personal ?? 0;
    r.first_commit_min = localMinutes(x.firstCommitAt); r.last_commit_min = x.lastCommitMinute; r.late_commits = x.lateNightCommits;
  }
  for (const v of weather) {
    const r = row(v.key); if (!r) continue; const x = v.value;
    r.temp_mean_f = x.tempMeanF; r.temp_max_f = x.tempMaxF; r.humidity = x.humidityMean; r.pressure_hpa = x.pressureMeanHpa;
    r.pressure_range_hpa = x.pressureRangeHpa; r.wet_readings = x.wetReadings; r.daylight_min = x.daylightMinutes;
  }
  for (const v of solar) {
    const r = row(v.key); if (!r) continue; const x = v.value;
    r.kp_max = x.kpMax; r.kp_mean = x.kpMean; r.bz_min = x.bzMin; r.bz_south_share = x.bzBelowShare['bz-sustained'] ?? null;
    r.wind_max = x.windMax;
    r.solar_firing_min = x.ruleFiringMinutes ? Math.max(0, ...Object.values(x.ruleFiringMinutes)) : null;
  }
  for (const v of cal) { const r = row(v.key); if (r) { r.calendar_events = v.value.events; r.calendar_min = v.value.timedMinutes; } }
  for (const v of ai) { const r = row(v.key); if (r) r.claude_weekly_pct = v.value.weeklyPctMax; }
  for (const v of printer) { const r = row(v.key); if (r) r.prints = v.value.prints; }
  for (const v of life) {
    const r = row(v.key); if (!r) continue;
    r.life_events = [...new Set(v.value.events.map(e => e.kind))].join(',') || null;
    r.life_event_severity = Math.max(0, ...v.value.events.map(e => e.severity ?? 0)) || null;
  }
  for (const s of loc.value.stops as any[]) {
    const d = s.arrivedAt ? new Date(s.arrivedAt).toLocaleDateString('en-CA', { timeZone: settings.static.timezone }) : null;
    const r = d ? row(d) : null; if (!r) continue;
    r.stops = (Number(r.stops) || 0) + 1;
    const places = new Set(String(r._places ?? '').split('|').filter(Boolean)); if (s.placeName) places.add(String(s.placeName));
    r._places = [...places].join('|'); r.places = places.size;
    if (!s.atHome && s.leftAt) r.away_min = (Number(r.away_min) || 0) + Math.round((Date.parse(s.leftAt) - Date.parse(s.arrivedAt)) / 60000);
  }
  return [...rows.values()].map(({ _places, ...r }) => r).sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export function matrixCoverage(rows: MatrixRow[]): Record<string, { n: number; first: string | null; last: string | null }> {
  const out: Record<string, { n: number; first: string | null; last: string | null }> = {};
  for (const col of Object.keys(MATRIX_COLUMNS)) {
    const have = rows.filter(r => r[col] != null && r[col] !== '');
    out[col] = { n: have.length, first: (have[0]?.date as string) ?? null, last: (have[have.length - 1]?.date as string) ?? null };
  }
  return out;
}
