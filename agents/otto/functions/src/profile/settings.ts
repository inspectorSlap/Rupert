// What differs from one family to the next, from one private file. The shipped example is invented.
// Tests, tools and a computer without a file of its own use the example; a deployed Otto refuses to start without one.
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { Baseline, Fixture } from '../lib/scheduleV2/types';
import example from './example.json';
import { DEFAULT_PARENTS, PARENT_COLORS, RESERVED_IDS } from './parents';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time like 07:00');
const text = z.string().trim().min(1);
const zone = text.refine((tz) => {
  try { return !!new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return false; }
}, 'a time zone like America/New_York');

const RiddleSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  text,
  answers: z.array(text).min(1),
  hints: z.tuple([text, text]),
  explain: text,
});

const ParentSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,19}$/, 'small letters, digits and dashes, like nana')
    .refine((id) => !RESERVED_IDS.includes(id), `none of ${RESERVED_IDS.join(', ')}`),
  name: text.max(24),
  color: z.enum(PARENT_COLORS).optional(),
});

export const ProfileSchema = z.strictObject({
  projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  childName: text.max(40),
  childAge: z.number().int().min(3).max(18),
  childSubject: text,
  childPossessive: text,
  /** Whether childSubject takes "are" (they) or "is" (she, he). */
  childPlural: z.boolean(),
  /** The grown-ups on the kiosk, in the order shown. Their addresses are in OTTO_PARENTS, by id. */
  parents: z.array(ParentSchema).min(1).max(8).default(DEFAULT_PARENTS as z.infer<typeof ParentSchema>[]),
  timezone: zone,
  /** Empty: no Exchange, so Otto works alone. */
  exchangeUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]),
  /** The wake-up alarm: whether there is one, its school-day time before anyone sets it, and the latest the child may move it to. */
  alarm: z.strictObject({ on: z.boolean().default(true), schoolTime: hhmm, latestSchoolTime: hhmm }),
  /** How the Room page reaches the lights: `direct` to the bulbs, through the `house`'s own system (pi/house-lights.sh), or `none`. */
  roomLights: z.enum(['direct', 'house', 'none']).default('direct'),
  /** What the kiosk's screensavers and theme use until the schedule sets them. */
  dayWindows: z.strictObject({ wake: hhmm, bedtime: hhmm, schoolStart: hhmm, schoolEnd: hhmm }),
  /** What `npm run seed` writes. Null: the invented week in lib/scheduleV2/seedData.ts. */
  schedule: z.strictObject({ baseline: z.custom<Baseline>((v) => !!v && typeof v === 'object'), fixtures: z.array(z.custom<Fixture>()) }).nullable(),
  /** The riddles, in the order they go up. Null: the short sample in services/riddleBank.ts. */
  riddles: z.array(RiddleSchema).min(1).nullable(),
  /** Read by scripts/stage-iam.cjs, which writes the kiosk's half into its page. */
  kiosk: z.strictObject({
    sunset: z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
    web: z.looseObject({ apiKey: text, authDomain: text, projectId: text, appId: text }),
    skins: z.array(z.looseObject({ id: text, name: text })),
  }),
});
export type OttoProfile = z.infer<typeof ProfileSchema>;

export function parseProfile(value: unknown): OttoProfile {
  const parsed = ProfileSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Otto's profile: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ')}`);
  const ids = parsed.data.riddles?.map((r) => r.id) ?? [];
  if (new Set(ids).size !== ids.length) throw new Error("Otto's profile: riddles: an id is used twice");
  for (const key of ['id', 'name'] as const) {
    const used = parsed.data.parents.map((p) => p[key].toLowerCase());
    if (new Set(used).size !== used.length) throw new Error(`Otto's profile: parents: ${key === 'id' ? 'an id' : 'a name'} is used twice`);
  }
  return parsed.data;
}

const root = join(__dirname, '..', '..');
const { K_SERVICE, FUNCTION_TARGET, FUNCTIONS_CONTROL_API, FUNCTIONS_EMULATOR } = process.env;
const deployed = !!(K_SERVICE || FUNCTION_TARGET || FUNCTIONS_CONTROL_API) && FUNCTIONS_EMULATOR !== 'true';

function profilePath(): string | undefined {
  const named = process.env.RUPERT_OTTO_PROFILE?.trim();
  if (named) return isAbsolute(named) ? named : join(root, named);
  const packaged = join(root, 'otto-profile.private.json');
  return existsSync(packaged) ? packaged : undefined;
}

const file = profilePath();
if (!file && deployed) throw new Error('RUPERT_OTTO_PROFILE is required for a deployed Otto');
export const settings: OttoProfile = parseProfile(file ? JSON.parse(readFileSync(file, 'utf8')) : example);

/** "a 9-year-old", "an 8-year-old". */
export const childOfAge = `${[8, 11, 18].includes(settings.childAge) ? 'an' : 'a'} ${settings.childAge}-year-old`;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** The child in a sentence: `${they} ${verb('is', 'are')} 10`. */
export const they = settings.childSubject;
export const They = capital(settings.childSubject);
export const their = settings.childPossessive;
export const verb = (one: string, many: string): string => (settings.childPlural ? many : one);
