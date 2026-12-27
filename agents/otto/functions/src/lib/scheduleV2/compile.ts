/**
 * Otto Schedule v2 resolver — compileDay.
 *
 * PURE and DETERMINISTIC: same inputs → same itinerary. Not an optimizer — a fixed,
 * explainable pipeline. Runs server-side (cache the day) and, later, on the kiosk for
 * instant reflow on a completion/flip. Output is the existing kiosk `Phase[]`.
 *
 * Keep the routine's canonical sequence where hard dependencies and walls allow it.
 * If packing, compression and optional drops cannot fit a block, report the blocked placement.
 */
import type { Phase, PhaseKind } from '../types';
import type {
  Anchor,
  Baseline,
  Block,
  DayState,
  Effect,
  Fixture,
  Flag,
  Itinerary,
  Occurrence,
  OneOff,
  Ordering,
  TargetRef,
  Weekday,
} from './types';

const toMin = (s: string): number => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
/** A valid clock time in minutes, or null — so one bad "HH:mm" can't corrupt the day. */
const okMin = (s: string): number | null => {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s) ? toMin(s) : null;
};
const toHHMM = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export const dateKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Week helpers for fixture RELOCATION: an occurrence on a non-recur day moves the
// fixture there that week (and drops its recur-day instance for that week).
const parseKey = (k: string): Date => new Date(`${k}T00:00:00`);
const weekdayOfKey = (k: string): Weekday => parseKey(k).getDay() as Weekday;
const weekStartKey = (k: string): string => {
  const d = parseKey(k);
  d.setDate(d.getDate() - d.getDay());
  return dateKey(d);
};

const prepTravel = (b: { prep?: { prepBuffer?: number; travelBuffer?: number } }): number =>
  (b.prep?.prepBuffer ?? 0) + (b.prep?.travelBuffer ?? 0);

/**
 * The ID an inserted block gets: scoped to its one-off, so it can never collide with a baseline block,
 * a fixture, or another one-off's insert ("Dinner", a second "Swimming"). Idempotent.
 */
export function insertedBlockId(oneoffId: string, blockId: string): string {
  const prefix = `${oneoffId}:`;
  return blockId.startsWith(prefix) ? blockId : `${prefix}${blockId}`;
}

/** A one-off's block with its raw references to blocks that same one-off inserts made scoped. */
function withAliases(block: Block, alias: Map<string, string>): Block {
  if (!alias.size) return block;
  const r = (id: string) => alias.get(id) ?? id;
  const place = block.place;
  const nextPlace: Block['place'] = !place ? place
    : 'after' in place ? { ...place, after: r(place.after) }
    : 'endBefore' in place ? { ...place, endBefore: r(place.endBefore) }
    : 'window' in place ? { window: [r(place.window[0]), r(place.window[1])] as [string, string] }
    : place;
  const order = block.order && {
    ...block.order,
    ...(block.order.after ? { after: block.order.after.map(r) } : {}),
    ...(block.order.before ? { before: block.order.before.map(r) } : {}),
    ...(block.order.ambiguous ? { ambiguous: { ...block.order.ambiguous, with: r(block.order.ambiguous.with) } } : {}),
  };
  return { ...block, place: nextPlace, ...(order ? { order } : {}) };
}

function matches(item: { id: string; tag: string; frame?: string }, t: TargetRef): boolean {
  if ('tag' in t) return item.tag === t.tag;
  if ('id' in t) return item.id === t.id;
  if ('frame' in t) return item.frame === t.frame;
  return false;
}

/** A fixed span on the clock (school block, a fixture, an at-pinned block). */
interface Wall {
  id: string;
  label: string;
  kind: PhaseKind;
  tag: string;
  phaseStart: number; // the emitted Phase start (the event itself)
  endM: number;
  busyStart: number; // phaseStart − prep − travel (get-ready/travel is reserved, not schedulable)
  /**
   * HARD = a real-world commitment (a school anchor or a fixture). At-pinned *blocks*
   * (the morning get-ready, a fixed-time dinner) are fixed-time for PLACEMENT but are still
   * soft goals, so they carry hard:false and keep their block semantics below.
   */
  hard: boolean;
  goal?: boolean; // soft goal that persists as "waiting" (at-pinned blocks only)
  selfDone?: boolean; // "already did it" swipe (at-pinned blocks only)
  confirm?: boolean; // blocking lock (at-pinned blocks only)
  detail?: string;
  prep?: Block['prep'];
  bump?: Fixture['bump'];
  order?: Ordering; // carries the fixture's ambiguous relationship (for the flip)
  aftercare?: string[]; // tags pulled to immediately after this wall (a sport → shower)
  canMakeup?: boolean; // the fixture has a makeup day → kiosk offers "skip → makeup"
}

