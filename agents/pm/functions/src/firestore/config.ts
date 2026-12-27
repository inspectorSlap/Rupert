import { db } from './admin';
import { validateConfigPatch, validateConfigMerge } from './config-validation';
import { makeCache } from '../utils/cache';
import { CACHE_TTL_MS } from '../utils/constants';
import * as logger from 'firebase-functions/logger';
import { settings, op } from '../profile/settings';

export const CONFIG_DOC = 'settings/appConfig';

export interface ConflictResolutionRule {
  id:             string;
  priority:       number;
  label:          string;
  moveSuggestion: string;
  matcher: {
    titleContains?:  string;
    calendarIs?:     string;
    isOrganizer?:    boolean;
    hasExternal?:    boolean;
    minAttendees?:   number;
  };
}

export type TestClientOnlyMode = `${string}-only`;
export const TEST_CLIENT_ONLY: TestClientOnlyMode = `${settings.clients.testBrand.slug}-only`;

export interface RupertConfig {
  classificationModel:  string;
  chatModel:            string;
  draftModel:           string;

  claudeMaxChatTurns:   number;
  claudeRetryDelaysMs:  number[];

  classificationsLimit: number;
  alertsLimit:          number;
  tasksLimit:           number;
  chatHistoryLimit:     number;

  writingTone:     number;
  writingBrevity:  number;
  salutation:      string;
  signOff:         string;

  responseTimingEnabled:     boolean;
  responseTimingMinMinutes:  number;
  responseTimingMaxMinutes:  number;
  responseTimingUrgencyMin:  number;
  responseTimingUrgencyMax:  number;
  responseTimingUrgencyBypassHours: boolean;
  responseTimingDistribution: 'uniform' | 'biased-toward-faster';
  responseTimingBusinessHoursEnabled: boolean;
  responseTimingBusinessStart: string;
  responseTimingBusinessEnd:   string;
  responseTimingWeekendsOff:   boolean;

  draftTriggerStatuses: string[];
  responseMode:         'draft-only' | 'automated' | TestClientOnlyMode;
  receiptAckEnabled:    boolean;
  draftCatchUpEnabled:  boolean;
  clickupWebhookEnforceSignature: boolean;
  bookingRecoveryEnabled: boolean;
  completionDraftRecoveryEnabled: boolean;
  workdayStartHour:     number;
  workdayEndHour:       number;
  slotStepMinutes:      number;
  zoomRequiredForMeetings: boolean;
  zoomPersonalRoomUrl: string;
  unrespondedAlertHours:   number;

  calendarDaysContext:      number;
  calendarDaysSlotFinder:   number;
  calendarMaxResultsChat:   number;
  calendarMaxResultsSlots:  number;

  fuzzyMatchThreshold:  number;
  perBrandDraftTriggers: Record<string, string[]>;

  smsBatchWindowMinutes:    number;
  smsConfidenceThreshold:   number;
  smsDriveFolderId:         string;

  transcriptReflectionEnabled: boolean;
  emailReflectionEnabled: boolean;
  threadCompactionEnabled: boolean;
  transcriptConfidenceThresholds: Record<string, number>;

  meetingChecksEnabled: boolean;
  meetingCheckDelaysMinutes: number[];
  meetingSummaryDraftsEnabled: boolean;
  meetingTriageEnabled: boolean;

  spamFilterEnabled: boolean;
  employeeMonitoringEnabled: boolean;
  monitoredEmployees: string[];
  spamFilterWhitelist: string[];

  emergencyMonitoringEnabled: boolean;
  emergencyMonitoringAddresses: string[];

  stagingInboxTags: string[];

  proactiveEngineEnabled: boolean;
  proactiveEngineFrequencyMinsCore: number;
  proactiveEngineFrequencyMinsOff: number;

  proactiveCalendarConflictsEnabled: boolean;
  proactiveConflictLookaheadDays: number;
  proactiveConflictCooldownHours: number;
  proactiveConflictResolutionRules: ConflictResolutionRule[];

  pipelineSweepEnabled: boolean;
  pipelineStaleDays: number;

  attentionScanEnabled: boolean;
  attentionLookaheadDays: number;
  attentionWindowDays: number;
  attentionGraceHours: number;
  attentionCandidateCap: number;
  devTeamAddresses: string[];
}

