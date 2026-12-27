// The home-data contract, version 1, as the publisher keeps it. The contract itself is the house's:
// Rupert-Surfaces protocol/home-data/weather-calendar-v1.md, whose reference validator (validate.py) is the oracle in
// test/home-data-contract.test.ts. Nothing leaves RupertHome for the house without passing these schemas. Pure.
import { z } from 'zod';

export const MAX_TOPIC_BYTES = 8192;
export const MAX_BUNDLE_BYTES = 72 * 1024;
export const MAX_TOPICS = 8;
export const PUBLISHER = 'rupert-home';

/** Plain text of min..max code points: printable characters only, so no controls, hidden marks or lone surrogates. */
const text = (min: number, max: number) => z.string().refine(
  (s) => { const n = Array.from(s).length; return n >= min && n <= max && /^(?: |[^\p{C}\p{Z}])*$/u.test(s); },
  `plain text of ${min} to ${max} characters`,
);

const realDate = (s: string): boolean => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); };
/** A clock time. JavaScript reads 24:00:00 as the next midnight and the house doesn't, so it is spelled out. */
const CLOCK = '(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d';
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, 'a real date');
const utcTime = z.string().regex(new RegExp(`^\\d{4}-\\d{2}-\\d{2}T${CLOCK}Z$`)).refine((s) => realDate(s.slice(0, 10)) && !Number.isNaN(Date.parse(s)), 'a real UTC time');
/** Home-local wall-clock time with its offset. */
const localTime = z.string().regex(new RegExp(`^\\d{4}-\\d{2}-\\d{2}T${CLOCK}[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00)$`))
  .refine((s) => realDate(s.slice(0, 10)) && !Number.isNaN(Date.parse(s)), 'a real local time');

export const CONDITIONS = ['clear', 'partly-cloudy', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'sleet', 'thunderstorm', 'wind', 'unknown'] as const;
export const ConditionSchema = z.enum(CONDITIONS);
export type Condition = z.infer<typeof ConditionSchema>;
const temp = z.int().min(-90).max(140);

const ascending = (xs: number[], step?: number): boolean => xs.every((x, i) => i === 0 || (step ? x - xs[i - 1]! === step : x > xs[i - 1]!));
const lowUnderHigh = (r: { low: number | null; high: number | null }): boolean => r.low === null || r.high === null || r.low <= r.high;

export const WeatherDataSchema = z.strictObject({
  location: text(1, 40),
  units: z.enum(['F', 'C']),
  current: z.strictObject({ temp, condition: ConditionSchema, high: temp.nullable(), low: temp.nullable() }).refine(lowUnderHigh, 'low above high'),
  hourly: z.array(z.strictObject({ at: localTime.refine((s) => s.slice(14, 19) === '00:00', 'on the hour'), temp, condition: ConditionSchema })).max(12)
    .refine((rows) => ascending(rows.map((r) => Date.parse(r.at)), 3_600_000), 'rows one real hour apart'),
  daily: z.array(z.strictObject({ date: localDate, high: temp, low: temp, condition: ConditionSchema }).refine(lowUnderHigh, 'low above high')).max(5)
    .refine((rows) => ascending(rows.map((r) => Date.parse(r.date))), 'dates ascending'),
});
export type WeatherData = z.infer<typeof WeatherDataSchema>;

const DAY_MS = 86_400_000;
export const CalendarDataSchema = z.strictObject({
  day: localDate,
  events: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
    title: text(1, 80),
    who: text(0, 24),
    start: localTime,
    end: localTime.nullable(),
    allDay: z.boolean(),
  }).refine((e) => e.end === null || Date.parse(e.end) >= Date.parse(e.start), 'end before start')
    .refine((e) => !e.allDay || e.start.slice(11, 19) === '00:00:00', 'an all-day event starts at local midnight')).min(1).max(12),
}).superRefine((c, ctx) => {
  if (new Set(c.events.map((e) => e.id)).size !== c.events.length) ctx.addIssue({ code: 'custom', message: 'ids repeat' });
  const inOrder = c.events.every((e, i) => {
    const p = c.events[i - 1];
    if (!p) return true;
    const gap = Date.parse(e.start) - Date.parse(p.start);
    return gap > 0 || (gap === 0 && e.id > p.id);
  });
  if (!inOrder) ctx.addIssue({ code: 'custom', message: 'events out of order' });
  const day = Date.parse(c.day);
  if (c.events.some((e) => { const d = Date.parse(e.start.slice(0, 10)); return d < day - DAY_MS || d > day + 7 * DAY_MS; })) {
    ctx.addIssue({ code: 'custom', message: 'an event outside the agenda window' });
  }
});
export type CalendarData = z.infer<typeof CalendarDataSchema>;

export const UNAVAILABLE_REASONS = ['source-unreachable', 'source-error', 'not-configured'] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

const head = {
  version: z.literal(1),
  publisher: z.literal(PUBLISHER),
  revision: z.int().min(1),
  fetchedAt: utcTime,
  ttlSeconds: z.int().min(60).max(86_400),
};
const unavailable = { status: z.literal('unavailable'), reason: z.enum(UNAVAILABLE_REASONS), data: z.null() };
const weather = z.literal('weather');
const calendar = z.literal('calendar');

/** One topic as published. `empty` is a real answer for a calendar only. */
export const TopicEnvelopeSchema = z.union([
  z.strictObject({ topic: weather, ...head, status: z.literal('ok'), data: WeatherDataSchema }),
  z.strictObject({ topic: weather, ...head, ...unavailable }),
  z.strictObject({ topic: calendar, ...head, status: z.literal('ok'), data: CalendarDataSchema }),
  z.strictObject({ topic: calendar, ...head, status: z.literal('empty'), data: z.null() }),
  z.strictObject({ topic: calendar, ...head, ...unavailable }),
]).refine((e) => Buffer.byteLength(JSON.stringify(e), 'utf8') <= MAX_TOPIC_BYTES, 'topic over its size limit');
export type TopicEnvelope = z.infer<typeof TopicEnvelopeSchema>;

export const TOPICS = ['weather', 'calendar'] as const;
export type Topic = (typeof TOPICS)[number];

/** What a publisher supplies: the envelope less what the store stamps. */
type Stamped = 'version' | 'publisher' | 'revision';
export type TopicContent = TopicEnvelope extends infer E ? (E extends TopicEnvelope ? Omit<E, Stamped> : never) : never;

/** UTC to the second, as the contract writes it. */
export const utcSeconds = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