interface Working {
  block: Block;
  startM: number;
  endM: number;
  dur: number;
}

const ANCHOR_KIND: Record<string, PhaseKind> = { school: 'school' };

function fixtureToWall(fx: Fixture, atM: number): Wall {
  return {
    id: fx.id,
    label: fx.label,
    kind: fx.kind,
    tag: fx.tag,
    phaseStart: atM,
    endM: atM + fx.duration,
    busyStart: atM - prepTravel(fx),
    hard: true, // a fixture is an external commitment — a hard wall
    detail: fx.detail,
    prep: fx.prep,
    bump: fx.bump,
    order: fx.order,
    aftercare: fx.aftercare,
    canMakeup: fx.makeup != null,
  };
}

/**
 * Compile one date into an itinerary.
 * @param occurrences all occurrences (filtered to the date inside)
 * @param oneoffs all one-offs (filtered to the date inside)
 */
export function compileDay(
  baseline: Baseline,
  fixtures: Fixture[],
  occurrences: Occurrence[],
  oneoffs: OneOff[],
  state: DayState,
  date: Date,
): Itinerary {
  const key = dateKey(date);
  const flags: Flag[] = [];
  const today = oneoffs.filter((o) => o.date === key);
  const ops: Effect[] = today.flatMap((o) => o.ops);
  // An inserted block takes its one-off's scoped ID (insertedBlockId). Inside that one-off, its raw ID
  // still names it (placement, ordering, cancel/replace targets); from anywhere else, use the scoped
  // ID. A cancel/replace, done or skip by a raw ID still finds it, for callers and state written before.
  const rawIds = new Map<string, string>();
  const opOneoff = new Map<Effect, string>();
  const aliases = new Map<string, Map<string, string>>();
  for (const o of today) {
    const alias = new Map<string, string>();
    for (const op of o.ops) {
      opOneoff.set(op, o.id);
      if (op.op === 'insert') alias.set(op.block.id, insertedBlockId(o.id, op.block.id));
    }
    aliases.set(o.id, alias);
  }

  // 1. Frame.
  const frameId = (ops.find((o) => o.op === 'setFrame') as Extract<Effect, { op: 'setFrame' }> | undefined)?.frame ??
    baseline.dayFrame[String(date.getDay())] ??
    'open';
  const frame = baseline.frames[frameId];
  if (!frame) return { phases: [], flags: [{ code: 'infeasible', message: `no frame "${frameId}"` }] };

  let wakeM = toMin(frame.wake);
  let sleepM = toMin(frame.sleep);
  // Reward economy (pipe): tokens earned today push lights-out later, capped. Inert when
  // no tokenPolicy is set, so bedtime never moves until the feature is deliberately on.
  const tp = baseline.tokenPolicy;
  if (tp && state.tokens && state.tokens > 0) {
    sleepM += Math.min(state.tokens * tp.bedtimeMinutesPerToken, tp.bedtimeMaxBonus);
  }

  // 2. Walls from anchors (school block), reshaped by adjustSchool.
  const adj = ops.find((o) => o.op === 'adjustSchool') as Extract<Effect, { op: 'adjustSchool' }> | undefined;
  let anchors: Anchor[] = frame.anchors.map((a) => ({ ...a }));
  if (adj) {
    const school = anchors.find((a) => a.role === 'block' && a.tag === 'school');
    if (school) {
      if (adj.start) school.at = adj.start;
      if (adj.end) school.end = adj.end;
    }
    if (adj.wake) wakeM = toMin(adj.wake);
  }

  // 3. Blocks = frame routine, then L2 replace/cancel/insert, then drop completed.
  let blocks: Block[] = frame.blocks.map((b) => ({ ...b }));
  const hit = (b: Block, target: TargetRef, alias: Map<string, string>) =>
    matches(b, 'id' in target ? { id: alias.get(target.id) ?? target.id } : target) ||
    ('id' in target && rawIds.get(b.id) === target.id);
  for (const op of ops) {
    const alias = aliases.get(opOneoff.get(op)!) ?? new Map<string, string>();
    if (op.op === 'cancel') {
      blocks = blocks.filter((b) => !hit(b, op.target, alias));
      anchors = anchors.filter((a) => !matches(a, op.target));
    } else if (op.op === 'replace') {
      blocks = blocks.filter((b) => !hit(b, op.target, alias));
      blocks.push(withAliases(op.with, alias));
    } else if (op.op === 'insert') {
      const id = alias.get(op.block.id)!;
      rawIds.set(id, op.block.id);
      blocks.push({ ...withAliases(op.block, alias), id });
    }
  }
  // Done AND skipped both drop + re-compact (done = completed early, skipped = explicitly
  // passed). The difference is only the recorded outcome; the day reflows the same way.
  // An inserted block's raw ID still counts, so state written before IDs were scoped applies.
  const gone = new Set<string>([...state.done, ...(state.skipped ?? [])]);
  const isGone = (b: Block) => gone.has(b.id) || (rawIds.has(b.id) && gone.has(rawIds.get(b.id)!));
  const removed = blocks.filter(isGone);
  blocks = blocks.filter((b) => !isGone(b));

  // 4. Walls: school-block anchors + fixture occurrences + at-pinned blocks. Flex = the rest.
  const walls: Wall[] = [];
  for (const a of anchors) {
    if (a.role === 'block' && a.end) {
      const s = okMin(a.at);
      const e = okMin(a.end);
      if (s != null && e != null) walls.push({ id: a.id, label: a.label, kind: ANCHOR_KIND[a.tag] ?? 'school', tag: a.tag, phaseStart: s, endM: e, busyStart: s, hard: true });
    }
  }
  // Fixtures materialize on their recurring weekdays; a per-date Occurrence overrides
  // the time or skips it. A fixed-time fixture (at ≠ 'varies') appears without any
  // occurrence; a 'varies' fixture needs one to know the time.
  const dow = date.getDay() as Weekday;
  const wkStart = weekStartKey(key);
  for (const fx of fixtures) {
    const occToday = occurrences.find((o) => o.fixtureId === fx.id && o.date === key);
    const isRecurDay = fx.recur.days.includes(dow);
    // A same-week occurrence on a NON-recur day RELOCATES the fixture there this week,
    // dropping its recur-day instance(s). An occurrence ON a recur day just retimes/skips it.
    const relocatedThisWeek = occurrences.some((o) =>
      o.fixtureId === fx.id && !o.skip && o.date !== key &&
      weekStartKey(o.date) === wkStart && !fx.recur.days.includes(weekdayOfKey(o.date)),
    );

    let placed: boolean;
    if (occToday) placed = !occToday.skip;            // explicit placement here (recur or moved-to day)
    else if (isRecurDay) placed = !relocatedThisWeek; // normal recur, unless moved away this week
    else placed = false;
    if (!placed) continue;

    const at = occToday?.at ?? (fx.at && fx.at !== 'varies' ? fx.at : undefined);
    if (!at) {
      if (occToday) flags.push({ code: 'infeasible', message: `${fx.label}: no time set for ${key}` });
      continue;
    }
    const atM = okMin(at);
    if (atM == null) {
      flags.push({ code: 'infeasible', message: `${fx.label}: bad time "${at}"` });
      continue;
    }
    walls.push(fixtureToWall(fx, atM));
  }
  const flex: Block[] = [];
  for (const b of blocks) {
    if (b.place && 'at' in b.place) {
      const s = okMin(b.place.at);
      if (s == null) {
        // A bad clock time (e.g. a mistyped one-off) — skip it, don't let NaN corrupt the flow.
        flags.push({ code: 'infeasible', message: `${b.label}: bad time "${b.place.at}"` });
        continue;
      }
      // An at-pinned BLOCK is time-fixed for placement but keeps its soft-goal semantics
      // (the morning get-ready, a fixed-time dinner) — not a hard wall.
      walls.push({ id: b.id, label: b.label, kind: b.kind, tag: b.tag, phaseStart: s, endM: s + b.duration, busyStart: s - prepTravel(b), hard: false, goal: blockWaits(b), selfDone: isSelfDone(b), confirm: b.prep?.confirm, detail: b.detail, prep: b.prep, order: b.order });
    } else {
      flex.push(b);
    }
  }
  walls.sort((a, b) => a.busyStart - b.busyStart);

  // 5. Build the hard references once, then try the normal, packed and compressed
  // layouts. A block required by another rule cannot disappear in the optional pass.
  const hard = hardConstraints(flex, walls, anchors, removed, wakeM, sleepM);
  const choices = state.choices ?? {};
  const run = (blocks: Block[], compress: Set<string>, pack: boolean) =>
    flow(blocks, walls, wakeM, sleepM, compress, choices, pack, hard);
  // A fallback layout must not trade a flagged overflow for silently moving wind-down to the
  // afternoon: hours away from a block's soft target cost about as much as a problem does.
  const penalty = (result: FlowResult) => 2 * (result.problems.length + Number(result.overflow)) + result.moved;
  let r = run(flex, new Set(), false);
  if (penalty(r)) {
    const choose = (candidate: FlowResult) => {
      if (penalty(candidate) < penalty(r)) r = candidate;
    };
    choose(run(flex, new Set(), true));
    const compress = new Set(flex.filter((b) => b.move === 'compressible' && b.minDuration != null).map((b) => b.id));
    if (penalty(r) && compress.size) choose(run(flex, compress, true));
    if (penalty(r)) {
      const required = flex.filter((b) => b.move !== 'optional' || hard.references.has(b.id));
      if (required.length < flex.length) choose(run(required, compress, true));
    }
  }
  flags.push(...hard.problems, ...r.problems);
  if (r.overflow) flags.push({ code: 'overflow', message: 'Too much scheduled — it runs past lights-out.' });
  const placed = r.placed;

  // 6. Emit Phase[] (walls + placed flex), sorted by start. Free-fill is the kiosk's job.
  const phases: Phase[] = [];
  for (const w of walls) phases.push(wallPhase(w));
  for (const p of placed) phases.push(blockPhase(p));
  phases.sort((a, b) => toMin(a.start) - toMin(b.start));

  return { phases, flags };
}

