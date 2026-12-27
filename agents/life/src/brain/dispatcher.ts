import { settings } from '../profile/settings';
import { he } from '../profile/pronouns';
import * as logger from 'firebase-functions/logger';
import { flush } from '../platform/flush-context';
import { recordLikelyPlace } from '../location/stop-identity';
import { leadPendingQuestionWith } from '../location/place-confirm';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { createHash, randomUUID } from 'crypto';
import { lensCall as lensCallRaw, type LensRequest } from '../platform/lens-call';
import { queueBriefingItem } from '../firestore/db';
import { SignalReader } from '../signals/reader';
import { solarRulesForReasoner } from '../signals/solar-view';
import { deriveProvenance, inferSubjectKind, type SubjectKind } from './freshness';
import { type DeliverySource } from '../comms/router';
import { deliver, pushDecision } from '../comms/deliver';
import { byModel } from '../comms/made-by';
import { gatePushDelivery } from '../comms/delivery-gate';
import { evaluateItemFloor, severityRoutingFloor } from '../conformance/severity-routing-floor';
import { recordSeverityFloor } from '../conformance/severity-floor-record';
import { fmtNowET, fmtDate, fmtTime } from '../utils/date';
import { stripDoubleSourceHrv } from './hrv-source';
import { alwaysSkills, withSkills } from '../skills/always';
import {
  TickQueueItem,
  getTickConfig, getUnprocessedItems,
  markItemProcessed, markItemSkipped, settleFailedGroup, BrainCallFailed,
  saveTickLog, isExpired,
} from './queue';
import type { BrainTickOptions, BrainTickResult } from './tick';
import { activeAlerts } from '../environment/adapters/openweather';
import { isAgentAlert } from '../swarm/operator-alert';
import {
  formatLocationGroundingBlock,
  locationGroundingColumns,
  type LocationGrounding,
} from '../location/place-resolve';

function toETDated(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return `${fmtDayLabel(iso)}, ${fmtTime(iso)} ${settings.timeZoneLabel}`;
}

function fmtDayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: settings.static.timezone,
  });
}

interface LocationStop {
  placeName:    string | null;
  placeAddress: string | null;
  atHome:       boolean;

  visitStatus:  'completed' | 'in-progress';
  arrivedAt:    string;
  leftAt:       string | null;
  dwellMin:       number | null;
  fixAccuracyM:   number | null;
  candidateCount: number;
  topAlt:         { name: string; distanceM: number | null } | null;
  resolvedGrounding: LocationGrounding | null;
}

interface LocationTrip {
  departedHomeAt:  string;
  returnedHomeAt:  string | null;
  durationMin:     number | null;
  stops:           { placeName: string | null; placeAddress: string | null; arrivedAt: string; leftAt: string | null }[];
  inProgress:      boolean;
}

interface ThinSnapshot {
  now:          string;
  todayDate:    string;
  sleep:        { score: number | null; durationMin: number | null; date: string | null } | null;
  hrv:          { nightlyHrvMs: number | null; sevenDayBaselineMs: number | null; deltaPct: number | null; dataDate: string | null };
  dailyMetrics: {
    steps: number | null; restingHR: number | null; activeCalories: number | null;
    stepsSource: string | null;
    stepsAltSource: string | null;
    stepsAltValue: number | null;
    stepsDelta: number | null;
    stepsAtMs: number | null;
    stepsAltAtMs: number | null;
  } | null;
  bodyData:     { weight_lb: number | null; body_fat: number | null } | null;
  environment:  { id: string; value: number; unit: string; label: string; metadata?: Record<string, any> }[];
  location: {
    status:       'stationary' | 'in_transit';
    atHome:       boolean;
    placeName:    string | null;
    departedAt:   string | null;
    arrivedAt:    string | null;
    visitedLast24h: LocationStop[];
    tripsLast24h:   LocationTrip[];
  } | null;
}

function groupOutings(allStops: any[]): LocationTrip[] {
  const sorted = [...allStops].sort(
    (a, b) => (a.arrivedAt ?? '').localeCompare(b.arrivedAt ?? '')
  );

  const outings: LocationTrip[] = [];
  let i = 0;

  while (i < sorted.length) {
    const s = sorted[i];
    if (s.atHome && s.leftAt) {
      const departedHomeAt: string = s.leftAt;
      const outingStops: LocationTrip['stops'] = [];
      let returnedHomeAt: string | null = null;

      let j = i + 1;
      while (j < sorted.length) {
        const next = sorted[j];
        if (next.atHome && next.arrivedAt >= departedHomeAt) {
          returnedHomeAt = next.arrivedAt;
          break;
        } else if (!next.atHome) {
          outingStops.push({
            placeName:    next.placeName    ?? null,
            placeAddress: next.placeAddress ?? null,
            arrivedAt:    next.arrivedAt,
            leftAt:       next.leftAt       ?? null,
          });
        }
        j++;
      }

      const durationMin = returnedHomeAt
        ? Math.round(
            (new Date(returnedHomeAt).getTime() - new Date(departedHomeAt).getTime()) / 60_000
          )
        : null;

      outings.push({
        departedHomeAt,
        returnedHomeAt,
        durationMin,
        stops: outingStops,
        inProgress: returnedHomeAt == null,
      });

      i = returnedHomeAt != null ? j + 1 : sorted.length;
    } else {
      i++;
    }
  }

  return outings
    .sort((a, b) => b.departedHomeAt.localeCompare(a.departedHomeAt))
    .slice(0, 3);
}

function deriveStepsProvenance(
  steps: number | null,
  bySource?: Record<string, { value: number; asOf?: { toMillis?: () => number } }>,
): { stepsSource: string | null; stepsAltSource: string | null; stepsAltValue: number | null; stepsDelta: number | null; stepsAtMs: number | null; stepsAltAtMs: number | null } {
  if (steps == null) return { stepsSource: null, stepsAltSource: null, stepsAltValue: null, stepsDelta: null, stepsAtMs: null, stepsAltAtMs: null };
  const entries = Object.entries(bySource ?? {}).filter(([, v]) => v && typeof v.value === 'number');
  if (entries.length === 0) return { stepsSource: 'unattributed', stepsAltSource: null, stepsAltValue: null, stepsDelta: null, stepsAtMs: null, stepsAltAtMs: null };
  const matched = entries.slice().sort((a, b) => Math.abs(a[1].value - steps) - Math.abs(b[1].value - steps))[0];
  const matchSrc = matched[0];
  const others = entries.filter(([k]) => k !== matchSrc);
  const alt = others.length
    ? others.slice().sort((a, b) => ((b[1].asOf?.toMillis?.() ?? 0) - (a[1].asOf?.toMillis?.() ?? 0)))[0]
    : null;
  return {
    stepsSource:    matchSrc,
    stepsAltSource: alt ? alt[0] : null,
    stepsAltValue:  alt ? alt[1].value : null,
    stepsDelta:     alt ? steps - alt[1].value : null,
    stepsAtMs:      matched[1].asOf?.toMillis?.() ?? null,
    stepsAltAtMs:   alt ? (alt[1].asOf?.toMillis?.() ?? null) : null,
  };
}

