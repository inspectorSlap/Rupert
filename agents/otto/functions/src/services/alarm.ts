import { randomUUID } from 'node:crypto';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { ServiceError } from '../lib/errors';
import { COLLECTIONS } from '../lib/types';
import {
  SCHOOL_CAP,
  SetAlarmInputSchema,
  SNOOZE_MINUTES,
  alarmStep,
  applySetAlarm,
  nextPlan,
  phaseAt,
  schoolStatus,
  stopAt,
  stateFor,
  type AlarmConfig,
  type AlarmState,
  type Phase,
  type RingPlan,
  type ScheduleSlice,
} from '../lib/alarm';
import { packetsSent, type RoomLightsInput, type RoomLightsResult } from './roomLights';
import { alarmDoc, readAlarmContext } from './alarmContext';
import { sweepAbandonedTest } from './alarmTest';

export { isRealAlarmActive, loadConfig, loadSchedule } from './alarmContext';

export interface AlarmLightOwnership {
  guard: (tx: Transaction) => Promise<boolean>;
  priority?: 'test' | 'alarm';
}

export interface AlarmDeps {
  db: Firestore;
  now: number;
  clock?: () => number;
  /** The invocation's deadline (epoch ms); room operations that could not finish by then don't start. */
  deadlineAtMs?: number;
  lights?: (input: RoomLightsInput, ownership: AlarmLightOwnership) => Promise<RoomLightsResult>;
  refreshLights?: (ownership: AlarmLightOwnership) => Promise<RoomLightsResult>;
  sleep?: (ms: number) => Promise<void>;
  onLightError?: (err: unknown) => Promise<void>;
}

/** What the kiosk renders (alarm/current). Instants are epoch ms. */
export interface AlarmView {
  config: AlarmConfig;
  cap: string;
  plan: (RingPlan & { stopAt: number }) | null;
  phase: Phase;
  snoozeUntil: number | null;
  up: boolean;
  /** Tomorrow's school answer, so the panel can say "no school tomorrow — no alarm". */
  tomorrow: { date: string; school: 'school' | 'no-school' | 'delayed' };
}

export function viewOf(config: AlarmConfig, sched: ScheduleSlice, state: AlarmState | null, now: number): AlarmView {
  const plan = nextPlan(config, sched, now, state);
  const s = plan ? stateFor(plan, state, now) : null;
  const tomorrow = DateTime.fromMillis(now, { zone: sched.tz }).plus({ days: 1 }).toFormat('yyyy-MM-dd');
  return {
    config,
    cap: SCHOOL_CAP,
    plan: plan ? { ...plan, stopAt: stopAt(plan, s) } : null,
    phase: phaseAt(plan, s, now),
    snoozeUntil: s?.snoozeUntil ?? null,
    up: s?.up ?? false,
    tomorrow: { date: tomorrow, school: schoolStatus(sched, tomorrow) },
  };
}

/** Key-order-independent JSON (Firestore hands maps back in its own key order). */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

type Context = Awaited<ReturnType<typeof readAlarmContext>>;

function publish(tx: Transaction, db: Firestore, ctx: Context): AlarmView {
  const next = viewOf(ctx.config, ctx.sched, ctx.state, ctx.now);
  const { updatedAt: _updated, computedAtMs: _computed, ...last } = ctx.current ?? {};
  if (stableJson(last) !== stableJson(next)) {
    tx.set(alarmDoc(db, 'current'), { ...next, computedAtMs: ctx.now, updatedAt: FieldValue.serverTimestamp() });
  }
  return next;
}

function writeState(tx: Transaction, db: Firestore, state: AlarmState): void {
  tx.set(alarmDoc(db, 'state'), { ...state, updatedAt: FieldValue.serverTimestamp() });
}

function claimLight(deps: AlarmDeps, ctx: Context, plan: RingPlan | null, owner: string) {
  const step = alarmStep(plan, ctx.state, ctx.now);
  if (!step || !plan || !deps.lights) return null;
  const base = stateFor(plan, ctx.state, ctx.now);
  const state: AlarmState = { ...base, revision: (base.revision ?? 0) + 1, lightOwner: owner, lastStep: step.step, lastStepAt: ctx.now };
  return { state, step };
}

