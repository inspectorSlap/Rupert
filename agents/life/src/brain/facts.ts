import { settings } from '../profile/settings';
export type FactStatus = 'present' | 'missing';

export interface LabeledFact {
  role:    string;
  value:   unknown;
  unit?:   string;
  use?:    string;
  note?:   string;
  status:  FactStatus;
  asOf?:   string;
}
export type FactSet = Record<string, LabeledFact>;

const present = (f: Omit<LabeledFact, 'status'>): LabeledFact => ({ ...f, status: 'present' });
const missing = (role: string, note: string, use?: string): LabeledFact =>
  ({ role, value: null, use, note, status: 'missing' });

export interface HealthInputs {
  dataDate:        string;
  sleep:           { score: number | null; durationMin: number | null; date: string | null;
                     deepMin: number | null; remMin: number | null; efficiencyPct: number | null } | null;
  nightlyHrvMs:    number | null;
  baseline7dMs:    number | null;
  hrvDeltaPct:     number | null;
  baseline30dMs:   number | null;
  weekVsMonthPct:  number | null;
  hrvDataDate:     string | null;
  intradaySpotMs:  number | null;
  restingHR:       number | null;
  currentHR:       number | null;
  currentHRAt:     string | null;
  steps:           number | null;
  weightLb:        number | null;
  bodyFatPct:      number | null;
}

export function buildHealthFacts(h: HealthInputs): FactSet {
  const f: FactSet = {};

  f.sleep = h.sleep && h.sleep.score != null
    ? present({ role: 'last night’s overnight sleep', value: { score: h.sleep.score, durationMin: h.sleep.durationMin, night: h.sleep.date, deep_min: h.sleep.deepMin, rem_min: h.sleep.remMin, efficiency_pct: h.sleep.efficiencyPct }, unit: 'min (stages)',
        use: 'sleep quality — judge on score + duration + ARCHITECTURE',
        note: 'Evaluate the night on ALL of: score, duration, AND stage architecture. deep < 45 min is LOW (physical recovery); REM < 60 min is LOW (cognitive/emotional recovery). A good score with thin deep or REM is still an incomplete recovery — say so specifically. A null deep_min/rem_min means the ring did not stage this night; do NOT infer stages from the score.' })
    : missing('last night’s overnight sleep', settings.ringGap, 'ALERT: no sleep data');

  const sgn = (v: number | null) => v != null ? (v >= 0 ? '+' : '') + v + '%' : 'n/a';
  const hrvNote = h.baseline7dMs != null
    ? `vs 7-day baseline ${h.baseline7dMs} ms (${h.hrvDeltaPct != null ? sgn(h.hrvDeltaPct) : 'delta n/a'})`
      + (h.baseline30dMs != null
          ? ` · the 7-day average itself is ${sgn(h.weekVsMonthPct)} vs the 30-day baseline ${h.baseline30dMs} ms — the WEEK's trend vs the month (mention only if it diverges meaningfully)`
          : '')
    : 'no baseline yet';
  f.hrv_nightly = h.nightlyHrvMs != null
    ? present({ role: 'nightly recovery HRV (overnight avg sleep HRV)', value: h.nightlyHrvMs, unit: 'ms',
        note: hrvNote,
        use: 'THE recovery / readiness signal', asOf: h.hrvDataDate ?? undefined })
    : missing('nightly recovery HRV', 'No overnight HRV yet (ring not synced, or no sleep). Recovery/readiness is UNKNOWN — say so; do NOT substitute any other HRV number.', 'recovery signal');

  f.hrv_intraday_spot = h.intradaySpotMs != null
    ? present({ role: 'intraday spot HRV (a daytime point reading)', value: h.intradaySpotMs, unit: 'ms',
        use: 'STUDY-ONLY', note: 'NOT a recovery signal and NOT comparable to the nightly baseline; never narrate it as overnight recovery.' })
    : missing('intraday spot HRV', 'no daytime spot readings', 'study-only');

  f.hr_current = h.currentHR != null
    ? present({ role: 'current heart rate (latest live reading)', value: h.currentHR, unit: 'bpm', use: 'acute state / decision signal', asOf: h.currentHRAt ?? undefined })
    : missing('current heart rate', 'no live HR reading yet', 'acute state');

  f.hr_resting = h.restingHR != null
    ? present({ role: 'resting heart rate (overnight)', value: h.restingHR, unit: 'bpm', use: 'baseline cardiovascular' })
    : missing('resting heart rate', 'no overnight resting HR yet', 'baseline');

  f.steps = h.steps != null
    ? present({ role: 'cumulative step count so far today', value: h.steps, unit: 'steps',
        note: 'A running total that grows through the day. A low count is EXPECTED early and is NOT a signal; only a genuinely low total late in the day means anything.', use: 'daily activity (late-day only)' })
    : missing('cumulative steps today', 'no step data yet', 'daily activity');

  f.body = (h.weightLb != null || h.bodyFatPct != null)
    ? present({ role: 'body composition (latest)', value: { weight_lb: h.weightLb, body_fat_pct: h.bodyFatPct }, use: 'trend only; rarely a morning signal' })
    : missing('body composition', 'no recent reading', 'trend');

  return f;
}