function deriveWeatherGrounding(environment: ThinSnapshot['environment'] | undefined): Record<string, string> {
  const owm = (environment ?? []).find((e) => e?.id === 'openweather');
  const meta: any = owm?.metadata;
  if (!meta) return {};
  const out: Record<string, string> = {};
  const src = String(meta.locationSource ?? 'default_home');
  out['grounding.weather_location_source'] = src;
  out['cohort.weather_location_source'] = src;
  if (meta.locationAgeMin != null) out['grounding.weather_location_age_min'] = String(meta.locationAgeMin);
  const hourly: any[] = Array.isArray(meta.hourlyForecast) ? meta.hourlyForecast : [];
  const nearTerm = hourly.slice(0, 4).map((h) => Number(h?.precipProbability)).filter((n) => Number.isFinite(n));
  if (nearTerm.length) out['grounding.weather_afternoon_pop'] = String(Math.max(...nearTerm));
  const alerts: any[] = activeAlerts(Array.isArray(meta.alerts) ? meta.alerts : [], Math.floor(Date.now() / 1000));
  out['grounding.weather_zone_alert'] = alerts.length ? `area_alert:${alerts[0]?.event ?? 'unknown'}` : 'none';
  return out;
}

function deriveLocationGrounding(location: ThinSnapshot['location'] | undefined): Record<string, string> {
  const stop = location?.visitedLast24h?.[0];
  if (!stop || !stop.placeName) return {};
  if (stop.resolvedGrounding) return locationGroundingColumns(stop.resolvedGrounding);
  const out: Record<string, string> = {};
  out['grounding.location_place'] = stop.placeName;
  out['grounding.location_visit_status'] = stop.visitStatus;
  out['grounding.location_candidate_count'] = String(stop.candidateCount);
  if (stop.dwellMin != null) {
    out['grounding.location_dwell_min'] = String(stop.dwellMin);
    const bucket = stop.dwellMin <= 3 ? 'passby' : stop.dwellMin <= 15 ? 'brief' : 'visit';
    out['grounding.location_dwell_bucket'] = bucket;
    out['cohort.location_dwell_bucket'] = bucket;
  }
  if (stop.fixAccuracyM != null) out['grounding.location_fix_accuracy_m'] = String(stop.fixAccuracyM);
  if (stop.topAlt) {
    out['grounding.location_top_alt'] = stop.topAlt.name + (stop.topAlt.distanceM != null ? ` (${stop.topAlt.distanceM}m)` : '');
  }
  const cc = stop.candidateCount ?? 1;
  const identityConfidence = cc <= 1 ? 'confident' : (stop.topAlt ? 'popularity_pick' : 'ambiguous');
  out['grounding.location_identity_confidence'] = identityConfidence;
  out['cohort.location_identity_confidence'] = identityConfidence;
  return out;
}