/* ─────────────────────────────── the flow ───────────────────────────────── */

interface TimeTarget {
  id: string;
  tag: string;
  label: string;
  span?: { start: number; end: number };
}

interface Precedence {
  before: TimeTarget;
  after: TimeTarget;
  gap: number;
}

interface HardConstraints {
  rules: Precedence[];
  limits: Map<string, { start?: number; end?: number; preferEnd?: number }>;
  references: Set<string>;
  invalid: Set<string>;
  problems: Flag[];
}

function hardConstraints(
  flex: Block[], walls: Wall[], anchors: Anchor[], removed: Block[], wakeM: number, sleepM: number,
): HardConstraints {
  const hard: HardConstraints = { rules: [], limits: new Map(), references: new Set(), invalid: new Set(), problems: [] };
  const fixed = walls.map((wall): TimeTarget => ({
    id: wall.id, label: wall.label, tag: wall.tag, span: { start: wall.phaseStart, end: wall.endM },
  }));
  const endpoints: TimeTarget[] = anchors.filter((a) => a.role !== 'block').map((anchor) => {
    const time = anchor.role === 'wake' ? wakeM : sleepM;
    return { ...anchor, span: { start: time, end: time } };
  });
  const targets: TimeTarget[] = [...flex, ...fixed, ...endpoints];

  function problem(item: TimeTarget, message: string) {
    hard.invalid.add(item.id);
    hard.problems.push({ code: 'infeasible', message: `${item.label}: ${message}` });
  }

  const byId = new Map<string, TimeTarget[]>();
  const byTag = new Map<string, TimeTarget[]>();
  for (const item of targets) {
    byId.set(item.id, [...(byId.get(item.id) ?? []), item]);
    byTag.set(item.tag, [...(byTag.get(item.tag) ?? []), item]);
  }
  for (const [id, items] of byId) {
    if (items.length > 1) problem(items[0], `duplicate schedule ID "${id}"`);
  }

  function resolve(item: TimeTarget, ref: string): TimeTarget | undefined {
    const matches = byId.get(ref) ?? byTag.get(ref) ?? [];
    if (matches.length === 1) {
      hard.references.add(matches[0].id);
      return matches[0];
    }
    if (matches.length > 1) {
      problem(item, `ambiguous reference "${ref}"`);
    } else if (!removed.some((entry) => entry.id === ref || entry.tag === ref)) {
      if (ref === 'wake' || ref === 'sleep') {
        const time = ref === 'wake' ? wakeM : sleepM;
        return { id: ref, tag: ref, label: ref, span: { start: time, end: time } };
      }
      problem(item, `missing reference "${ref}"`);
    }
    return undefined;
  }

  function link(before: TimeTarget, after: TimeTarget, gap: number, source: TimeTarget) {
    if (before.id === after.id) problem(source, 'cyclic reference to itself');
    else if (before.span && after.span) {
      if (before.span.end + gap > after.span.start) problem(source, `fixed times conflict between "${before.id}" and "${after.id}"`);
    } else hard.rules.push({ before, after, gap });
  }

  function order(item: TimeTarget, ordering: Ordering | undefined) {
    for (const ref of ordering?.after ?? []) {
      const target = resolve(item, ref);
      if (target) link(target, item, 0, item);
    }
    for (const ref of ordering?.before ?? []) {
      const target = resolve(item, ref);
      if (target) link(item, target, 0, item);
    }
  }

  for (const block of flex) {
    order(block, block.order);
    const place = block.place;
    if (!place) continue; // legacy blocks without a placement use the routine order
    const limit: { start?: number; end?: number; preferEnd?: number } = {};
    if ('after' in place) {
      const target = resolve(block, place.after);
      if (target) link(target, block, place.gap ?? 0, block);
    } else if ('endBefore' in place) {
      const target = resolve(block, place.endBefore);
      if (target) {
        link(block, target, place.gap ?? 0, block);
        if (target.span) limit.preferEnd = target.span.start - (place.gap ?? 0);
      }
    } else if ('window' in place) {
      const [lower, upper] = place.window;
      const start = okMin(lower);
      const end = okMin(upper);
      if (start != null) limit.start = start;
      else {
        const target = resolve(block, lower);
        if (target) link(target, block, 0, block);
      }
      if (end != null) limit.end = end;
      else {
        const target = resolve(block, upper);
        if (target) link(block, target, 0, block);
      }
    }
    hard.limits.set(block.id, limit);
  }
  walls.forEach((wall, index) => order(fixed[index], wall.order));
  return hard;
}

