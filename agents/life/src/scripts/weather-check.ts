import { settings } from '../profile/settings';
import { ScriptContext, ScriptDoc } from './types';
import { activeAlerts } from '../environment/adapters/openweather';

const SEVERE_ALERT_EVENTS = [
  'tornado warning',
  'flash flood warning',
  'severe thunderstorm warning',
  'extreme wind warning',
  'hurricane warning',
  'tropical storm warning',
  'storm surge warning',
  'blizzard warning',
  'ice storm warning',
  'snow squall warning',
  'winter storm warning',
];
export function isSevereAlert(event: unknown): boolean {
  const e = String(event ?? '').toLowerCase();
  return SEVERE_ALERT_EVENTS.some(s => e.includes(s));
}

/**
 * Other countries' services name their gravest warnings by a word: "Red Warning for Wind", "Extreme heat warning". Only a
 * warning in English that says red, extreme or severe counts. Amber, orange, watches and other languages arrive as
 * ordinary alerts. The US service uses the same words for lesser things ("Red Flag Warning"), so its alerts keep the list above.
 */
export function isSevereAbroad(a: { event?: unknown; issuer?: unknown; source?: unknown }): boolean {
  const issuer = String(a?.issuer ?? ''), e = String(a?.event ?? '');
  if (a?.source !== 'owm' || !issuer || /\bNWS\b|national weather service|^government weather service$/i.test(issuer)) return false;
  return /\b(red|extreme|severe)\b/i.test(e) && /\bwarnings?\b/i.test(e) && !/\b(yellow|amber|orange|minor|moderate|watch|advisory|cancel\w*)\b/i.test(e);
}

const RAIN_INTENSITY: Record<number, number> = {
  200: 1, 201: 2, 202: 3, 230: 1, 231: 1, 232: 2,
  300: 1, 301: 1, 302: 2, 310: 1, 311: 1, 312: 2, 313: 2, 314: 3, 321: 2,
  500: 1, 501: 2, 502: 3, 503: 4, 504: 5, 511: 2, 520: 1, 521: 2, 522: 3, 531: 2,
  600: 1, 601: 2, 602: 3, 611: 2, 612: 1, 613: 2, 615: 1, 616: 2, 620: 1, 621: 2, 622: 3,
};
export function rainIntensityOf(code: unknown): number { return typeof code === 'number' ? RAIN_INTENSITY[code] ?? 0 : 0; }

export function floodAlertTier(a: { event?: unknown; description?: unknown }): number {
  const e = String(a?.event ?? '').toLowerCase(), d = String(a?.description ?? '').toLowerCase();
  if (!/flood|hydrologic/.test(e)) return 0;
  if (/flash flood/.test(e) && /emergency/.test(e + ' ' + d)) return 5;
  if (/flash flood warning/.test(e)) return 4;
  if (/flood warning/.test(e)) return 3;
  if (/flood watch/.test(e)) return 2;
  return 1;
}

export interface WeatherResult {
  available:    boolean;
  tempF:        number | null;
  description:  string | null;
  currentPop:   number | null;
  maxPop6h:     number | null;
  currentRainMm: number | null;
  maxRainMm6h:   number | null;
  hasAlerts:    boolean;
  hasSevereAlert: boolean;
  alertSummary: string | null;
  alertScope:   string | null;
  alertDetail:  string | null;
  humidity:     number | null;
  pressureMb:   number | null;
  rainIntensity:    number | null;
  rainNowMmH:       number | null;
  rain3hMm:         number | null;
  rain6hMm:         number | null;
  floodAlertTier:   number;
  floodAlerts:      string | null;
}

export async function weatherCheckScript(ctx: ScriptContext): Promise<WeatherResult> {
  const reading = await ctx.getLatestReading('openweather');

  if (!reading) {
    return {
      available: false, tempF: null, description: null,
      currentPop: null, maxPop6h: null,
      currentRainMm: null, maxRainMm6h: null,
      hasAlerts: false, hasSevereAlert: false, alertSummary: null,
      alertScope: null, alertDetail: null,
      humidity: null, pressureMb: null,
      rainIntensity: null, rainNowMmH: null, rain3hMm: null, rain6hMm: null, floodAlertTier: 0, floodAlerts: null,
    };
  }

  const hourly: any[] = reading.metadata?.hourlyForecast?.slice(0, 2) ?? [];
  const current = hourly[0] ?? {};
  const maxPop6h = hourly.length
    ? Math.max(...hourly.map((h: any) => typeof h.precipProbability === 'number' ? h.precipProbability : 0))
    : null;

  const maxRainMm6h = hourly.length
    ? Math.max(...hourly.map((h: any) => typeof h.precipAmountMm === 'number' ? h.precipAmountMm : 0))
    : null;

  const alerts: any[] = activeAlerts(reading.metadata?.alerts ?? [], Math.floor(ctx.now.getTime() / 1000));
  const floods = alerts.map(a => ({ a, tier: floodAlertTier(a) })).filter(x => x.tier > 0).sort((x, y) => y.tier - x.tier);
  const a0 = floods[0]?.a ?? alerts[0];
  const rain = reading.metadata?.rain ?? {};

  return {
    available:    true,
    tempF:        typeof reading.value === 'number' ? reading.value : null,
    description:  reading.metadata?.description ?? current.description ?? null,
    currentPop:   typeof current.precipProbability === 'number' ? current.precipProbability : null,
    maxPop6h,
    currentRainMm: typeof current.precipAmountMm === 'number' ? current.precipAmountMm : null,
    maxRainMm6h,
    hasAlerts:    alerts.length > 0,
    hasSevereAlert: alerts.some((a: any) => isSevereAlert(a?.event) || isSevereAbroad(a)),
    alertSummary: a0?.event ?? null,
    alertScope:   a0?.scope ?? null,
    alertDetail:  a0
      ? `${a0.event}${a0.issuer ? ` (${a0.issuer})` : ''}${a0.description ? ` — ${String(a0.description).replace(/\s+/g, ' ').trim().slice(0, 160)}` : ''}`
      : null,
    humidity:     reading.metadata?.humidity ?? null,
    pressureMb:   reading.metadata?.pressure ?? null,
    rainIntensity: rain.weatherCode != null || rain.maxNext3hCode != null ? Math.max(rainIntensityOf(rain.weatherCode), rainIntensityOf(rain.maxNext3hCode)) : null,
    rainNowMmH:   typeof rain.nowMmH === 'number' ? rain.nowMmH : null,
    rain3hMm:     typeof rain.next3hMm === 'number' ? rain.next3hMm : null,
    rain6hMm:     typeof rain.next6hMm === 'number' ? rain.next6hMm : null,
    floodAlertTier: floods[0]?.tier ?? 0,
    floodAlerts:  floods.length ? floods.map(x => `${x.a.event}${x.a.end ? ` until ${new Date(x.a.end * 1000).toLocaleTimeString('en-US', { timeZone: settings.static.timezone, hour: 'numeric', minute: '2-digit' })}` : ''}${x.a.source === 'nws' ? ' (NWS, your location)' : ''}`).join('; ') : null,
  };
}

export const WEATHER_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:            'Weather Check',
  description:     'Reads OpenWeather current conditions and near-term precipitation probability.',
  ownerType:       'signal',
  functionName:    'weather-check',
  dataInputs:      ['openweather'],
  thresholds:      [],
  cooldownMinutes: 60,
  enabled:         true,
  currentState:    {},
};