async function assembleThinSnapshot(): Promise<ThinSnapshot> {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const safe = <T>(p: Promise<T>) => p.catch(() => null);
  const [sleepV, hrvV, stepsV, hrV, recoveryV, bodyV, weatherV, xrayV, solarV, locV] = await Promise.all([
    safe(SignalReader.current('sleep')), safe(SignalReader.current('hrv')), safe(SignalReader.current('steps')),
    safe(SignalReader.current('heart-rate')), safe(SignalReader.current('recovery')), safe(SignalReader.current('body')),
    safe(SignalReader.current('weather')), safe(SignalReader.current('xray')), safe(SignalReader.current('solar')),
    safe(SignalReader.current('location')),
  ]);
  const sleep: any = sleepV?.value ?? null;
  const bodyData = bodyV?.value ?? null;
  const dailyMetrics = (stepsV || hrV) ? {
    steps:            stepsV?.value.steps ?? null,
    stepsBySource:    stepsV?.value.stepsBySource,
    restingHeartRate: hrV?.value.restingHeartRate ?? null,
    activeCalories:   recoveryV?.value.activeCalories ?? null,
  } : null;
  const reading = (id: string, v: { value: number | null; unit: string | null; label: string | null; metadata?: Record<string, unknown> } | undefined) =>
    v ? [{ adapterId: id, value: v.value, unit: v.unit, label: v.label, ...(v.metadata ? { metadata: v.metadata } : {}) }] : [];
  const environment: any[] = [
    ...reading('openweather', weatherV?.value),
    ...reading('noaa-xray', xrayV?.value),
    ...(solarV ? [{
      adapterId: 'solar-storm-signal',
      value:     solarV.value.rules.filter(r => r.state === 'firing').length,
      unit:      'rules firing',
      label:     'Solar Storm signal (hysteresis states)',
      metadata:  { rules: solarRulesForReasoner(solarV.value.rules) },
    }] : []),
  ];
  const deviceLocation: any = locV?.value.device ?? null;
  const stops24h: any[] = (locV?.value.stops ?? [])
    .filter(s => typeof s.arrivedAt === 'string' && s.arrivedAt >= since24h.toISOString())
    .slice(0, 20);

  const { intradaySpotAvgMs: _spotsNeverReachTheProducer, hrvAvg: _hrvAvg, ...hrv } = hrvV?.value
    ?? { nightlyHrvMs: null, sevenDayBaselineMs: null, deltaPct: null, thirtyDayBaselineMs: null, weekVsMonthPct: null, dataDate: null, intradaySpotAvgMs: null, hrvAvg: null };

  const stepsForBrief = dailyMetrics?.steps ?? null;

  return {
    now:       fmtNowET(),
    todayDate: fmtDate(new Date()),

    sleep: sleep ? {
      score:       sleep.sleepScore ?? null,
      durationMin: sleep.totalDurationMinutes ?? sleep.durationMinutes ?? null,
      date:        sleep.startTime?.slice(0, 10) ?? null,
    } : null,

    hrv,

    dailyMetrics: dailyMetrics ? {
      steps:          stepsForBrief,
      restingHR:      dailyMetrics.restingHeartRate ?? null,
      activeCalories: dailyMetrics.activeCalories  ?? null,
      ...deriveStepsProvenance(stepsForBrief, (dailyMetrics as any).stepsBySource),
    } : null,

    bodyData: bodyData ? {
      weight_lb: bodyData.weight_lb ?? null,
      body_fat:  bodyData.body_fat  ?? null,
    } : null,

    environment: (environment ?? []).map((e: any) => {
      const meta = e.metadata ? { ...e.metadata } : undefined;
      if (meta) delete meta.history7d;
      if (meta?.dailyForecast) {
        meta.dailyForecast = (meta.dailyForecast as any[]).map((d: any) => ({
          dateET:  new Intl.DateTimeFormat('en-CA', { timeZone: settings.static.timezone }).format(new Date(d.dt * 1000)),
          tempMin: d.tempMin, tempMax: d.tempMax, uvi: d.uvi, humidity: d.humidity,
        }));
      }
      if (meta?.hourlyForecast) {
        const IMMINENT_WEATHER_HOURS = 3;
        const imminentCutoffMs = Date.now() + IMMINENT_WEATHER_HOURS * 3600 * 1000;
        meta.hourlyForecast = (meta.hourlyForecast as any[])
          .filter((h: any) => typeof h.dt === 'number' && h.dt * 1000 <= imminentCutoffMs)
          .map(({ dt, ...rest }: any) => ({
            timeET: new Date(dt * 1000).toLocaleString('en-US', {
              timeZone: settings.static.timezone, weekday: 'short',
              hour: 'numeric', minute: '2-digit', hour12: true,
            }),
            ...rest,
          }));
      }
      return {
        id:    e.adapterId,
        value: e.value,
        unit:  e.unit,
        label: e.label,
        ...(meta ? { metadata: meta } : {}),
      };
    }),

    location: (() => {
      const loc = deviceLocation;
      if (!loc) return null;
      const allStopsRaw: any[] = stops24h;

      const visitedLast24h: LocationStop[] = allStopsRaw
        .filter((s: any) => !s.atHome)
        .sort((a: any, b: any) => (b.arrivedAt ?? '').localeCompare(a.arrivedAt ?? ''))
        .slice(0, 3)
        .map((s: any) => {
          const arrMs = s.arrivedAt ? Date.parse(s.arrivedAt) : NaN;
          const endMs = s.leftAt ? Date.parse(s.leftAt) : Date.now();
          const dwellMin = Number.isFinite(arrMs) ? Math.max(0, Math.round((endMs - arrMs) / 60000)) : null;
          const cands: any[] = Array.isArray(s.candidates) ? s.candidates : [];
          const alt = cands.find((c) => c?.name && c.name !== s.placeName) ?? null;
          return {
            placeName:    s.placeName    ?? null,
            placeAddress: s.placeAddress ?? null,
            atHome:       false,
            visitStatus:  (s.leftAt ? 'completed' : 'in-progress') as 'completed' | 'in-progress',
            arrivedAt:    toETDated(s.arrivedAt) ?? s.arrivedAt,
            leftAt:       toETDated(s.leftAt),
            dwellMin,
            fixAccuracyM:   typeof s.fixAccuracyM === 'number' ? s.fixAccuracyM : null,
            candidateCount: cands.length,
            topAlt:         alt ? { name: alt.name, distanceM: typeof alt.distanceM === 'number' ? alt.distanceM : null } : null,
            resolvedGrounding: (s.resolvedGrounding as LocationGrounding) ?? null,
          };
        });

      const tripsLast24h: LocationTrip[] = groupOutings(allStopsRaw).map(trip => ({
        ...trip,
        departedHomeAt: toETDated(trip.departedHomeAt) ?? trip.departedHomeAt,
        returnedHomeAt: toETDated(trip.returnedHomeAt),
        stops: trip.stops.map(stop => ({
          ...stop,
          arrivedAt: toETDated(stop.arrivedAt) ?? stop.arrivedAt,
          leftAt:    toETDated(stop.leftAt),
        })),
      })) as LocationTrip[];

      const inTransit = loc.status === 'in_transit';
      return {
        status:     inTransit ? 'in_transit' : 'stationary',
        atHome:     loc.atHome    ?? false,
        placeName:  loc.placeName ?? null,
        departedAt: inTransit ? toETDated(loc.departedAt ?? null) : null,
        arrivedAt:  !inTransit ? toETDated(loc.arrivedAt ?? null) : null,
        visitedLast24h,
        tripsLast24h,
      } as ThinSnapshot['location'];
    })(),
  };
}

export const REPORT_TOOL = {
  name: 'report_insights',
  description: `Report insights for ${settings.operatorName} based on the queue item and life snapshot.`,
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      insights: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title:     { type: 'string', description: '5–10 words' },
            message:   { type: 'string', description: 'The insight. Specific and personal — use real numbers.' },
            priority:  { type: 'number', description: '1=push urgent, 2=push important, 3=brief, 4–5=log' },
            category:  { type: 'string', enum: ['health', 'environment', 'goal', 'habit', 'general', 'schedule'] },
            channel:   { type: 'string', enum: ['push', 'brief', 'log'] },
            reasoning: { type: 'string', description: `Why this matters to ${settings.operatorName} right now.` },
          },
          required: ['title', 'message', 'priority', 'category', 'channel', 'reasoning'],
        },
      },
    },
    required: ['insights'],
  },
};

export const REPORT_TOOL_WITH_PLACE = {
  ...REPORT_TOOL,
  input_schema: {
    ...REPORT_TOOL.input_schema,
    properties: {
      ...REPORT_TOOL.input_schema.properties,
      place_identification: {
        type: 'object', additionalProperties: false,
        description: `Where ${settings.operatorName} most likely was. name: copied EXACTLY from the LOCATION GROUNDING candidates or corpus match, or "unknown". confidence: 0–1.`,
        properties: { name: { type: 'string' }, confidence: { type: 'number' }, reasoning: { type: 'string' } },
        required: ['name', 'confidence', 'reasoning'],
      },
    },
    required: [...REPORT_TOOL.input_schema.required, 'place_identification'],
  },
};

