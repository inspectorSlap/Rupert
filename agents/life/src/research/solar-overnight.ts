import { runThresholdEngine } from '../signals/threshold';
import { thresholdName } from '../scripts/threshold-render';
import { thresholdEvents, type ThresholdEventRecord } from '../signals/threshold-events';
import type { ThresholdRule, ThresholdState, ThresholdStateValue } from '../scripts/types';

export interface SolarReading {
  at:        Date;
  dataPoint: string;
  value:     number;
}

export interface RuleNight {
  ruleId:            string;
  name:              string;
  firingMinutes:     number;
  sustainingMinutes: number;
  fires:             number;
  stateAtStart:      ThresholdStateValue;
  stateAtEnd:        ThresholdStateValue;
}

export interface SolarNight {
  windowStart: string;
  windowEnd:   string;
  rules:       Record<string, RuleNight>;

  events:      ThresholdEventRecord[];
  readingsInWindow: Record<string, number>;
}

export const firingMinutesPath = (ruleId: string) => `solar.${ruleId}.firingMin`;

export function replaySolarNight(opts: {
  readings:              SolarReading[];
  rules:                 ThresholdRule[];
  scriptCooldownMinutes?: number;
  windowStart:           Date;
  windowEnd:             Date;

  evalTimes?:            Date[];
}): SolarNight {
  const { rules, windowStart, windowEnd } = opts;
  const startMs = windowStart.getTime();
  const endMs   = windowEnd.getTime();
  const readings = [...opts.readings].filter(r => r.at.getTime() <= endMs).sort((a, b) => a.at.getTime() - b.at.getTime());
  type Ev = { at: Date; reading?: SolarReading; evaluate: boolean };
  const events: Ev[] = opts.evalTimes
    ? [
        ...readings.map((r): Ev => ({ at: r.at, reading: r, evaluate: false })),
        ...opts.evalTimes.filter(t => t.getTime() <= endMs).map((t): Ev => ({ at: t, evaluate: true })),
      ].sort((a, b) => a.at.getTime() - b.at.getTime() || Number(a.evaluate) - Number(b.evaluate))
    : readings.map((r): Ev => ({ at: r.at, reading: r, evaluate: true }));

  const night: SolarNight = {
    windowStart: windowStart.toISOString(),
    windowEnd:   windowEnd.toISOString(),
    rules: Object.fromEntries(rules.map(r => [r.id, {
      ruleId: r.id, name: thresholdName(r), firingMinutes: 0, sustainingMinutes: 0, fires: 0,
      stateAtStart: 'armed' as ThresholdStateValue, stateAtEnd: 'armed' as ThresholdStateValue,
    }])),
    events: [],
    readingsInWindow: {},
  };

  const latest: Record<string, number> = {};
  let state: Record<string, ThresholdState> = {};
  let prevTickMs: number | null = null;
  let startCaptured = false;

  const stateOf = (id: string): ThresholdStateValue => (state[id]?.state ?? 'armed') as ThresholdStateValue;
  const credit = (fromMs: number, toMs: number) => {
    const a = Math.max(fromMs, startMs), b = Math.min(toMs, endMs);
    if (b <= a) return;
    const min = (b - a) / 60_000;
    for (const r of rules) {
      const s = stateOf(r.id);
      if (s === 'firing')     night.rules[r.id].firingMinutes     += min;
      if (s === 'sustaining') night.rules[r.id].sustainingMinutes += min;
    }
  };

  for (const ev of events) {
    const tMs = ev.at.getTime();
    if (prevTickMs !== null) credit(prevTickMs, tMs);
    prevTickMs = tMs;
    if (!startCaptured && tMs >= startMs) {
      for (const r of rules) night.rules[r.id].stateAtStart = stateOf(r.id);
      startCaptured = true;
    }
    const inWindow = tMs >= startMs && tMs <= endMs;

    if (ev.reading) {
      latest[ev.reading.dataPoint] = ev.reading.value;
      if (inWindow) night.readingsInWindow[ev.reading.dataPoint] = (night.readingsInWindow[ev.reading.dataPoint] ?? 0) + 1;
    }

    if (!ev.evaluate) continue;
    const result = { ...latest };
    const { nextState } = runThresholdEngine(result, rules, state, opts.scriptCooldownMinutes, false, ev.at);
    if (inWindow) {
      for (const e of thresholdEvents(rules, state, nextState, result, ev.at)) {
        night.events.push(e);
        if (e.kind === 'transition' && e.to === 'firing') night.rules[e.ruleId].fires++;
      }
    }
    state = nextState;
  }

  if (prevTickMs !== null) credit(prevTickMs, endMs);
  if (!startCaptured) for (const r of rules) night.rules[r.id].stateAtStart = stateOf(r.id);
  for (const r of rules) {
    night.rules[r.id].stateAtEnd = stateOf(r.id);
    night.rules[r.id].firingMinutes     = Math.round(night.rules[r.id].firingMinutes);
    night.rules[r.id].sustainingMinutes = Math.round(night.rules[r.id].sustainingMinutes);
  }
  return night;
}

export const SOLAR_ADAPTER_FIELD: Record<string, string> = {
  'noaa-kp':    'kp',
  'noaa-bz':    'bz',
  'solar-wind': 'solarWindSpeed',
};

export const SOLAR_WARMUP_MS = 12 * 60 * 60 * 1000;

export function summarizeNightFromEvents(opts: {
  transitions: (Pick<ThresholdEventRecord, 'at' | 'ruleId' | 'kind' | 'to'> & Partial<Pick<ThresholdEventRecord, 'from'>>)[];
  rules:       Pick<ThresholdRule, 'id' | 'label' | 'dataPoint'>[];
  windowStart: Date;
  windowEnd:   Date;
}): Record<string, RuleNight> {
  const startMs = opts.windowStart.getTime();
  const endMs   = opts.windowEnd.getTime();
  const out: Record<string, RuleNight> = {};
  for (const r of opts.rules) {
    const ts = opts.transitions
      .filter(t => t.kind === 'transition' && t.ruleId === r.id && Date.parse(t.at) <= endMs)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let state: ThresholdStateValue = 'armed';
    let cursor = startMs;
    const night: RuleNight = { ruleId: r.id, name: thresholdName(r), firingMinutes: 0, sustainingMinutes: 0, fires: 0, stateAtStart: 'armed', stateAtEnd: 'armed' };
    for (const t of ts) {
      const tMs = Date.parse(t.at);
      const gap = t.from != null && t.from !== state;
      if (tMs <= startMs) { state = t.to as ThresholdStateValue; continue; }
      if (cursor === startMs) night.stateAtStart = gap ? (t.from as ThresholdStateValue) : state;
      const min = (tMs - cursor) / 60_000;
      if (!gap && state === 'firing') night.firingMinutes += min;
      if (!gap && state === 'sustaining') night.sustainingMinutes += min;
      state = t.to as ThresholdStateValue;
      if (state === 'firing') night.fires++;
      cursor = tMs;
    }
    if (cursor === startMs) night.stateAtStart = state;
    const tail = (endMs - cursor) / 60_000;
    if (state === 'firing') night.firingMinutes += tail;
    if (state === 'sustaining') night.sustainingMinutes += tail;
    night.stateAtEnd = state;
    night.firingMinutes = Math.round(night.firingMinutes);
    night.sustainingMinutes = Math.round(night.sustainingMinutes);
    out[r.id] = night;
  }
  return out;
}