interface FlowResult {
  placed: Working[];
  overflow: boolean;
  problems: Flag[];
  /** How far soft-targeted blocks (prefer, beforeSleep) landed from their targets: 1 per hour-plus, 2 past three hours. */
  moved: number;
}

interface Constrained {
  block: Block;
  dur: number;
  notBefore: number;
  notAfter: number;
  prefer: number | null;
  /** The block's own soft target (place.prefer or beforeSleep), which a layout should not stray far from. */
  soft: number | null;
  aftercare: boolean;
  incoming: Precedence[];
  successors: number[];
}

/** Stable topological order over the routine's preferred segment order. */
function dependencyOrder(blocks: Constrained[]): Constrained[] {
  const degree = blocks.map((block) => block.incoming.filter((edge) => !edge.before.span).length);
  const ready = degree.flatMap((count, index) => count === 0 ? [index] : []);
  const ordered: Constrained[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => b - a);
    const block = blocks[ready.pop()!];
    ordered.push(block);
    for (const index of block.successors) {
      if (--degree[index] === 0) ready.push(index);
    }
  }
  return ordered;
}

function flow(
  flex: Block[],
  walls: Wall[],
  wakeM: number,
  sleepM: number,
  compress: Set<string>,
  choices: Record<string, 'before' | 'after'>,
  pack: boolean,
  hard: HardConstraints,
): FlowResult {
  // Aftercare: a fixture pulls a block (by tag) to right after it, ahead of other
  // post-fixture blocks (a sport → shower, before a bumped-late homework).
  const aftercareEnd = new Map<string, number>();
  for (const w of walls) for (const t of w.aftercare ?? []) aftercareEnd.set(t, Math.max(aftercareEnd.get(t) ?? 0, w.endM));

  // Segments = open gaps between the walls' busy spans. Used to ASSIGN blocks to a
  // side (a bump can legitimately reorder dinner-early / HW-late around a fixture).
  const sorted = [...walls].sort((a, b) => a.busyStart - b.busyStart);
  const segs: Array<{ start: number; end: number }> = [];
  let c = wakeM;
  for (const w of sorted) {
    if (w.busyStart > c) segs.push({ start: c, end: w.busyStart });
    c = Math.max(c, w.endM);
  }
  if (c < sleepM) segs.push({ start: c, end: sleepM });
  if (segs.length === 0) segs.push({ start: wakeM, end: sleepM });

  // 1. constrain each block.
  const constrained: Constrained[] = flex.map((b) => {
    const dur = compress.has(b.id) ? b.minDuration ?? b.duration : b.duration;
    const limit = hard.limits.get(b.id);
    let notBefore = Math.max(wakeM, limit?.start ?? wakeM);
    let notAfter = Math.min(sleepM, limit?.end ?? sleepM);
    let prefer = limit?.preferEnd != null ? limit.preferEnd - dur : null;
    const pl = b.place;
    if (pl && 'prefer' in pl) prefer = toMin(pl.prefer);
    else if (pl && 'afterWake' in pl) notBefore = Math.max(notBefore, wakeM + pl.afterWake);
    else if (pl && 'beforeSleep' in pl) prefer = sleepM - pl.beforeSleep;
    for (const rule of hard.rules) {
      if (rule.before.id === b.id && rule.after.span) notAfter = Math.min(notAfter, rule.after.span.start - rule.gap);
      if (rule.after.id === b.id && rule.before.span) notBefore = Math.max(notBefore, rule.before.span.end + rule.gap);
    }
    // How each wall displaces this block. Precedence: a fixture's explicit `bump` (per
    // tag) > a runtime flip on an ambiguous pair > the block's own default bumpBias.
    for (const w of walls) {
      const explicitBefore = w.bump?.before?.includes(b.tag) ?? false;
      const explicitAfter = w.bump?.after?.includes(b.tag) ?? false;
      if (explicitBefore) notAfter = Math.min(notAfter, w.busyStart); // forced before the fixture
      if (explicitAfter) notBefore = Math.max(notBefore, w.endM); // forced past the fixture
      const amb = w.order?.ambiguous;
      const isAmb = !!amb && (amb.with === b.id || amb.with === b.tag);
      if (!explicitBefore && !explicitAfter && isAmb && amb) {
        // "the fixture goes {eff} the with-block": before ⇒ with-block AFTER it; after ⇒ with-block BEFORE (early).
        const eff = choices[`${w.id}~${amb.with}`] ?? amb.default;
        if (eff === 'before') notBefore = Math.max(notBefore, w.endM);
        else notAfter = Math.min(notAfter, w.busyStart);
      } else if (!explicitBefore && !explicitAfter) {
        // No explicit opinion → the block's OWN default direction, but only when its
        // natural slot actually collides with this wall (else it's placed normally).
        const natural = prefer ?? notBefore;
        if (natural < w.endM && natural + dur > w.busyStart) {
          if ((b.bumpBias ?? 'later') === 'earlier' && notBefore + dur <= w.busyStart) notAfter = Math.min(notAfter, w.busyStart);
          else if (w.endM + dur <= notAfter) notBefore = Math.max(notBefore, w.endM);
          // Can't go past the wall (an evening event running past lights-out): end at the wall's
          // start instead of jumping to wherever the day has room.
          else if (notBefore + dur <= w.busyStart) notAfter = Math.min(notAfter, w.busyStart);
        }
      }
    }
    // Aftercare wins over bias: pin to right after the fixture, flag to sort first.
    const acEnd = aftercareEnd.get(b.tag);
    if (acEnd != null) {
      notBefore = Math.max(notBefore, acEnd);
      prefer = acEnd;
    }
    const soft = pl && 'prefer' in pl ? toMin(pl.prefer) : pl && 'beforeSleep' in pl ? sleepM - pl.beforeSleep : null;
    return { block: b, dur, notBefore, notAfter, prefer, soft, aftercare: acEnd != null, incoming: [], successors: [] };
  });

  // 2. assign each block to a segment (honoring notBefore/notAfter, then its target).
  const bySeg: Constrained[][] = segs.map(() => []);
  for (const cst of constrained) {
    // where it wants to sit, clamped into its feasible window [notBefore, notAfter−dur].
    // Packing ignores the soft target → earliest feasible (consumes free time).
    const desired = pack ? cst.notBefore : cst.prefer ?? cst.notBefore;
    const target = Math.max(cst.notBefore, Math.min(desired, cst.notAfter - cst.dur));
    let idx = segs.findIndex((s) => s.end > cst.notBefore && s.start < cst.notAfter && s.start <= target && target < s.end);
    if (idx < 0) idx = segs.findIndex((s) => s.end > cst.notBefore && s.start < cst.notAfter);
    if (idx < 0) idx = segs.length - 1;
    bySeg[idx].push(cst);
  }

  // Aftercare blocks sort to the FRONT of their segment (stable → canonical among ties),
  // so a sport's shower lands before a homework bumped into the same evening.
  for (const bucket of bySeg) bucket.sort((a, b) => (a.aftercare === b.aftercare ? 0 : a.aftercare ? -1 : 1));

  // Hard edges can override canonical order. Retain segment and aftercare priority
  // among otherwise ready blocks, then propagate deadline slack backward on the DAG.
  const ranked = bySeg.flat();
  const indexes = new Map(ranked.map((entry, index) => [entry.block.id, index]));
  for (const rule of hard.rules) {
    if (rule.before.span || rule.after.span) continue;
    const before = indexes.get(rule.before.id);
    const after = indexes.get(rule.after.id);
    if (before == null || after == null) continue;
    ranked[before].successors.push(after);
    ranked[after].incoming.push(rule);
  }
  const ordered = dependencyOrder(ranked);
  const placed: Working[] = [];
  const problems: Flag[] = [];
  const visited = new Set(ordered.map((entry) => entry.block.id));
  const blocked = ranked.filter((entry) => !visited.has(entry.block.id));
  if (blocked.length) problems.push({
    code: 'infeasible',
    message: `Cyclic placement dependencies block: ${blocked.map((entry) => entry.block.id).join(', ')}`,
  });

  for (const entry of [...ordered].reverse()) {
    for (const rule of entry.incoming) {
      const predecessor = ranked[indexes.get(rule.before.id)!];
      predecessor.notAfter = Math.min(predecessor.notAfter, entry.notAfter - entry.dur - rule.gap);
    }
  }

  let cursor = wakeM;
  let overflow = false;
  let moved = 0;
  const endOf = new Map<string, number>();
  // Blocks caught in a dependency cycle (flagged above) are placed last, without those rules, unless optional.
  const placing = [...ordered, ...blocked.filter((entry) => entry.block.move !== 'optional').map((entry) => ({ ...entry, incoming: [] }))];
  for (const entry of placing) {
    const { block, dur, notAfter, prefer, soft } = entry;
    // A block whose own references are broken (already flagged) or whose predecessor could not be placed
    // is dropped only if optional; anything else is placed without that rule, flagged.
    if (hard.invalid.has(block.id) && block.move === 'optional') continue;
    const missing = entry.incoming.filter((rule) => !endOf.has(rule.before.id));
    if (missing.length) {
      if (block.move === 'optional') {
        problems.push({ code: 'infeasible', message: `${block.label}: predecessor "${missing[0].before.id}" could not be placed` });
        continue;
      }
      problems.push({ code: 'infeasible', message: `${block.label}: placed without its predecessor "${missing[0].before.id}", which could not be placed` });
    }
    const placedBefore = hard.invalid.has(block.id) ? [] : entry.incoming.filter((rule) => endOf.has(rule.before.id));
    const notBefore = Math.max(entry.notBefore, ...placedBefore.map((rule) => endOf.get(rule.before.id)! + rule.gap));
    const desired = !pack && prefer != null ? Math.min(prefer, notAfter - dur) : notBefore;
    let start = Math.max(cursor, notBefore, desired);
    for (const wall of sorted) {
      if (start < wall.endM && start + dur > wall.busyStart) start = wall.endM;
    }
    const end = start + dur;
    if (end > notAfter) {
      // Only an optional block may be dropped. Anything fixed, bumpable or compressible stays on the
      // day where it lands (past lights-out with the overflow flag, as before) so it is never lost.
      if (block.move === 'optional') {
        if (end > sleepM) overflow = true;
        problems.push({ code: 'infeasible', message: `${block.label}: cannot fit inside its placement constraints` });
        continue;
      }
      if (end > sleepM) overflow = true;
      else problems.push({ code: 'infeasible', message: `${block.label}: runs past its placement constraints` });
    }
    placed.push({ block, startM: start, endM: end, dur });
    if (soft != null) {
      const away = Math.abs(start - soft);
      moved += away > 180 ? 2 : away > 60 ? 1 : 0;
    }
    endOf.set(block.id, end);
    cursor = end;
  }
  return { placed, overflow, problems, moved };
}