export function itemReportTool(item: TickQueueItem) {
  return locationStopGrounding(item) ? REPORT_TOOL_WITH_PLACE : REPORT_TOOL;
}

export function allowedPlaceNames(g: LocationGrounding): string[] {
  return [...(g.candidates ?? []).map(c => c.name), g.corpusMatch?.name, g.temporalRoutine?.label, g.guessedName]
    .filter((x): x is string => !!x && x !== 'unknown');
}

export function acceptedIdentification(pid: any, g: LocationGrounding): { name: string; confidence: number; reasoning: string } | null {
  const name = String(pid?.name ?? '').trim();
  if (!name || name.toLowerCase() === 'unknown') return null;
  const match = allowedPlaceNames(g).find(n => n.toLowerCase() === name.toLowerCase());
  if (!match) return null;
  const c = Number(pid?.confidence);
  return { name: match, confidence: Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : 0.5, reasoning: String(pid?.reasoning ?? '').slice(0, 500) };
}

const STEPS_RULE_DEFAULT = `- STEPS are a cumulative daily total OWNED by the Daily Metrics pace signal — which is wake-anchored and already accounts for how far into ${settings.operatorName}'s waking day it is. A low count is EXPECTED and is NOT a "tracking issue", a data problem, or a health concern. NEVER assess, flag, or comment on the step count in the brief — step pace is the signal's job, and a genuine pace concern reaches ${settings.operatorName} as its own item. Mention steps only if the day's total is genuinely, notably HIGH.`;
const STEPS_RULE_DAY_REPORT = `- STEPS: this item IS the Daily Metrics signal's own once-a-day END-OF-DAY step report — reporting the day's final step total against the goal is the whole job, so DO report it (one calm insight, usually brief/log). Name the day it covers (weekday + date from the payload's sessionDate) so it can't be mistaken for another day's report. State only numbers present in the payload; do NOT characterize it against history ("one of the lighter days on record") unless that history is in the data.`;
function isStepDayReport(item: TickQueueItem): boolean {
  return (item.payload as any)?.dataPoint === 'dayWrapReached';
}

const GROUNDING_RULE = groundingRule(STEPS_RULE_DEFAULT);
function groundingRule(stepsRule: string): string { return `

GROUNDING — non-negotiable:
- Report ONLY facts explicitly present in the snapshot and item payloads. NEVER invent, estimate, or infer weather, temperatures, heat/weather advisories, forecasts, air quality, or ANY value not literally in the data provided.
- If a data domain has no reading in the snapshot (e.g. no weather/openweather entry in \`environment\`), do NOT mention it and do NOT fabricate it — omit it silently.
${stepsRule}
- HRV: use ONLY the nightly recovery reading (nightlyHrvMs vs the 7-day baseline). If nightlyHrvMs is null, the overnight reading has not arrived yet — say nothing about HRV; NEVER substitute any other HRV-like number.
- Chance of rain comes ONLY from the hourly forecast (weatherHourly4). Treat rain as imminent or umbrella-worthy ONLY when a slot has BOTH a high precipProbability AND a non-trivial precipAmountMm (forecast volume in mm) — a high probability with ~0 mm is over-forecast/drizzle-noise (OpenWeather routinely reports pop 0.8–1.0 on days that stay dry) and must NOT be narrated as "rain" or an umbrella alert. There is no daily rain signal; NEVER narrate "rain today" from the daily forecast.
- WEATHER ALERTS (an \`alerts\` array on the openweather \`environment\` entry, and alertScope/alertDetail on a fired weather item) are GOVERNMENT (NWS) products issued for an AREA — a county or forecast zone that CONTAINS ${settings.operatorName}'s location — NOT a forecast for ${settings.possessivePronoun} exact address; each alert's \`scope\` field says so. Describe an alert with its REAL scope drawn from its event + description (e.g. "NWS has a flood warning for minor river flooding on ${settings.weatherScopeExample}"). Do NOT personalize an area/river/watch/advisory product as though it applies to ${settings.possessivePronoun} spot ("a Flood Warning is active in your area", "expect wet roads"), and do NOT append it to a rain alert. Give an alert an act-now tone ONLY if it is a SEVERE, IMMINENT, point-relevant warning (e.g. a Flash Flood or Tornado Warning for the immediate area).
- Surfacing fewer insights than items — or an empty insights array — is CORRECT and expected when items are routine or the data does not warrant an insight. Never manufacture an insight to fill a slot.`; }

const ROUTING_NOTE = `
Route by URGENCY, not by the time of day: send a \`push\` ONLY for something genuinely urgent and act-on-now; otherwise use \`brief\` (worth seeing at the next check) or \`log\`. There is no time-of-day rule — do not withhold or downgrade a genuinely urgent alert because of the hour, and do not push a non-urgent item just because it is daytime.`;

function locationStopGrounding(item: TickQueueItem): LocationGrounding | null {
  const p = item.payload as any;
  return p?.kind === 'location-stop' && p?.resolvedGrounding ? (p.resolvedGrounding as LocationGrounding) : null;
}

