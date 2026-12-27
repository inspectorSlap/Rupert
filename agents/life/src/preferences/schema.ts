import { settings } from '../profile/settings';
import { z } from 'zod';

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
  mon: z.number().min(0).max(1).default(settings.schedule.dayWeights.mon),
  tue: z.number().min(0).max(1).default(settings.schedule.dayWeights.tue),
  wed: z.number().min(0).max(1).default(settings.schedule.dayWeights.wed),
  thu: z.number().min(0).max(1).default(settings.schedule.dayWeights.thu),
  fri: z.number().min(0).max(1).default(settings.schedule.dayWeights.fri),
});
export type DayWeights = z.infer<typeof DayWeightsSchema>;

export const UserSchedulePreferencesSchema = z.object({
  hardBlocks:      z.array(ScheduleBlockSchema).default([]),
  softBlocks:      z.array(ScheduleBlockSchema).default([]),
  dayWeights:      DayWeightsSchema.default(settings.schedule.dayWeights),
  preferredWindow: z.object({
    startHour: z.number().min(0).max(23).default(settings.schedule.preferredWindow.startHour),
    endHour:   z.number().min(0).max(24).default(settings.schedule.preferredWindow.endHour),
  }).default(settings.schedule.preferredWindow),
  absoluteCutoff: z.number().min(0).max(24).default(settings.schedule.absoluteCutoff),
  timezone:       z.string().default(settings.schedule.timezone),
  updatedAt:      firestoreTimestamp.optional(),
});
export type UserSchedulePreferences = z.infer<typeof UserSchedulePreferencesSchema>;

export const DEFAULT_SCHEDULE_PREFERENCES: Omit<UserSchedulePreferences, 'updatedAt'> = settings.schedule;

export const ClientMeetingPreferencesSchema = z.object({
  noMeetingsBefore: z.string().optional(),
  noMeetingsAfter:  z.string().optional(),
  preferredDays:    z.array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri'])).optional(),
  timezone:         z.string().optional(),
  notes:            z.string().optional(),
}).optional();
export type ClientMeetingPreferences = z.infer<typeof ClientMeetingPreferencesSchema>;
