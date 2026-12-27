import { z } from 'zod';
import type { RupertConfig } from './config';
import { settings } from '../profile/settings';

const boundedText = z.string().max(4000);
const label = z.string().min(1).max(200);
const probability = z.number().min(0).max(1);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const safeKey = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const list = z.array(label).max(200);
const nonNegative = (max: number) => z.number().int().min(0).max(max);
const positive = (max: number) => z.number().int().min(1).max(max);
const rules = z.array(z.object({
  id: label, priority: nonNegative(10000), label, moveSuggestion: boundedText,
  matcher: z.object({
    titleContains: label.optional(), calendarIs: label.optional(), isOrganizer: z.boolean().optional(),
    hasExternal: z.boolean().optional(), minAttendees: nonNegative(10000).optional(),
  }).strict(),
}).strict()).max(100);
const overrides: Partial<Record<keyof RupertConfig, z.ZodType>> = {
  responseMode: z.enum(['draft-only', 'automated', `${settings.clients.testBrand.slug}-only`]),
  responseTimingDistribution: z.enum(['uniform', 'biased-toward-faster']),
  responseTimingBusinessStart: clock, responseTimingBusinessEnd: clock,
  classificationModel: z.string().regex(/^[A-Za-z0-9_.:/-]{1,200}$/),
  chatModel: z.string().regex(/^[A-Za-z0-9_.:/-]{1,200}$/),
  draftModel: z.string().regex(/^[A-Za-z0-9_.:/-]{1,200}$/),
  claudeMaxChatTurns: positive(30), claudeRetryDelaysMs: z.array(nonNegative(60000)).max(10),
  writingTone: nonNegative(10), writingBrevity: nonNegative(10),
  workdayStartHour: nonNegative(23), workdayEndHour: positive(24), slotStepMinutes: positive(1440),
  responseTimingMinMinutes: nonNegative(10080), responseTimingMaxMinutes: nonNegative(10080),
  responseTimingUrgencyMin: nonNegative(10080), responseTimingUrgencyMax: nonNegative(10080),
  calendarDaysContext: positive(365), calendarDaysSlotFinder: positive(365),
  calendarMaxResultsChat: positive(2500), calendarMaxResultsSlots: positive(2500),
  classificationsLimit: positive(1000), alertsLimit: positive(1000), tasksLimit: positive(5000), chatHistoryLimit: positive(200),
  fuzzyMatchThreshold: probability, smsConfidenceThreshold: probability,
  perBrandDraftTriggers: z.record(safeKey, list), transcriptConfidenceThresholds: z.record(safeKey, probability),
  proactiveConflictResolutionRules: rules,
  pipelineStaleDays: positive(365),
  attentionLookaheadDays: positive(30), attentionWindowDays: positive(30),
  attentionGraceHours: nonNegative(720), attentionCandidateCap: positive(200),
  meetingCheckDelaysMinutes: z.array(positive(1440)).min(1).max(6),
  monitoredEmployees: z.array(z.string().email()).max(200), emergencyMonitoringAddresses: z.array(z.string().email()).max(200),
  zoomPersonalRoomUrl: z.union([z.literal(''), z.string().url().max(2000).refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  })]),
};

export class ConfigValidationError extends Error {}

export function validateConfigPatch(input: unknown, defaults: RupertConfig): Partial<RupertConfig> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConfigValidationError('Settings must be an object');
  const { allowDirectReply: _locked, ...values } = input as Record<string, unknown>;
  const shape: Record<string, z.ZodType> = {};
  for (const [key, value] of Object.entries(defaults)) {
    const schema = overrides[key as keyof RupertConfig] ?? (typeof value === 'boolean' ? z.boolean()
      : typeof value === 'number' ? nonNegative(10000)
        : typeof value === 'string' ? boundedText
          : Array.isArray(value) ? list : z.never());
    shape[key] = schema.optional();
  }
  const parsed = z.object(shape).strict().safeParse(values);
  if (!parsed.success) throw new ConfigValidationError('Invalid or unknown settings: ' + parsed.error.issues.map(issue => issue.path.join('.') || 'fields').join(', '));
  const patch = parsed.data as Partial<RupertConfig>;
  validateConfigRanges(patch);
  return patch;
}

const ranges = [
  ['responseTimingMinMinutes', 'responseTimingMaxMinutes'], ['responseTimingUrgencyMin', 'responseTimingUrgencyMax'],
  ['workdayStartHour', 'workdayEndHour'], ['responseTimingBusinessStart', 'responseTimingBusinessEnd'],
] as const;
function validateConfigRanges(patch: Partial<RupertConfig>) {
  for (const [min, max] of ranges) {
    if (patch[min] !== undefined && patch[max] !== undefined && patch[min]! >= patch[max]!
      && (min.startsWith('workday') || min === 'responseTimingBusinessStart' || patch[min] !== patch[max])) {
      throw new ConfigValidationError(`${min} must precede ${max}`);
    }
  }
}
export function validateConfigMerge(patch: Partial<RupertConfig>, stored: Partial<RupertConfig>, defaults: RupertConfig): void {
  for (const [min, max] of ranges) {
    if (min in patch || max in patch) validateConfigPatch({
      [min]: patch[min] ?? stored[min] ?? defaults[min],
      [max]: patch[max] ?? stored[max] ?? defaults[max],
    }, defaults);
  }
}