function buildItemSystemPrompt(item: TickQueueItem, snapshot: ThinSnapshot): string {
  const locRg = locationStopGrounding(item);
  if (locRg) {
    return `You are Rupert, ${settings.operatorName}'s personal intelligence agent.

A location stop just closed and needs identification. Using the LOCATION GROUNDING below, work out where ${settings.operatorName} actually was and — ONLY if it is genuinely worth surfacing — report ONE insight naming the place and what ${he('was')} likely doing there. Reason over the confirmed-corpus match, the candidate distances, and the preference prior; do NOT default to the most-prominent Google pin when a nearer or corpus-confirmed place fits better. If the identity is genuinely ambiguous, say so rather than assert a confident name. If the stop is routine and nothing is notable, return an empty insights array.
ALWAYS fill place_identification — even when insights is empty: your best single answer for where ${he('was')}, with its name copied EXACTLY from the candidates / corpus match below (or "unknown"), and an honest confidence. This becomes the stop's likely place and the lead choice when ${he('is')} asked.
${ROUTING_NOTE}${GROUNDING_RULE}

${formatLocationGroundingBlock(locRg)}`;
  }

  const severityNote = item.severity === 'critical'
    ? 'This is a CRITICAL item — push immediately regardless of time.'
    : item.severity === 'warning'
    ? 'This is a WARNING — lean toward push or brief.'
    : 'This is an INFO item — lean toward brief or log unless genuinely notable.';

  const activeThresholds = (item.payload as any)?.activeThresholds as string | undefined;
  const thresholdNote = activeThresholds
    ? `\n\nThis item FIRED from an operator-configured threshold — it has already crossed the threshold below. Reason ONLY against these exact configured fire values; do NOT apply any textbook/standard level (e.g. "storms need Bz ≤ -10"). If it fired, it is by definition notable per the operator's own rule.\n${activeThresholds}\n`
    : '';

  return `You are Rupert, ${settings.operatorName}'s personal intelligence agent.

A ${item.severity} ${item.category} item needs your attention: "${item.summary}"

${severityNote}
${ROUTING_NOTE}${thresholdNote}

If this item genuinely warrants surfacing, report ONE focused insight directly about it — specific, referencing actual numbers from the payload. If it is routine and not notable, return an empty insights array; do not manufacture an insight or pad with generic observations.${isStepDayReport(item) ? groundingRule(STEPS_RULE_DAY_REPORT) : GROUNDING_RULE}`;
}

function buildManualSystemPrompt(snapshot: ThinSnapshot): string {
  return `You are Rupert, ${settings.operatorName}'s personal intelligence agent.

${settings.operatorName} has requested a status check. Review ${settings.possessivePronoun} current life snapshot and report 1–3 things genuinely worth knowing right now. If nothing is notable, report one brief log-level summary. Do not manufacture concern.
${ROUTING_NOTE}
If — and only if — the snapshot's \`environment\` array contains an openweather reading with hourlyForecast/dailyForecast, you may use that forecast for predictive observations. If there is no openweather entry, do not reference weather at all.${GROUNDING_RULE}`;
}

function isSleepItem(item: { payload?: any }): boolean {
  const fr = item?.payload?.fullResult;
  return !!fr && typeof fr === 'object' && 'sleepScore' in fr;
}

function sleepSubstrate(fr: any): Record<string, string> {
  return {
    'sleep.completeness_ok':      String(!!fr.completenessOk),
    'sleep.session_end_iso':      fr.sessionEndIso ?? 'none',
    'sleep.session_duration_min': fr.sessionDurationMin != null ? String(fr.sessionDurationMin) : 'none',
    'sleep.awake_fraction':       fr.awakeFraction      != null ? String(fr.awakeFraction)      : 'none',
  };
}

interface DispatchResult {
  insightIds:  string[];
  tokenCount:  number;
}

const lensCall = async (surfaceId: string, req: LensRequest) => {
  try {
    return await lensCallRaw(surfaceId, { ...req, callSiteDepth: 1 });
  } catch (err) {
    throw new BrainCallFailed(err);
  }
};

