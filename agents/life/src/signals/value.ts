import type { SignalId } from './registry';
import type { ChildDay, HouseholdChange } from '../household/child-day';

declare const SIGNAL_BRAND: unique symbol;

export interface Provenance {

  from: string[];

  sources: string[];

  derivedAt: string;
}

export interface NightlyHrv {
  nightlyHrvMs:        number | null;
  sevenDayBaselineMs:  number | null;
  deltaPct:            number | null;
  thirtyDayBaselineMs: number | null;
  weekVsMonthPct:      number | null;
  dataDate:            string | null;
}

type TS = { toDate(): Date; toMillis(): number };
type BySource = Record<string, { value: number; asOf?: TS }>;

export interface RuleState {
  ruleId: string;

  name: string;

  rendered: string;
  dataPoint: string;

  state: 'armed' | 'sustaining' | 'firing' | 'cooling';
  since: string | null;
  value: number | null;
  limits: string;

  fire?: string;
}

export interface SchoolMailAttachment {
  filename: string; mimeType: string; bytes: number;
  status: 'read' | 'no_text' | 'skipped' | 'failed';
  reason?: string; text?: string;
}

export interface SchoolMailMessage {
  id: string; from: string; fromAddr: string; subject: string; sentAt: string; text: string;
  attachments?: SchoolMailAttachment[];
}

export interface SignalOutputs {
  sleep: {
    sessionDate: string;
    startTime?: string; endTime?: string;
    sleepScore?: number | null; totalDurationMinutes?: number | null;
    remMinutes?: number | null; deepMinutes?: number | null; lightMinutes?: number | null;
    efficiencyPct?: number | null; restorativePct?: number | null; bodyTempC?: number | null;
    stages?: { type: string; startTime: string; endTime: string; durationMinutes?: number }[];
    wakeConfirmedEnd?: string; wakeConfirmedAt?: string;

    hoursEdited?: { start: boolean; end: boolean; ringDetected: { startTime: string; endTime: string } | null } | null;

    healthConnectSessions?: { startTime: string; endTime: string; totalDurationMinutes: number | null }[];
    tossTurns?: number | null; tossTurnsNote?: string | null; tempDeviationC?: number | null;
    hrDropTime?: string | null; hrDropBadge?: string | null; timeInBedMinutes?: number | null; sleepCycles?: number | null;
    scoreContributors?: { title: string; state: string | null; score: number | null }[] | null;
    scoreTrend?: { day: number | null; week: number | null; month: number | null; year: number | null } | null;
    [field: string]: unknown;
  };
  steps: { date: string; steps: number | null; stepsBySource: BySource; winner: string | null; winnerAsOf: string | null };
  'heart-rate': {
    date: string;
    restingHeartRate: number | null;
    currentHeartRate: number | null;
    currentHeartRateAt: number | null;
    currentHrBySource: BySource;
  };
  hrv: NightlyHrv & {
    hrvAvg: number | null;

    intradaySpotAvgMs: number | null;
  };
  recovery: {
    date: string;
    recoveryIndex: number | null; movementIndex: number | null; vo2Max: number | null;
    bodyTempC: number | null; morningAlertnessStatus: string | null; morningAlertnessMin: number | null;
    activeMinutes: number | null; inactiveMinutes: number | null; metabolicScore: number | null;
    activeCalories: number | null;
    movements: number | null; weeklyActiveMinutes: number | null;
  };
  body: {
    date: string;
    weight_lb: number | null; weight_kg: number | null; body_fat: number | null;
    source: string | null;

    deltaLb: number | null; previousDate: string | null;
  };
  solar: {
    rules: RuleState[]; anyFiring: boolean; evaluatedAt: string | null; inputs: Record<string, unknown>;

    readings?: Record<string, SignalOutputs['xray']>;
  };
  xray: { value: number | null; unit: string | null; label: string | null; readingAt: string | null; metadata?: Record<string, unknown> };
  weather: { value: number | null; unit: string | null; label: string | null; readingAt: string | null; metadata?: Record<string, unknown> };
  'work-activity': { value: number | null; unit: string | null; label: string | null; readingAt: string | null; metadata?: Record<string, unknown> };
  wake: { sessionDate: string; wakeConfirmedEnd: string | null; wakeConfirmedAt: string | null };

