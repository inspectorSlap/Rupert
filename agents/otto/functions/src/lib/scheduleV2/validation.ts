import { IANAZone } from 'luxon';
import { z } from 'zod';
import { ServiceError } from '../errors';
import { insertedBlockId } from './compile';

export { insertedBlockId };

const frameIds = ['school', 'open', 'friday', 'sunday'] as const;
const frameId = z.enum(frameIds);
const weekday = z.literal([0, 1, 2, 3, 4, 5, 6]);
const weekdayKey = z.enum(['0', '1', '2', '3', '4', '5', '6']);
const clock = z.string().length(5).regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Expected a 24-hour HH:mm time.');
const id = z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/, 'Invalid schedule ID or tag.')
  .refine(value => value.trim() === value, 'Invalid schedule ID or tag.');
const label = z.string().trim().min(1).max(256);
const detail = z.string().max(2048);
const duration = z.int().min(1).max(1440);
const offset = z.int().min(0).max(1440);
const direction = z.enum(['before', 'after']);
const phaseKind = z.enum(['getready', 'school', 'rec', 'hw', 'dinner', 'sport', 'evening', 'bed', 'free']);
const zone = z.string().max(128).refine(IANAZone.isValidZone, 'Expected a valid IANA timezone.');

export const scheduleDate = z.string().length(10).regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD.').refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'Expected a real calendar date.');

function unique<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

const ids = z.array(id).refine(unique, 'Duplicate ID or tag.');
const prep = z.strictObject({
  prepBuffer: offset.optional(), travelBuffer: offset.optional(), prep: detail.optional(), confirm: z.boolean().optional(),
  tasks: z.array(z.strictObject({ id, label, hint: detail.optional() }))
    .refine(tasks => unique(tasks.map(t => t.id)), 'Duplicate prep task ID.').optional(),
});
const ordering = z.strictObject({
  after: ids.optional(), before: ids.optional(),
  ambiguous: z.strictObject({ with: id, default: direction }).optional(),
});
const bound = z.union([clock, id]);
const placement = z.union([
  z.strictObject({ at: clock }),
  z.strictObject({ prefer: clock }),
  z.strictObject({ afterWake: offset }),
  z.strictObject({ after: id, gap: offset.optional() }),
  z.strictObject({ endBefore: id, gap: offset.optional() }),
  z.strictObject({ beforeSleep: offset }),
  z.strictObject({ window: z.tuple([bound, bound]) }),
]);
const move = z.enum(['fixed', 'bumpable', 'optional', 'compressible']);
const block = z.strictObject({
  id, label, kind: phaseKind, tag: id, frame: frameId.optional(),
  duration, minDuration: duration.optional(), move,
  bumpBias: z.enum(['earlier', 'later']).optional(), place: placement, order: ordering.optional(),
  detail: detail.optional(), prep: prep.optional(),
  satisfyBy: z.array(z.enum(['time', 'kid', 'caregiver'])).refine(unique, 'Duplicate satisfaction source.').optional(),
}).refine(value => value.minDuration === undefined || value.minDuration <= value.duration, 'Minimum duration exceeds duration.');
const anchor = z.strictObject({
  id, label, tag: id, frame: frameId.optional(), role: z.enum(['wake', 'sleep', 'block']),
  at: clock, end: clock.optional(),
}).refine(value => value.role !== 'block' || (value.end !== undefined && value.at < value.end), 'Block anchor needs an end after its start.');

const frame = z.strictObject({
  id: frameId, wake: clock, sleep: clock, anchors: z.array(anchor), blocks: z.array(block),
}).refine(value => value.wake < value.sleep, 'Frame sleep must follow wake.');
const baseline = z.strictObject({
  frames: z.record(frameId, frame), dayFrame: z.record(weekdayKey, frameId),
  tokenPolicy: z.strictObject({ bedtimeMinutesPerToken: offset, bedtimeMaxBonus: offset }).optional(),
});