async function dispatchItem(
  item: TickQueueItem & { id: string },
  snapshot: ThinSnapshot,
): Promise<DispatchResult> {
  const userMsg = JSON.stringify({
    item: {
      summary:  item.summary,
      category: item.category,
      severity: item.severity,
      payload:  stripDoubleSourceHrv(item.payload),
    },
    snapshot,
  });
  const systemPrompt = withSkills(buildItemSystemPrompt(item, snapshot), await alwaysSkills());
  const activeThresholds = (item.payload as any)?.activeThresholds as string | undefined;

  const lensResult = await lensCall('life.brain-tick-item-v1', {
    intent:        'life-brain-tick-item',
    system:        systemPrompt,
    user:          userMsg,
    tools:         [itemReportTool(item)],
    toolChoice:    { type: 'any' },
    model:         'claude-sonnet-5-5',
    maxTokens:     512,
    correlationId: `brain-item-${item.id}-${randomUUID()}`,
    substrate: {
      'prompt_versions.brain_tick_item': createHash('sha1').update(systemPrompt).digest('hex'),
      'prompt.injected_date':            new Date().toLocaleDateString('en-CA', { timeZone: settings.static.timezone }),
      'prompt.time_of_day':              snapshot.now,
      'brain_tick.category':             item.category,
      'swarm.trigger_kind':              'event',
      'firestore_versions.queue_items':  `item:${createHash('sha1').update(item.id).digest('hex').slice(0, 8)}`,
      ...(activeThresholds ? { 'signal.active_thresholds': activeThresholds.slice(0, 500) } : {}),
      ...(isSleepItem(item) ? sleepSubstrate((item.payload as any).fullResult) : {}),
      ...((item.category === 'health' && snapshot.hrv.nightlyHrvMs != null) ? {
        'grounding.hrv_source':      'ultrahuman_avg_sleep_hrv',
        'grounding.hrv_metric_type': 'nightly_sleep_hrv',
        'grounding.hrv_value_ms':    String(snapshot.hrv.nightlyHrvMs),
        'cohort.hrv_source':         'ultrahuman_avg_sleep_hrv',
        ...(snapshot.hrv.sevenDayBaselineMs != null ? { 'grounding.hrv_baseline_ms': String(snapshot.hrv.sevenDayBaselineMs) } : {}),
        ...(snapshot.hrv.dataDate ? { 'grounding.hrv_data_date': snapshot.hrv.dataDate } : {}),
      } : {}),
      ...((item.category === 'health' && snapshot.dailyMetrics?.steps != null) ? {
        'grounding.steps_value':  String(snapshot.dailyMetrics.steps),
        'grounding.steps_source': snapshot.dailyMetrics.stepsSource ?? 'unattributed',
        'cohort.steps_source':    snapshot.dailyMetrics.stepsSource ?? 'unattributed',
        ...(snapshot.dailyMetrics.stepsAtMs != null ? { 'grounding.steps_age_min': String(Math.max(0, Math.round((Date.now() - snapshot.dailyMetrics.stepsAtMs) / 60000))) } : {}),
        ...(snapshot.dailyMetrics.stepsAltSource ? {
          'grounding.steps_alt_source': snapshot.dailyMetrics.stepsAltSource,
          'grounding.steps_alt_value':  String(snapshot.dailyMetrics.stepsAltValue),
          'grounding.steps_delta':      String(snapshot.dailyMetrics.stepsDelta),
          ...(snapshot.dailyMetrics.stepsAltAtMs != null ? { 'grounding.steps_alt_age_min': String(Math.max(0, Math.round((Date.now() - snapshot.dailyMetrics.stepsAltAtMs) / 60000))) } : {}),
        } : {}),
      } : {}),
      ...(item.category === 'environment' ? deriveWeatherGrounding(snapshot.environment) : {}),
      ...(locationStopGrounding(item)
        ? locationGroundingColumns(locationStopGrounding(item)!)
        : deriveLocationGrounding(snapshot.location)),
    },
  });
  const response = {
    content: lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage: lensResult.usage,
  };

  const toolUse = response.content.find(b => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    logger.warn('dispatcher: no tool_use for item', { itemId: item.id });
    return { insightIds: [], tokenCount: response.usage?.output_tokens ?? 0 };
  }

  const { insights = [] } = toolUse.input as { insights: any[] };
  const tokenCount = (response.usage?.input_tokens ?? 0) + (response.usage?.output_tokens ?? 0);

  const locG = locationStopGrounding(item);
  const stopId = (item.payload as any)?.stopId as string | undefined;
  if (locG && stopId) {
    const pid = acceptedIdentification((toolUse.input as any).place_identification, locG);
    if (pid && !flush.suppress('recordLikelyPlace', { stopId, ...pid })) {
      await recordLikelyPlace(stopId, { ...pid, correlationId: lensResult.correlationId })
        .catch((e: any) => logger.warn('dispatcher: likely-place record failed', { stopId, err: e?.message }));
      await leadPendingQuestionWith(stopId, pid.name).catch(() => false);
    } else if (!pid) {
      logger.info('dispatcher: no accepted place identification', { stopId, raw: (toolUse.input as any).place_identification?.name ?? null });
    }
  }

  const floor = evaluateItemFloor({ severity: item.severity, payload: item.payload }, insights);
  let clampedCritical = false;
  if (floor.verdict === 'violation') {
    logger.warn('dispatcher: severity-routing floor VIOLATION', {
      itemId: item.id, severity: item.severity, fired: floor.fired, reason: floor.worst?.reason,
    });
    for (const ins of insights as Array<{ priority?: number; channel?: string }>) {
      const r = severityRoutingFloor(item.severity, floor.fired, { priority: Number(ins.priority), channel: String(ins.channel) });
      if (!r.ok && r.severity === 'critical') {
        logger.warn('dispatcher: clamping CRITICAL insight to push floor', {
          itemId: item.id, from: { priority: ins.priority, channel: ins.channel }, to: r.clamp,
        });
        ins.priority = r.clamp.priority;
        ins.channel  = r.clamp.channel;
        clampedCritical = true;
      }
    }
  }
  void recordSeverityFloor({
    surfaceId: 'life.brain-tick-item-v1', itemId: item.id, correlationId: `brain-item-${item.id}`,
    severity: item.severity, verdict: floor, clampedCritical,
  });

  const wakeTriggered = !!(item.payload as any)?.wakeTriggered;
  if (wakeTriggered) {
    for (const ins of insights as Array<{ channel?: string }>) ins.channel = 'log';
  } else if (isSleepItem(item)) {
    for (const ins of insights as Array<{ priority?: number; channel?: string }>) {
      if (ins.channel !== 'brief') {
        logger.info('dispatcher: sleep ceiling — routing insight to brief', { itemId: item.id, from: ins.channel });
        ins.channel  = 'brief';
        ins.priority = Math.max(Number(ins.priority) || 3, 3);
      }
    }
  }

  const feedIds = await routeInsights(insights, item.source.type, {
    surface:     'life.brain-tick-item-v1',
    severity:    item.severity,
    fired:       floor.fired,
    absorb:      wakeTriggered,
    pushCeiling: !wakeTriggered && isSleepItem(item),
    subjectHint: isSleepItem(item) ? 'sleep' : undefined,
    agentAlert:  isAgentAlert(item),
    source: {
      trigger:      item.source.type,
      signalIds:    (item.payload as any)?.signalId ? [(item.payload as any).signalId] : [],
      queueItemIds: item.id ? [item.id] : [],
    },
  });
  return { insightIds: feedIds, tokenCount };
}