/* ─────────────────────────────── emit Phase ─────────────────────────────── */

function wallPhase(w: Wall): Phase {
  return {
    id: w.id,
    label: w.label,
    kind: w.kind,
    start: toHHMM(w.phaseStart),
    end: toHHMM(w.endM),
    ...(w.hard ? { hard: true } : {}), // only anchors/fixtures are hard walls
    ...(w.detail ? { detail: w.detail } : {}),
    ...(w.confirm ? { confirm: true } : {}),
    ...(w.selfDone ? { selfDone: true } : {}),
    ...(w.goal ? { goal: true } : {}),
    ...(w.canMakeup ? { canMakeup: true } : {}),
    ...prepFields(w.prep),
  };
}

function blockPhase(p: Working): Phase {
  const b = p.block;
  return {
    id: b.id,
    label: b.label,
    kind: b.kind,
    start: toHHMM(p.startM),
    end: toHHMM(p.endM),
    ...(b.detail ? { detail: b.detail } : {}),
    ...(b.prep?.confirm ? { confirm: true } : {}),
    ...(isSelfDone(b) ? { selfDone: true } : {}),
    ...(blockWaits(b) ? { goal: true } : {}),
    ...prepFields(b.prep),
  };
}

/**
 * Whether this soft block is a GOAL that PERSISTS as "⏳ waiting" past its window until
 * the child completes it (get-ready, homework, shower, dinner, reading, wind-down) — vs. a
 * fixed ambient beat (wake up, breakfast) that passes quietly. A goal has a checklist, a
 * confirm-lock, or is movable (bumpable/compressible/optional). Kid/caregiver-driven only.
 * Server-side policy (prime directive #1); mirror of the kiosk compile — keep in sync.
 */
