import { admin } from '../firestore/admin';

export interface ScriptContext {
  now:                      Date;
  config:                   Record<string, any>;  // script-level config values, editable in settings
  getLatestReading:         (adapterId: string) => Promise<Record<string, any> | null>;
  getRecentReadings:        (adapterId: string, minutes: number) => Promise<Record<string, any>[]>;
  getLatestBodyReadings:    (limit: number) => Promise<Record<string, any>[]>;
  getLatestSleepSession:    () => Promise<any | null>;
  getRecentSleepSessions:   (days: number) => Promise<any[]>;
  getLatestDailyMetrics:    () => Promise<any | null>;
  getRecentDailyMetrics:    (days: number) => Promise<any[]>;
  getRecentHrvAverages:     (days: number) => Promise<{ sessionDate: string; avgRmssd: number }[]>;
  getLastResult:            () => Record<string, any> | null;
}

export type ScriptFn = (ctx: ScriptContext) => Promise<Record<string, any>>;

export type ThresholdOp       = '<' | '>' | '<=' | '>=' | '==' | '!=';
export type ThresholdSeverity = 'info' | 'warning' | 'critical';

export interface ThresholdRule {
  id:              string;             // stable ID for state tracking
  label:           string;             // the rule's NAME, e.g. "Sustained southward Bz" — put NO threshold numbers here; values live in fireValue/clearValue (never emitted to Rupert: see threshold-render.ts thresholdName)
  dataPoint:       string;             // field name in script result
  fireWhen:        ThresholdOp;
  fireValue:       number | string | boolean;
  clearWhen:       ThresholdOp;        // hysteresis — different from fireWhen
  clearValue:      number | string | boolean;
  severity:        ThresholdSeverity;
  sustainMinutes:  number;             // 0 = fire immediately on condition true
  cooldownMinutes: number;             // minimum time between re-fires
  guardDataPoint?: string;             // field name in script result to corroborate against
  guardWhen?:      ThresholdOp;        // comparison op for the guard (defaults to '>=')
  guardValue?:     number | string | boolean;
  tier?:           number;
  escalationGroup?: string;
}

export type ThresholdStateValue = 'armed' | 'sustaining' | 'firing' | 'cooling';

export interface ThresholdState {
  state:            ThresholdStateValue;
  enteredAt:        admin.firestore.Timestamp;
  lastValue:        number | string | boolean | null;
  sustainingSince?: admin.firestore.Timestamp;  // when condition first became true
  cooldownUntil?:   admin.firestore.Timestamp;  // when cooling ends
  lastFiredAt?:     admin.firestore.Timestamp;
}

export interface ScriptDoc {
  id?:          string;
  name:         string;
  description:  string;
  ownerType:    'signal' | 'hypothesis';
  ownerId:      string;
  functionName: string;                          // key in SCRIPT_REGISTRY
  dataInputs:   string[];                        // adapter IDs used by this script
  thresholds:   ThresholdRule[];
  config?:      Record<string, number | string>;          // configurable parameters, editable in settings
  cooldownMinutes: number;                       // default cooldown if rule omits it
  enabled:      boolean;
  createdAt?:   admin.firestore.Timestamp;
  lastRunAt?:   admin.firestore.Timestamp;
  lastResult?:  Record<string, any>;
  currentState: Record<string, ThresholdState>; // keyed by threshold ID
}

export interface ThresholdFired {
  ruleId:    string;
  label:     string;
  severity:  ThresholdSeverity;
  dataPoint: string;
  value:     number | string | boolean;
}