async function dispatchBatch(
  items: (TickQueueItem & { id: string })[],
  snapshot: ThinSnapshot,
): Promise<DispatchResult> {
  const batchKey = items[0]?.batchKey ?? 'batch';
  const systemPrompt = withSkills(`You are Rupert, ${settings.operatorName}'s personal intelligence agent.

Multiple related items are ready for review (batch: ${batchKey}). Report an insight ONLY for items that genuinely warrant surfacing, ordered by importance — be specific and personal with real numbers. Returning fewer insights than items, or an empty insights array when nothing is notable, is correct and expected; do NOT produce one insight per item by default.
${ROUTING_NOTE}${GROUNDING_RULE}`, await alwaysSkills());

  const userMsg = JSON.stringify({
    items: items.map(i => ({
      id:       i.id,
      summary:  i.summary,
      category: i.category,
      severity: i.severity,
      payload:  stripDoubleSourceHrv(i.payload),
    })),
    snapshot,
  });

  const batchCall: LensRequest = {
    intent:        'life-brain-tick-batch',
    system:        systemPrompt,
    user:          userMsg,
    tools:         [REPORT_TOOL],
    toolChoice:    { type: 'any' },
    model:         'claude-sonnet-5-5',
    maxTokens:     1024,
    correlationId: `brain-batch-${batchKey}-${randomUUID()}`,
    substrate: {
      'prompt_versions.brain_tick_batch': createHash('sha1').update(systemPrompt).digest('hex'),
      'prompt.injected_date':             new Date().toLocaleDateString('en-CA', { timeZone: settings.static.timezone }),
      'prompt.time_of_day':               snapshot.now,
      'brain_tick.batch_key':             batchKey,
      'brain_tick.batch_size':            items.length,
      'swarm.trigger_kind':               'event',
      'firestore_versions.queue_items':   `batch:${createHash('sha1').update(items.map(i => i.id).sort().join('\n')).digest('hex').slice(0, 8)}`,
    },
  };
  let lensResult = await lensCall('life.brain-tick-batch-v1', batchCall);
  let toolUse = lensResult.content.find(b => b.type === 'tool_use');

  const malformed = (tu: typeof toolUse): boolean =>
    !tu || tu.type !== 'tool_use' || !Array.isArray((tu.input as { insights?: unknown[] })?.insights);
  if (malformed(toolUse)) {
    logger.warn('dispatcher: malformed report_insights on batch — retrying once', { batchKey, count: items.length });
    lensResult = await lensCall('life.brain-tick-batch-v1', {
      ...batchCall,
      system:        `${systemPrompt}\n\nCRITICAL: call report_insights with a populated \`insights\` array. If ANY batched item is genuinely notable — a health anomaly, a geomagnetic Kp spike, an urgent work item — you MUST surface it. Only when nothing warrants surfacing, return {"insights": []} explicitly. Never an empty tool call.`,
      correlationId: `${batchCall.correlationId}-retry`,
    });
    toolUse = lensResult.content.find(b => b.type === 'tool_use');
  }

  const response = {
    content: lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage: lensResult.usage,
  };
  if (!toolUse || toolUse.type !== 'tool_use') {
    logger.warn('dispatcher: no tool_use for batch (after retry)', { batchKey, count: items.length });
    return { insightIds: [], tokenCount: 0 };
  }

  const { insights = [] } = toolUse.input as { insights: any[] };
  const tokenCount = (response.usage?.input_tokens ?? 0) + (response.usage?.output_tokens ?? 0);

  const isWakeBatch = batchKey.startsWith('wake:');

  const SEV_RANK: Record<string, number> = { critical: 3, warning: 2, info: 1 };
  const batchFired    = items.some(it => !!(it.payload as Record<string, unknown> | undefined)?.activeThresholds);
  const batchSeverity = (items.map(it => it.severity).filter(Boolean)
    .sort((a, b) => (SEV_RANK[String(b)] ?? 0) - (SEV_RANK[String(a)] ?? 0))[0] ?? undefined) as
    'critical' | 'warning' | 'info' | undefined;

  const feedIds = await routeInsights(insights, batchKey, {
    surface:     'life.brain-tick-batch-v1',
    severity:    batchSeverity,
    fired:       batchFired,
    absorb:      isWakeBatch,
    subjectHint: isWakeBatch ? 'sleep' : undefined,
    agentAlert:  items.length > 0 && items.every(isAgentAlert),
    source: {
      trigger:      batchKey,
      signalIds:    items.map(i => (i.payload as any)?.signalId).filter((x): x is string => !!x),
      queueItemIds: items.map(i => i.id),
    },
  });
  return { insightIds: feedIds, tokenCount };
}

async function dispatchManual(snapshot: ThinSnapshot): Promise<DispatchResult> {
  const userMsg = JSON.stringify({ snapshot });
  const systemPrompt = withSkills(buildManualSystemPrompt(snapshot), await alwaysSkills());

  const lensResult = await lensCall('life.brain-tick-manual-v1', {
    intent:        'life-brain-tick-manual',
    system:        systemPrompt,
    user:          userMsg,
    tools:         [REPORT_TOOL],
    toolChoice:    { type: 'any' },
    model:         'claude-sonnet-5-5',
    maxTokens:     768,
    correlationId: `brain-manual-${randomUUID()}`,
    substrate: {
      'prompt_versions.brain_tick_manual': createHash('sha1').update(systemPrompt).digest('hex'),
      'prompt.injected_date':              new Date().toLocaleDateString('en-CA', { timeZone: settings.static.timezone }),
      'snapshot.health_present':           !!(snapshot as any).hrv || !!(snapshot as any).sleep,
      'snapshot.environment_present':      !!(snapshot as any).environment,
      'swarm.trigger_kind':                'manual',
    },
  });
  const response = {
    content: lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage: lensResult.usage,
  };

  const toolUse = response.content.find(b => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    logger.warn('dispatcher: no tool_use for manual tick');
    return { insightIds: [], tokenCount: 0 };
  }

  const { insights = [] } = toolUse.input as { insights: any[] };
  const tokenCount = (response.usage?.input_tokens ?? 0) + (response.usage?.output_tokens ?? 0);

  const feedIds = await routeInsights(insights, 'manual', {
    surface: 'life.brain-tick-manual-v1',
    source: { trigger: 'manual', signalIds: [], queueItemIds: [] },
  });
  return { insightIds: feedIds, tokenCount };
}

async function routeInsights(
  insights: any[],
  trigger: string,
  opts: {

    surface:      string;
    severity?:    'critical' | 'warning' | 'info';
    fired?:       boolean;
    absorb?:      boolean;
    pushCeiling?: boolean;
    subjectHint?: SubjectKind;
    source?:      DeliverySource;

    agentAlert?:  boolean;
  },
): Promise<string[]> {
  const { severity, fired, absorb, pushCeiling, subjectHint, source } = opts;
  if (absorb) return [];

  const cfg = await getTickConfig();
  const feedIds: string[] = [];
  const briefItems: { message: string; category: string; reasoning: string }[] = [];
  const trace = { trigger: source?.trigger ?? trigger, signalIds: source?.signalIds ?? [], queueItemIds: source?.queueItemIds ?? [] };

  for (const insight of insights) {
    const llmChannel = insight.channel === 'push' ? 'push' : (insight.channel === 'log' ? 'log' : 'brief');
    const pushText   = `${insight.title}: ${insight.message}`;
    const priority = llmChannel === 'push'
      ? Math.min(Number(insight.priority) || 3, 2)
      : (Number(insight.priority) || 3);

    const base = pushDecision({ source: 'brain-tick', severity, fired, priority, suppressPush: !!pushCeiling });

    let suppressPush = !!pushCeiling;
    let gateSuppressed = false;
    if (base.push && priority > 1) {
      const gate = await gatePushDelivery(pushText, cfg.deliveryCooldownMinutes);
      if (!gate.deliver) {
        logger.info('dispatcher: delivery-gate suppressed re-announcement — feed-only + brief', {
          subject: gate.subject, title: insight.title, cooldownMin: cfg.deliveryCooldownMinutes,
        });
        suppressPush = true;
        gateSuppressed = true;
      }
    }

    const res = await deliver({
      madeBy:   byModel(opts.surface),
      source:   'brain-tick',
      title:    insight.title,
      body:     insight.message,
      category: opts.agentAlert ? 'system' : insight.category,
      severity,
      fired,
      priority,
      suppressPush,
      trace,
    });
    feedIds.push(res.feedId);
    logger.info('dispatcher: insight delivered', {
      title: insight.title, priority, llmChannel, severity, fired, pushed: res.pushed, reason: res.reason,
    });

    const decidedPush = !suppressPush && base.push;
    if (!decidedPush && (llmChannel === 'brief' || pushCeiling || gateSuppressed)) {
      briefItems.push({ message: insight.message, category: insight.category, reasoning: insight.reasoning });
    }
  }

  const needsSleepSubject = subjectHint === 'sleep' || briefItems.some(i => inferSubjectKind(i.category) === 'sleep');
  const sleepDate = needsSleepSubject ? await SignalReader.latestEndedSleepDate() : null;
  const provCtx = { sleep: sleepDate ? { sessionDate: sleepDate } : null, nowIso: new Date().toISOString() };

  await Promise.allSettled(
    briefItems.map(item => queueBriefingItem({ ...item, provenance: deriveProvenance(item.category, provCtx) })),
  );
  return feedIds;
}