function blockWaits(b: Block): boolean {
  const hasTasks = (b.prep?.tasks?.length ?? 0) > 0;
  if (hasTasks || b.prep?.confirm) return true;
  const kidish = (b.satisfyBy ?? ['time', 'kid']).some((s) => s === 'kid' || s === 'caregiver');
  return kidish && b.move !== 'fixed';
}

/**
 * Whether the child may mark this block "already did it" from the tile (→ it drops and
 * the day re-compacts). Kid-satisfiable (default), and NOT a checklist block (its own
 * get-ready + reward flow) nor a confirm-lock (homework — the clock/caregiver clears
 * it, not a swipe). Walls (school, fixtures) are never self-done. Policy lives here so
 * the kiosk holds none (prime directive #1).
 */
function isSelfDone(b: Block): boolean {
  const satisfy = b.satisfyBy ?? ['time', 'kid'];
  return satisfy.includes('kid') && !b.prep?.confirm && !(b.prep?.tasks && b.prep.tasks.length > 0);
}

function prepFields(prep: Block['prep']): Partial<Phase> {
  if (!prep) return {};
  return {
    ...(prep.prepBuffer != null ? { prepBuffer: prep.prepBuffer } : {}),
    ...(prep.travelBuffer != null ? { travelBuffer: prep.travelBuffer } : {}),
    ...(prep.tasks ? { tasks: prep.tasks } : {}),
    ...(prep.prep ? { prep: prep.prep } : {}),
  };
}