async function runLight(deps: AlarmDeps, claim: ReturnType<typeof claimLight>): Promise<void> {
  if (!claim || !deps.lights) return;
  const { state, step } = claim;
  try {
    await deps.lights(step.light, {
      priority: 'alarm',
      guard: async tx => {
        const actual = await readAlarmContext(deps.db, tx, deps.clock?.() ?? deps.now);
        const plan = nextPlan(actual.config, actual.sched, actual.now, actual.state);
        if (plan?.occurrenceId !== state.occurrenceId || actual.state?.occurrenceId !== state.occurrenceId ||
            actual.state?.revision !== state.revision || actual.state?.lightOwner !== state.lightOwner) return false;
        return alarmStep(plan, { ...actual.state, lastStep: undefined }, actual.now)?.step === step.step;
      },
    });
  } catch (err) {
    if (packetsSent(err) === false || (err instanceof ServiceError && err.code === 'resource-exhausted')) {
      // The bulbs were told nothing (busy, out of time, could not connect, cancelled before a packet):
      // give the still-current step back so the next tick tries it again. A step that may have reached
      // the bulbs is not repeated.
      await deps.db.runTransaction(async tx => {
        const ref = alarmDoc(deps.db, 'state');
        const actual = (await tx.get(ref)).data() as AlarmState | undefined;
        if (actual?.lightOwner !== state.lightOwner || actual?.revision !== state.revision) return;
        const next = { ...actual } as AlarmState;
        delete next.lastStep;
        delete next.lightOwner;
        writeState(tx, deps.db, next);
      }).catch(() => {});
    }
    await deps.onLightError?.(err).catch(() => {});
  }
}

export async function alarmTickCore(deps: AlarmDeps): Promise<AlarmView> {
  const owner = randomUUID();
  const { view, claim } = await deps.db.runTransaction(async tx => {
    const ctx = await readAlarmContext(deps.db, tx, deps.clock?.() ?? deps.now);
    const plan = nextPlan(ctx.config, ctx.sched, ctx.now, ctx.state);
    const claim = claimLight(deps, ctx, plan, owner);
    if (claim) writeState(tx, deps.db, claim.state);
    return { view: publish(tx, deps.db, { ...ctx, state: claim?.state ?? ctx.state }), claim };
  });
  await runLight(deps, claim);
  await sweepAbandonedTest(deps);
  return view;
}

export async function setAlarmCore(deps: AlarmDeps, raw: unknown): Promise<AlarmView> {
  const input = SetAlarmInputSchema.safeParse(raw ?? {});
  if (!input.success) throw new ServiceError('invalid-argument', 'Not a valid alarm setting.');
  return deps.db.runTransaction(async tx => {
    const ctx = await readAlarmContext(deps.db, tx, deps.clock?.() ?? deps.now);
    const result = applySetAlarm(ctx.config, input.data, ctx.sched, ctx.now);
    if (!result.ok) throw new ServiceError('invalid-argument', result.error);
    tx.set(alarmDoc(deps.db, 'config'), { ...result.config, updatedAt: FieldValue.serverTimestamp() });
    // A one-off set for today's date, still ahead, is a deliberate extra ring (the child went back to bed;
    // a parent re-set after an unheard ring): its occurrence starts fresh and marked explicit, so stateFor
    // never carries today's I'M UP into it. A standing school-time change shapes tomorrow and later; for
    // today it carries I'M UP and a finished ring over, like any other move of the ring time.
    const before = nextPlan(ctx.config, ctx.sched, ctx.now, ctx.state);
    const after = nextPlan(result.config, ctx.sched, ctx.now, ctx.state);
    let state = ctx.state;
    const oneOffAhead = !!after && input.data.oneOff?.date === after.date && input.data.oneOff.time !== null
      && after.ringAt > ctx.now;
    if (after && oneOffAhead && after.occurrenceId !== before?.occurrenceId && ctx.state?.occurrenceId !== after.occurrenceId) {
      state = { date: after.date, occurrenceId: after.occurrenceId, revision: (ctx.state?.revision ?? 0) + 1, explicit: true };
      writeState(tx, deps.db, state);
    }
    return publish(tx, deps.db, { ...ctx, config: result.config, state });
  });
}

