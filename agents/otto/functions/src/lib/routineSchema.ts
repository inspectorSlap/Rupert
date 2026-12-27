/**
 * Validation for the admin schedule API (adminSetConfig). Otto owns the schema, so
 * Life just relays a JSON body and we reject anything malformed here. Mirrors
 * the Phase / DayOverride / RoutineWeek / DaySchedule shapes in types.ts.
 *
 * zod strips unknown keys, so client-only fields (e.g. the kiosk's derived `accent`)
 * are dropped rather than stored.
 */
import { z } from 'zod';

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be "HH:mm"');

const PHASE_KINDS = ['getready', 'school', 'rec', 'hw', 'dinner', 'sport', 'evening', 'bed', 'free'] as const;

const phaseTask = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  hint: z.string().max(80).optional(),
});

const phase = z
  .object({
    id: z.string().min(1).max(60),
    label: z.string().min(1).max(80),
    kind: z.enum(PHASE_KINDS),
    start: HHMM,
    end: HHMM.optional(),
    detail: z.string().max(240).optional(),
    prepBuffer: z.number().int().min(0).max(600).optional(),
    travelBuffer: z.number().int().min(0).max(600).optional(),
    tasks: z.array(phaseTask).max(20).optional(),
    prep: z.string().max(240).optional(),
    confirm: z.boolean().optional(),
    leadMinutes: z.number().int().min(0).max(600).optional(),
  })
  .refine((p) => !p.end || toMin(p.end) > toMin(p.start), { message: 'end must be after start', path: ['end'] })
  // A real event carries an end time (so it reverts to free time and
  // never runs into the next). Only open-ended "chill" phases may omit it.
  .refine((p) => p.kind === 'free' || p.kind === 'bed' || !!p.end, {
    message: 'a scheduled event needs an end time (only free/bed may be open-ended)',
    path: ['end'],
  });

const weekday = z.string().regex(/^[0-6]$/, 'weekday keys must be "0".."6"');
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'override keys must be "YYYY-MM-DD"');

const dayOverride = z.object({
  upsert: z.array(phase).max(40).optional(),
  remove: z.array(z.string().min(1).max(60)).max(40).optional(),
  replaceDay: z.boolean().optional(),
});

const routineInput = z.object({
  tz: z.string().min(1).max(64).optional(),
  week: z.record(weekday, z.array(phase).max(40)),
  overrides: z.record(dateKey, dayOverride).optional(),
});

const scheduleInput = z.object({
  wake: HHMM,
  bedtime: HHMM,
  nightStart: HHMM.nullable(),
  schoolStart: HHMM,
  schoolEnd: HHMM,
});

const setConfigInput = z
  .object({ routine: routineInput.optional(), schedule: scheduleInput.optional() })
  .refine((d) => d.routine || d.schedule, { message: 'provide `routine` and/or `schedule`' });

export type RoutineInput = z.infer<typeof routineInput>;
export type ScheduleInput = z.infer<typeof scheduleInput>;
export type SetConfigInput = z.infer<typeof setConfigInput>;

export type ParseResult = { ok: true; value: SetConfigInput } | { ok: false; error: string };

/** Validate an adminSetConfig body, returning a friendly first-error string on failure. */
export function parseSetConfig(body: unknown): ParseResult {
  const r = setConfigInput.safeParse(body);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  const path = issue.path.join('.');
  return { ok: false, error: path ? `${path}: ${issue.message}` : issue.message };
}