export const DEFAULT_CONFIG: RupertConfig = {
  classificationModel:  'claude-sonnet-5',
  chatModel:            'claude-sonnet-5',
  draftModel:           'claude-sonnet-5-5',

  claudeMaxChatTurns:   7,
  claudeRetryDelaysMs:  [5_000, 15_000],

  classificationsLimit: 150,
  alertsLimit:          20,
  tasksLimit:           500,
  chatHistoryLimit:     20,

  writingTone:     5,
  writingBrevity:  5,
  salutation:      'Hi',
  signOff:         `Best,\n${op.name}`,

  responseTimingEnabled:              true,
  responseTimingMinMinutes:           15,
  responseTimingMaxMinutes:           240,
  responseTimingUrgencyMin:           5,
  responseTimingUrgencyMax:           30,
  responseTimingUrgencyBypassHours:   true,
  responseTimingDistribution:         'biased-toward-faster',
  responseTimingBusinessHoursEnabled: true,
  responseTimingBusinessStart:        '08:30',
  responseTimingBusinessEnd:          '18:00',
  responseTimingWeekendsOff:          true,

  draftTriggerStatuses:      ['in review', 'complete'],
  responseMode:              'draft-only',
  receiptAckEnabled:         true,
  draftCatchUpEnabled:       true,
  clickupWebhookEnforceSignature: true,
  bookingRecoveryEnabled: false,
  completionDraftRecoveryEnabled: true,

  workdayStartHour:         9,
  workdayEndHour:           18,
  slotStepMinutes:          30,
  zoomRequiredForMeetings:  true,
  zoomPersonalRoomUrl:      settings.appConfig.zoomPersonalRoomUrl,
  unrespondedAlertHours:    4,

  calendarDaysContext:     7,
  calendarDaysSlotFinder:  30,
  calendarMaxResultsChat:  50,
  calendarMaxResultsSlots: 250,

  fuzzyMatchThreshold: 0.4,
  perBrandDraftTriggers: settings.appConfig.perBrandDraftTriggers,

  smsBatchWindowMinutes:  5,
  smsConfidenceThreshold: 0.7,
  smsDriveFolderId:       settings.appConfig.smsDriveFolderId,

  transcriptReflectionEnabled:    false,
  emailReflectionEnabled:         false,
  threadCompactionEnabled:        false,
  transcriptConfidenceThresholds: {},

  meetingChecksEnabled:        true,
  meetingCheckDelaysMinutes:   [20, 60, 180],
  meetingSummaryDraftsEnabled: true,
  meetingTriageEnabled:        true,

  spamFilterEnabled:         true,
  employeeMonitoringEnabled: settings.appConfig.employeeMonitoringEnabled,
  monitoredEmployees:        [],
  spamFilterWhitelist:       [],

  emergencyMonitoringEnabled:   true,
  emergencyMonitoringAddresses: settings.appConfig.emergencyMonitoringAddresses,
  stagingInboxTags:             settings.appConfig.stagingInboxTags,

  proactiveEngineEnabled:              false,
  proactiveEngineFrequencyMinsCore:    30,
  proactiveEngineFrequencyMinsOff:     120,

  proactiveCalendarConflictsEnabled:   true,
  proactiveConflictLookaheadDays:      7,
  proactiveConflictCooldownHours:      4,
  proactiveConflictResolutionRules:    [],

  pipelineSweepEnabled:    true,
  pipelineStaleDays:       7,
  attentionScanEnabled:    false,
  attentionLookaheadDays:  7,
  attentionWindowDays:     3,
  attentionGraceHours:     24,
  attentionCandidateCap:   25,
  devTeamAddresses:        [],
};

const _configCache = makeCache<RupertConfig>();
const CLICKUP_SHADOW_FALLBACK_MS = 30_000;
let clickUpShadowUntil = Number.NEGATIVE_INFINITY;
let clickUpModeRevision = 0;
let clickUpModeRead: Promise<boolean> | undefined;

export function invalidateConfigCache(): void {
  _configCache.invalidate();
  clickUpShadowUntil = Number.NEGATIVE_INFINITY;
  clickUpModeRevision++;
}

export async function getConfig(): Promise<RupertConfig> {
  const cached = _configCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;

  try {
    const doc    = await db.doc(CONFIG_DOC).get();
    const stored = doc.exists ? (doc.data() as Partial<RupertConfig> | undefined) ?? {} : {};
    return _configCache.set({ ...DEFAULT_CONFIG, ...stored });
  } catch (err: any) {
    logger.warn('getConfig: failed to read from Firestore — using defaults', { err: err?.message });
    return DEFAULT_CONFIG;
  }
}

export function readClickUpWebhookSignatureEnforcement(): Promise<boolean> {
  clickUpModeRead ??= readClickUpMode().finally(() => { clickUpModeRead = undefined; });
  return clickUpModeRead;
}

async function readClickUpMode(): Promise<boolean> {
  const revision = clickUpModeRevision;
  const started = performance.now();
  let storedMode: unknown;
  try {
    const config = await db.doc(CONFIG_DOC).get();
    storedMode = config.data()?.clickupWebhookEnforceSignature;
  } catch (err) {
    if (revision !== clickUpModeRevision || performance.now() >= clickUpShadowUntil) throw err;
    logger.warn('ClickUp webhook settings unavailable; using recently confirmed shadow mode');
    return false;
  }

  if (revision !== clickUpModeRevision) throw new Error('ClickUp webhook settings changed during read');
  clickUpShadowUntil = Number.NEGATIVE_INFINITY;
  const enforce = storedMode === undefined ? DEFAULT_CONFIG.clickupWebhookEnforceSignature : storedMode;
  if (typeof enforce !== 'boolean') throw new Error('Invalid ClickUp webhook signature mode');
  if (!enforce) clickUpShadowUntil = started + CLICKUP_SHADOW_FALLBACK_MS;
  return enforce;
}

export async function saveConfig(partial: Partial<RupertConfig>): Promise<void> {
  const settings = validateConfigPatch(partial, DEFAULT_CONFIG);
  const keys = Object.keys(settings);
  if (!keys.length) return;
  const ref = db.doc(CONFIG_DOC);
  await db.runTransaction(async tx => {
    const stored = (await tx.get(ref)).data() ?? {};
    validateConfigMerge(settings, stored, DEFAULT_CONFIG);
    tx.set(ref, settings, { merge: true });
  });
  invalidateConfigCache();
  logger.info('saveConfig: config updated', { keys });
}