const fixture = z.strictObject({
  id, label, kind: phaseKind, tag: id, duration,
  recur: z.strictObject({ days: z.array(weekday).min(1).max(7).refine(unique, 'Duplicate recurrence day.'), pick: z.enum(['one', 'all']).optional() }),
  at: z.union([clock, z.literal('varies')]).optional(),
  detail: detail.optional(), prep: prep.optional(), order: ordering.optional(),
  bump: z.strictObject({ before: ids.optional(), after: ids.optional() }).optional(),
  aftercare: ids.optional(), makeup: z.strictObject({ day: weekday, at: clock }).optional(),
});
const occurrence = z.strictObject({ fixtureId: id, date: scheduleDate, at: clock.optional(), skip: z.boolean().optional() });
const target = z.union([z.strictObject({ tag: id }), z.strictObject({ id }), z.strictObject({ frame: frameId })]);
const effect = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('setFrame'), frame: frameId }),
  z.strictObject({ op: z.literal('adjustSchool'), start: clock.optional(), end: clock.optional(), wake: clock.optional() })
    .refine(value => (value.start || value.end || value.wake) && (!value.start || !value.end || value.start < value.end), 'Invalid school adjustment.'),
  z.strictObject({ op: z.literal('replace'), target, with: block }),
  z.strictObject({ op: z.literal('cancel'), target }),
  z.strictObject({ op: z.literal('insert'), block }),
]);
const oneoff = z.strictObject({
  id, date: scheduleDate, label, source: z.enum(['manual', 'calendar']).optional(),
  calendarUid: z.string().min(1).max(1024).optional(), kind: z.literal('note').optional(),
  scope: z.enum(['day', 'week']).optional(), ops: z.array(effect),
}).refine(value => value.kind === 'note' ? value.ops.length === 0 : value.scope === undefined && value.ops.length > 0,
  'A note has no effects. Only notes can have a scope.');

export const SCHEDULE_TIERS = ['tz', 'baseline', 'fixtures', 'occurrences', 'oneoffs'] as const;
const sourceSchema = z.strictObject({
  tz: zone, baseline: baseline.nullable(), fixtures: z.array(fixture), occurrences: z.array(occurrence), oneoffs: z.array(oneoff),
});
export type ScheduleSource = z.infer<typeof sourceSchema>;
export type SchedulePatch = Partial<ScheduleSource>;
const patchSchema = sourceSchema.extend({ baseline }).partial().extend({ expectedRevision: z.int().nonnegative() })
  .refine(input => SCHEDULE_TIERS.some(tier => input[tier] !== undefined), 'Send at least one schedule tier.');
export type SetScheduleInput = z.infer<typeof patchSchema>;

function parsed<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join('.');
  throw new ServiceError('invalid-argument', `${path ? `${path}: ` : ''}${issue?.message ?? 'Invalid schedule.'}`);
}

export function parseSchedulePatch(input: unknown): SetScheduleInput {
  return parsed(patchSchema, input);
}

/**
 * Removing a fixture takes its dependants with it: its occurrences, and one-off effects that target it
 * by ID (or by a tag nothing else carries). A one-off left with no effects goes too. Returns the tiers
 * it changed, so a single-tier edit (just the fixtures) is not rejected for what it implies.
 */
export function cascadeFixtureRemoval(previous: ScheduleSource, next: ScheduleSource): { source: ScheduleSource; changed: ('occurrences' | 'oneoffs')[] } {
  const kept = new Set(next.fixtures.map(f => f.id));
  const gone = previous.fixtures.filter(f => !kept.has(f.id));
  if (!gone.length) return { source: next, changed: [] };
  const goneIds = new Set(gone.map(f => f.id));
  const liveTags = new Set<string>([
    ...next.fixtures.map(f => f.tag),
    ...Object.values(next.baseline?.frames ?? {}).flatMap(f => [...f.anchors, ...f.blocks].map(i => i.tag)),
    ...next.oneoffs.flatMap(o => o.ops.flatMap(op => op.op === 'insert' ? [op.block.tag] : op.op === 'replace' ? [op.with.tag] : [])),
  ]);
  const goneTags = new Set(gone.map(f => f.tag).filter(tag => !liveTags.has(tag)));
  const changed: ('occurrences' | 'oneoffs')[] = [];
  const occurrences = next.occurrences.filter(o => !goneIds.has(o.fixtureId));
  if (occurrences.length !== next.occurrences.length) changed.push('occurrences');
  const hitsGone = (op: ScheduleSource['oneoffs'][number]['ops'][number]) => (op.op === 'cancel' || op.op === 'replace') &&
    (('id' in op.target && goneIds.has(op.target.id)) || ('tag' in op.target && goneTags.has(op.target.tag)));
  let oneoffsChanged = false;
  const oneoffs = next.oneoffs.flatMap(o => {
    if (!o.ops.some(hitsGone)) return [o];
    oneoffsChanged = true;
    const ops = o.ops.filter(op => !hitsGone(op));
    return ops.length ? [{ ...o, ops }] : [];
  });
  if (oneoffsChanged) changed.push('oneoffs');
  return { source: { ...next, occurrences, oneoffs }, changed };
}