  location: { device: Record<string, any> | null; stops: Record<string, any>[]; stopsSince: string };
  calendar: { events: unknown[]; syncedAt: string | null };
  printer: {
    todayCount: number; weekCount: number; monthCount: number; lastPrintAt: string | null;
    recentPrints: { fileName: string; endAt: string; durationSecs: number }[];
    printerState: string | null; currentJob: Record<string, unknown> | null;
  };

  'ai-usage': {
    plan: string | null;
    windows: { label: string; percentUsed: number; resetsAt: string | null }[];
    extraUsage: { enabled: boolean; percentUsed: number | null; spent: number | null; monthlyLimit: number | null; currency: string | null } | null;
    capturedAt: string;

    lastCheckIn?: { status: string; at: string } | null;
  };

  'samsung-health': {
    date: string; source: 'samsung-health-export';
    sleep: { start: string; end: string; inBedMinutes: number; asleepMinutes: number | null; deepMinutes: number | null;
      remMinutes: number | null; lightMinutes: number | null; awakeMinutes: number | null; efficiencyPct: number | null } | null;

    sleepingHr: number | null; sleepingHrv: number | null;
    vitalityScore: number | null; sleepRegularity: number | null;
    steps: number | null; stressMean: number | null; spo2Mean: number | null; respiratoryRate: number | null;
    skinTempC: number | null; skinTempDeltaC: number | null;
    exerciseSessions: number | null; exerciseMinutes: number | null;
    weightLb: number | null; bodyFatPct: number | null;
  };

  'life-events': { events: LifeEvent[] };

  'school-mail': { messages: SchoolMailMessage[]; senders: string[]; syncedAt: string };

  household: {
    date: string;
    child: ChildDay;

    changes: HouseholdChange[];
    firstReadAt: string;
    readAt: string;

    wakeReadAt: string | null;
  };

  workload: { agents: Record<string, Record<string, unknown>> };
}

export interface DailyOutputs {
  'work-activity': {
    commits: number; repos: number;
    byWorkspace: Record<string, number>; byRepo: Record<string, number>;
    firstCommitLocal: string | null; lastCommitLocal: string | null;
    firstCommitAt: string | null; lastCommitAt: string | null;

    lastCommitMinute: number | null;
    lateNightCommits: number;
  };
  weather: {
    readings: number;
    tempMinF: number | null; tempMaxF: number | null; tempMeanF: number | null; feelsLikeMeanF: number | null;
    humidityMean: number | null; pressureMeanHpa: number | null; pressureRangeHpa: number | null;
    windMean: number | null; uvMax: number | null;

    wetReadings: number;
    daylightMinutes: number | null;
  };
  solar: {
    kpMax: number | null; kpMean: number | null;
    bzMin: number | null; bzMean: number | null;

    bzBelowShare: Record<string, number | null>;
    windMax: number | null; windMean: number | null;
    samples: { kp: number; bz: number; wind: number };

    ruleFiringMinutes: Record<string, number> | null;
    ruleFires: Record<string, number> | null;

    kpForecastPeak24h: number | null;
    kpForecastIssuedAt: string | null;
  };
  calendar: {
    events: number; timedEvents: number; allDayEvents: number; timedMinutes: number;
    firstStartLocal: string | null; lastEndLocal: string | null;
    titles: string[];

    snapshotAt: string;
  };
  printer: { prints: number; printMinutes: number };
  'ai-usage': { snapshots: number; weeklyPctMax: number | null; fiveHourPctMax: number | null; extraSpentMax: number | null };

  'life-events': { events: Pick<LifeEvent, 'id' | 'kind' | 'label' | 'severity'>[] };
  workload: { agents: Record<string, { snapshots: number; health: string | null; pendingMax: number | null; escalationsMax: number | null; qualityFailuresMax: number | null }> };
}

export interface LifeEvent {
  id: string;
  kind: string;
  label: string;
  start: string;
  end: string | null;
  severity: number | null;
  note: string | null;
  source: 'chat' | 'pwa' | 'import';
  createdAt: string;
}

export interface DailyValue<Id extends keyof DailyOutputs> {
  readonly [SIGNAL_BRAND]: Id;
  readonly signal: Id;

  readonly key: string;
  readonly value: DailyOutputs[Id];
  readonly provenance: Provenance;
}

export interface SignalValue<Id extends SignalId> {
  readonly [SIGNAL_BRAND]: Id;
  readonly signal: Id;

  readonly key: string;
  readonly value: SignalOutputs[Id];
  readonly provenance: Provenance;
}

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _everySignalHasAnOutputType: Exact<SignalId, keyof SignalOutputs> = true;
void _everySignalHasAnOutputType;