export async function runTickDispatch(options: BrainTickOptions): Promise<BrainTickResult> {
  const { trigger = 'manual', force = false } = options;
  const startMs = Date.now();

  const config = await getTickConfig();

  const allItems = await getUnprocessedItems();

  const expired = allItems.filter(isExpired);
  const active  = allItems.filter(i => !isExpired(i));

  expired.forEach(i => markItemSkipped(i.id!, 'expired').catch(() => {}));

  if (active.length === 0 && !force) {
    const tickId = await saveTickLog({
      triggerType:     'scheduled',
      triggerReason:   trigger,
      itemsConsidered: allItems.length,
      itemsProcessed:  0,
      itemsDeferred:   0,
      itemsExpired:    expired.length,
      brainCallCount:  0,
      durationMs:      Date.now() - startMs,
      groupings:       [],
    });
    logger.info('dispatcher: queue empty, tick logged', { tickId });
    return { skipped: true, reason: 'queue_empty', durationMs: Date.now() - startMs, tickId };
  }

  const snapshot = await assembleThinSnapshot();

  const toProcess = active.slice(0, config.maxItemsPerTick);

  if (toProcess.length === 0 && force) {
    const result  = await dispatchManual(snapshot);
    const durationMs = Date.now() - startMs;
    const tickId  = await saveTickLog({
      triggerType:     'manual',
      triggerReason:   trigger,
      itemsConsidered: allItems.length,
      itemsProcessed:  0,
      itemsDeferred:   0,
      itemsExpired:    expired.length,
      brainCallCount:  result.insightIds.length > 0 ? 1 : 0,
      totalTokens:     result.tokenCount,
      durationMs,
      groupings: result.insightIds.length > 0 ? [{
        batchKey:     null,
        queueItemIds: [],
        insightIds:   result.insightIds,
      }] : [],
    });
    return { insights: result.insightIds.length, durationMs, tickId };
  }

  const groups = new Map<string, (TickQueueItem & { id: string })[]>();
  for (const item of toProcess) {
    const key = item.batchKey ?? `solo:${item.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }

  const groupEntries = [...groups.entries()].slice(0, config.maxBrainCallsPerTick);
  const groupings:   { batchKey: string | null; queueItemIds: string[]; insightIds: string[] }[] = [];
  let   totalTokens = 0;
  let   brainCalls  = 0;
  let   processed   = 0;
  let   retrying    = 0;

  for (const [key, items] of groupEntries) {
    try {
      const result  = items.length === 1 && !items[0].batchKey
        ? await dispatchItem(items[0], snapshot)
        : await dispatchBatch(items, snapshot);

      brainCalls++;
      totalTokens += result.tokenCount;
      processed   += items.length;

      groupings.push({
        batchKey:     key.startsWith('solo:') ? null : key,
        queueItemIds: items.map(i => i.id!),
        insightIds:   result.insightIds,
      });

      const insightId = result.insightIds[0] ?? '';
      await Promise.allSettled(items.map(i => markItemProcessed(i.id!, insightId)));

    } catch (err: any) {
      const settled = await settleFailedGroup(items.map(i => i.id!), err);
      if (settled === 'retry') retrying += items.length;
      logger.error('dispatcher: group failed', { key, settled, err: err?.message });
    }
  }

  const durationMs = Date.now() - startMs;
  const tickId = await saveTickLog({
    triggerType:     force ? 'manual' : 'scheduled',
    triggerReason:   trigger,
    itemsConsidered: allItems.length,
    itemsProcessed:  processed,
    itemsDeferred:   retrying,
    itemsExpired:    expired.length,
    brainCallCount:  brainCalls,
    totalTokens,
    durationMs,
    groupings,
  });

  logger.info('dispatcher: tick complete', { tickId, processed, retrying, brainCalls, totalTokens, durationMs });
  if (retrying && !processed) return { skipped: true, reason: 'brain_call_failed', durationMs, tickId };
  return { insights: processed, durationMs, tickId };
}

export async function flushProbeDispatch(
  kind: 'item' | 'batch' | 'manual',

  mutate?: (s: ThinSnapshot) => ThinSnapshot | Promise<ThinSnapshot>,
): Promise<{ snapshot: ThinSnapshot; items: string[]; result: DispatchResult }> {
  if (!flush.active()) throw new Error('flushProbeDispatch runs only inside flush.run');
  const live = await assembleThinSnapshot();
  const snapshot = mutate ? await mutate(live) : live;
  if (kind === 'manual') return { snapshot, items: [], result: await dispatchManual(snapshot) };
  const snap = await db.collection(COL.tick_queue).orderBy('createdAt', 'desc').limit(30).get();
  const recent = snap.docs.map(x => ({ id: x.id, ...(x.data() as any) })) as (TickQueueItem & { id: string })[];
  if (kind === 'item') {
    const item = recent.find(i => i.source?.type === 'signal_anomaly') ?? recent[0];
    if (!item) throw new Error('no tick_queue items to replay');
    return { snapshot, items: [item.summary], result: await dispatchItem(item, snapshot) };
  }
  const keyed = recent.filter(i => i.batchKey);
  const batch = keyed.length >= 2 ? keyed.filter(i => i.batchKey === keyed[0].batchKey).slice(0, 4) : recent.slice(0, 3).map(i => ({ ...i, batchKey: 'flush-batch' }));
  return { snapshot, items: batch.map(i => i.summary), result: await dispatchBatch(batch, snapshot) };
}