export const AlarmActionSchema = z.strictObject({
  action: z.enum(['snooze', 'up']),
  operationId: z.uuid().transform(id => id.toLowerCase()),
  occurrenceId: z.string().max(64).regex(/^\d{4}-\d{2}-\d{2}:\d{1,16}:\d{1,16}$/),
  actedAt: z.number().int().nonnegative(),
});

export type AlarmActionResult = AlarmView & { actionApplied: boolean };

export async function alarmActionCore(deps: AlarmDeps, raw: unknown): Promise<AlarmActionResult> {
  const parsed = AlarmActionSchema.safeParse(raw);
  if (!parsed.success) throw new ServiceError('invalid-argument', 'Not an alarm action.');
  const { action, operationId, occurrenceId, actedAt } = parsed.data;
  const ref = deps.db.collection(COLLECTIONS.alarmOperations).doc(operationId);
  const owner = randomUUID();
  const { view, claim, actionApplied } = await deps.db.runTransaction(async tx => {
    const prior = await tx.get(ref);
    const ctx = await readAlarmContext(deps.db, tx, deps.clock?.() ?? deps.now);
    if (prior.exists) {
      if (prior.get('action') !== action || prior.get('occurrenceId') !== occurrenceId || prior.get('actedAt') !== actedAt) {
        throw new ServiceError('failed-precondition', 'This action ID belongs to a different alarm action.');
      }
      return { view: publish(tx, deps.db, ctx), claim: null, actionApplied: prior.get('applied') === true };
    }
    const plan = nextPlan(ctx.config, ctx.sched, ctx.now, ctx.state);
    if (!plan || plan.occurrenceId !== occurrenceId) {
      throw new ServiceError('failed-precondition', 'This alarm occurrence is no longer available.');
    }
    const base = stateFor(plan, ctx.state, ctx.now);
    // The kiosk's clock may be off. Its tap time counts only inside this occurrence's window: never
    // later than now, never before the window opened (the ring, for a snooze) or the last action.
    const windowStart = Math.max(action === 'snooze' ? plan.ringAt : plan.sunriseAt, base.lastActionAt ?? 0);
    const intentTime = Math.min(Math.max(actedAt, windowStart), ctx.now);
    const activePhase = phaseAt(plan, base, ctx.now);
    const intentPhase = phaseAt(plan, base, intentTime);
    if (activePhase === 'idle' || activePhase === 'done' || intentPhase === 'idle' || intentPhase === 'done') {
      throw new ServiceError('failed-precondition', 'No matching alarm is going off.');
    }
    const snoozeUntil = intentTime + SNOOZE_MINUTES * 60_000;
    if (action === 'snooze' && (activePhase !== 'ringing' || intentPhase !== 'ringing')) {
      throw new ServiceError('failed-precondition', 'Snooze works once the alarm is ringing.');
    }

    const expired = action === 'snooze' && snoozeUntil <= ctx.now;
    tx.set(ref, { action, occurrenceId, actedAt, applied: !expired, createdAt: FieldValue.serverTimestamp() });
    if (expired) return { view: publish(tx, deps.db, ctx), claim: null, actionApplied: false };

    const state: AlarmState = {
      ...base, revision: (base.revision ?? 0) + 1, lastActionAt: intentTime,
      ...(action === 'up' ? { up: true } : { snoozeUntil, snoozes: (base.snoozes ?? 0) + 1 }),
    };
    delete state.lightOwner;
    const claim = claimLight(deps, { ...ctx, state }, plan, owner);
    writeState(tx, deps.db, claim?.state ?? state);
    return { view: publish(tx, deps.db, { ...ctx, state: claim?.state ?? state }), claim, actionApplied: true };
  });
  await runLight(deps, claim);
  if (!claim) return { ...view, actionApplied };
  // Another action can supersede the view while the light provider is responding.
  return deps.db.runTransaction(async tx => {
    const ctx = await readAlarmContext(deps.db, tx, deps.clock?.() ?? deps.now);
    return { ...viewOf(ctx.config, ctx.sched, ctx.state, ctx.now), actionApplied };
  });
}
