import { z } from 'zod';
import { settings, startingWorkingDays } from '../profile/settings';
import { DAY_KEYS } from '../profile/working-days';

const { dayOrder: _dayOrder, timezone: _timezone, ...start } = settings.schedule;

const firestoreTimestamp = z.custom<{ toDate: () => Date; toMillis: () => number }>(
  (val) => val != null && typeof (val as any).toDate === 'function',
  { message: 'Expected a Firestore Timestamp' },
);

export const LEARNING_MODULES = ['calendar', 'drafts', 'classification', 'sms'] as const;
export type  LearningModule   = typeof LEARNING_MODULES[number];

export const LearningEventSchema = z.object({
  module:    z.enum([...LEARNING_MODULES] as [string, ...string[]]),
  eventType: z.string(),
  payload:   z.record(z.string(), z.unknown()),
  timestamp: firestoreTimestamp,
});
export type LearningEvent = z.infer<typeof LearningEventSchema>;

export const ScheduleBlockSchema = z.object({
  label:         z.string(),
  startHour:     z.number().min(0).max(23),
  endHour:       z.number().min(0).max(24),
  overridable:   z.boolean().default(false),
  overrideLabel: z.string().optional(),
});
export type ScheduleBlock = z.infer<typeof ScheduleBlockSchema>;

export const DayWeightsSchema = z.object({
  mon: z.number().min(0).max(1).default(start.dayWeights.mon),
  tue: z.number().min(0).max(1).default(start.dayWeights.tue),
  wed: z.number().min(0).max(1).default(start.dayWeights.wed),
  thu: z.number().min(0).max(1).default(start.dayWeights.thu),
  fri: z.number().min(0).max(1).default(start.dayWeights.fri),
  sat: z.number().min(0).max(1).optional(),
  sun: z.number().min(0).max(1).optional(),
});
export type DayWeights = z.infer<typeof DayWeightsSchema>;

export const UserSchedulePreferencesSchema = z.object({
  workingDays:     z.array(z.enum(DAY_KEYS)).min(1).default(startingWorkingDays),
  hardBlocks:      z.array(ScheduleBlockSchema).default([]),
  softBlocks:      z.array(ScheduleBlockSchema).default([]),
  dayWeights:      DayWeightsSchema.default(start.dayWeights),
  preferredWindow: z.object({
    startHour: z.number().min(0).max(23).default(start.preferredWindow.startHour),
    endHour:   z.number().min(0).max(24).default(start.preferredWindow.endHour),
  }).default(start.preferredWindow),
  absoluteCutoff: z.number().min(0).max(24).default(start.absoluteCutoff),
  updatedAt:      firestoreTimestamp.optional(),
});
export type UserSchedulePreferences = z.infer<typeof UserSchedulePreferencesSchema>;

export const DEFAULT_SCHEDULE_PREFERENCES: Omit<UserSchedulePreferences, 'updatedAt'> = {
  ...start,
  workingDays: startingWorkingDays,
};

export const ClientMeetingPreferencesSchema = z.object({
  noMeetingsBefore: z.string().optional(),
  noMeetingsAfter:  z.string().optional(),
  preferredDays:    z.array(z.enum(DAY_KEYS)).optional(),
  timezone:         z.string().optional(),
  notes:            z.string().optional(),
}).optional();
export type ClientMeetingPreferences = z.infer<typeof ClientMeetingPreferencesSchema>;