export interface WeatherInputs { owmMetadata: any | null; currentTempF?: number | null; }

export function buildWeatherFacts(w: WeatherInputs): FactSet {
  const f: FactSet = {};
  const m = w.owmMetadata;
  if (!m) {
    f.weather = missing('today’s weather', 'No weather reading available (poll failed or location missing). Surface that weather is unavailable — do NOT invent a forecast.', 'ALERT: no weather');
    return f;
  }
  const hourly: any[] = Array.isArray(m.hourlyForecast) ? m.hourlyForecast : [];
  const daily0: any = Array.isArray(m.dailyForecast) ? m.dailyForecast[0] : null;

  const currentTemp = typeof w.currentTempF === 'number' ? w.currentTempF
    : (typeof m.value === 'number' ? m.value : null);
  f.temp_current = currentTemp != null
    ? present({ role: 'current temperature', value: Math.round(currentTemp), unit: '°F', use: 'what it feels like NOW' })
    : missing('current temperature', 'no current reading', 'now');
  f.conditions_current = m.description
    ? present({ role: 'current sky conditions', value: m.description, use: 'now' })
    : missing('current conditions', 'no reading', 'now');
  f.temp_day_high = daily0 && typeof daily0.tempMax === 'number'
    ? present({ role: 'forecast daily HIGH', value: Math.round(daily0.tempMax), unit: '°F', use: 'the day’s peak', note: 'A momentary peak (can last minutes) — do NOT present it as the current or typical temperature.' })
    : missing('forecast daily high', 'no daily forecast', 'peak');
  f.temp_day_low = daily0 && typeof daily0.tempMin === 'number'
    ? present({ role: 'forecast daily LOW', value: Math.round(daily0.tempMin), unit: '°F', use: 'overnight/early low' })
    : missing('forecast daily low', 'no daily forecast', 'low');
  f.precip_hourly = hourly.length
    ? present({ role: 'hourly chance of rain (next hours)', unit: '%',

        value: hourly.slice(0, 6).map((h: any) => ({ when: h.timeET, chanceOfRainPct: Math.round((h.precipProbability ?? 0) * 100), sky: h.description })),
        use: 'THE ONLY chance-of-rain signal', note: 'Already a whole percent (0–100). Drive any rain statement from these hourly values.' })
    : missing('hourly precipitation', 'no hourly forecast', 'chance of rain');
  f.precip_daily_max = daily0 && typeof daily0.precipProbabilityDayMax === 'number'
    ? present({ role: 'OWM daily-max precip probability', value: daily0.precipProbabilityDayMax, unit: 'fraction 0–1',
        use: 'UNRELIABLE', note: 'OpenWeather returns 1.0 / “light rain” on clear days here — confirmed against a Fair, 0%-rain day. Do NOT use for a rain statement; the hourly values are authoritative.' })
    : missing('daily-max precip', 'no daily forecast', 'unreliable');
  f.humidity = typeof m.humidity === 'number' ? present({ role: 'current humidity', value: m.humidity, unit: '%', use: 'comfort' }) : missing('humidity', 'no reading', 'comfort');
  f.uv = daily0 && typeof daily0.uvi === 'number' ? present({ role: 'forecast UV index (day peak)', value: daily0.uvi, use: 'sun exposure' }) : missing('UV index', 'no forecast', 'sun');
  f.location = present({ role: 'weather location provenance', value: { source: m.locationSource ?? 'unknown', ageMin: m.locationAgeMin ?? null }, use: settings.locationQuestion });
  return f;
}

export function formatFacts(facts: FactSet): string {
  const lines: string[] = [];
  for (const [key, f] of Object.entries(facts)) {
    if (f.status === 'missing') {
      lines.push(`- ${key} [${f.role}]: MISSING — ${f.note ?? 'not available'}${f.use ? ` (${f.use})` : ''}`);
    } else {
      const v = typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value);
      lines.push(`- ${key} [${f.role}]: ${v}${f.unit ? ' ' + f.unit : ''}${f.use ? ` · use: ${f.use}` : ''}${f.note ? ` · NOTE: ${f.note}` : ''}`);
    }
  }
  return lines.join('\n');
}