type Item = { id: string; tag: string };
function validateReferences(source: ScheduleSource): string | undefined {
  const frames = source.baseline?.frames;
  const itemIds = new Set<string>();
  const tags = new Set<string>();
  // Each item with the ID it compiles under and, for a one-off's blocks, the raw-to-scoped IDs of the
  // blocks that one-off inserts (a raw ID resolves only inside its own one-off; see compile.ts).
  const orderingItems: { id: string; order?: z.infer<typeof ordering>; place?: z.infer<typeof placement>; alias?: Map<string, string> }[] = [];
  const add = (item: Item) => { itemIds.add(item.id); tags.add(item.tag); };
  if (frames) {
    for (const name of frameIds) {
      const f = frames[name];
      if (f.id !== name) return `Frame ${name} has a mismatched ID.`;
      const members = [...f.anchors, ...f.blocks];
      if (!unique(members.map(item => item.id))) return `Duplicate block or anchor ID in frame ${name}.`;
      if (members.some(item => item.frame !== undefined && item.frame !== name)) return `Invalid membership in frame ${name}.`;
      members.forEach(add);
      orderingItems.push(...f.blocks);
    }
  }

  if (!unique(source.fixtures.map(item => item.id))) return 'Duplicate fixture ID.';
  const fixtures = new Map(source.fixtures.map(item => [item.id, item]));
  if (source.fixtures.some(item => itemIds.has(item.id))) return 'A fixture ID conflicts with a baseline block or anchor.';
  source.fixtures.forEach(add);
  if (source.fixtures.some(item => [...item.bump?.before ?? [], ...item.bump?.after ?? [], ...item.aftercare ?? []]
    .some(ref => !tags.has(ref)))) return 'Fixture refers to an unknown bump or aftercare tag.';
  orderingItems.push(...source.fixtures);
  if (!unique(source.occurrences.map(item => `${item.fixtureId}:${item.date}`))) return 'Duplicate occurrence for a fixture and date.';
  if (source.occurrences.some(item => !fixtures.has(item.fixtureId))) return 'Occurrence refers to an unknown fixture.';

  if (!unique(source.oneoffs.map(item => item.id))) return 'Duplicate one-off ID.';
  const insertedByDate = new Map<string, Set<string>>();
  const adjustments = new Map<string, { frame?: z.infer<typeof frameId>; school?: Extract<z.infer<typeof effect>, { op: 'adjustSchool' }> }>();
  for (const entry of source.oneoffs) {
    const alias = new Map(entry.ops.flatMap(op => op.op === 'insert' ? [[op.block.id, insertedBlockId(entry.id, op.block.id)] as const] : []));
    for (const op of entry.ops) {
      if (op.op === 'insert' || op.op === 'replace') {
        const item = op.op === 'insert' ? op.block : op.with;
        // An inserted block's ID is its one-off's (insertedBlockId), so "Dinner" or a second
        // "Swimming" never collides with the baseline; a replacement keeps its own ID.
        const effectiveId = op.op === 'insert' ? insertedBlockId(entry.id, item.id) : item.id;
        const existing = insertedByDate.get(entry.date) ?? new Set<string>();
        if (existing.has(effectiveId)) return 'Duplicate inserted or replaced block ID on one date.';
        existing.add(effectiveId);
        insertedByDate.set(entry.date, existing);
        orderingItems.push({ ...item, id: effectiveId, alias });
      }
      if (op.op === 'adjustSchool' || op.op === 'setFrame') {
        if (!frames) return 'Cannot adjust or replace a frame without a baseline.';
        const change = adjustments.get(entry.date) ?? {};
        if (op.op === 'setFrame') {
          if (change.frame) return 'Duplicate frame adjustment on one date.';
          change.frame = op.frame;
        } else {
          if (change.school) return 'Duplicate school adjustment on one date.';
          change.school = op;
        }
        adjustments.set(entry.date, change);
      }
    }
  }
  for (const [date, change] of adjustments) {
    const schedule = source.baseline!;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const selected = schedule.frames[change.frame ?? schedule.dayFrame[String(weekday) as keyof typeof schedule.dayFrame]];
    const adjusted = change.school;
    if (!adjusted) continue;
    if (adjusted.wake && adjusted.wake >= selected.sleep) return 'Adjusted wake must precede sleep.';
    if (adjusted.start || adjusted.end) {
      // A school adjustment on a date with no school (a holiday frame, or one later switched to
      // one) is a no-op, as the compiler treats it; it is checked only when there is school.
      const school = selected.anchors.find(a => a.role === 'block' && a.tag === 'school');
      if (school?.end && (adjusted.start ?? school.at) >= (adjusted.end ?? school.end)) {
        return 'Adjusted school end must follow start.';
      }
    }
  }
  const introduced = new Map<string, { ids: Set<string>; tags: Set<string> }>();
  for (const entry of source.oneoffs) {
    let earlier = introduced.get(entry.date);
    if (!earlier) {
      earlier = { ids: new Set<string>(), tags: new Set<string>() };
      introduced.set(entry.date, earlier);
    }
    for (const op of entry.ops) {
      if (op.op === 'cancel' || op.op === 'replace') {
        const ref = op.target;
        const known = 'id' in ref ? itemIds.has(ref.id) || earlier.ids.has(ref.id)
          : 'tag' in ref ? tags.has(ref.tag) || earlier.tags.has(ref.tag) : Boolean(frames?.[ref.frame]);
        if (!known) return 'One-off target refers to an unknown block, tag, or frame.';
      }
      if (op.op === 'insert' || op.op === 'replace') {
        const item = op.op === 'insert' ? op.block : op.with;
        // A cancel or replace may name an inserted block by its scoped ID or, for older callers, its raw one.
        if (op.op === 'insert') earlier.ids.add(insertedBlockId(entry.id, item.id));
        earlier.ids.add(item.id);
        earlier.tags.add(item.tag);
      }
    }
  }

  // Date-specific ambiguity/feasibility belongs to the compiler. These lookups
  // reject undeclared references, including accidental self-reference by ID.
  const known = new Set(['wake', 'sleep', ...itemIds, ...tags]);
  for (const entry of source.oneoffs) {
    for (const op of entry.ops) {
      if (op.op === 'insert' || op.op === 'replace') {
        const item = op.op === 'insert' ? op.block : op.with;
        known.add(op.op === 'insert' ? insertedBlockId(entry.id, item.id) : item.id);
        known.add(item.tag);
      }
    }
  }
  for (const item of orderingItems) {
    const { place, order, alias } = item;
    const references = [...order?.after ?? [], ...order?.before ?? []];
    if (order?.ambiguous) references.push(order.ambiguous.with);
    if (place && 'after' in place) references.push(place.after);
    if (place && 'endBefore' in place) references.push(place.endBefore);
    if (place && 'window' in place) references.push(...place.window.filter(value => !clock.safeParse(value).success));
    const resolved = references.map(ref => alias?.get(ref) ?? ref);
    if (resolved.some(ref => ref === item.id || !known.has(ref))) return `Invalid placement or ordering reference in ${item.id}.`;
    if (place && 'window' in place && place.window.every(value => clock.safeParse(value).success) && place.window[0] >= place.window[1]) {
      return `Window end must follow start in ${item.id}.`;
    }
  }
  return undefined;
}

export function validateScheduleSource(input: unknown): ScheduleSource {
  const source = parsed(sourceSchema, input);
  const error = validateReferences(source);
  if (error) throw new ServiceError('invalid-argument', error);
  return source;
}
