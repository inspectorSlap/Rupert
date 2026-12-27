import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { FakeFirestore } from './helpers/fake-firestore';
import { sampleBaseline } from '../src/lib/scheduleV2/seedData';
import type { OneOff } from '../src/lib/scheduleV2/types';
import {
  DEFAULT_CONFIG,
  RING_LIGHT,
  SNOOZE_LIGHT,
  SetAlarmInputSchema,
  alarmStep,
  applySetAlarm,
  nextPlan,
  phaseAt,
  planFor,
  schoolStatus,
  sunriseLight,
  type AlarmConfig,
  type ScheduleSlice,
} from '../src/lib/alarm';
import { alarmActionCore, alarmTickCore, setAlarmCore, loadConfig, stableJson, type AlarmDeps } from '../src/services/alarm';
import { tagPacketsSent, type RoomLightsResult } from '../src/services/roomLights';
import type { LightTarget } from '../src/lib/alarm';
import { ServiceError } from '../src/lib/errors';

const TZ = 'America/New_York';
const sched = (oneoffs: OneOff[] = []): ScheduleSlice => ({ tz: TZ, baseline: sampleBaseline, oneoffs });
const at = (iso: string) => Date.parse(iso);
const MIN = 60_000;

// Nov 2026: Sat 14, Sun 15, Mon 16 … Fri 20. New York is UTC-5 (DST ended Nov 1).
const SAT = '2026-11-14';
const MON = '2026-11-16';
const FRI = '2026-11-20';
const MON_RING = at('2026-11-16T12:00:00Z'); // 7:00 EST

const holiday = (date: string): OneOff => ({ id: 'h', date, label: 'No school', ops: [{ op: 'setFrame', frame: 'open' }] });
const delayed = (date: string): OneOff => ({ id: 'd', date, label: 'Delayed opening', ops: [{ op: 'adjustSchool', start: '10:30' }] });
const halfDay = (date: string): OneOff => ({ id: 'e', date, label: 'Early release', ops: [{ op: 'adjustSchool', end: '12:00' }] });

describe('is there school?', () => {
  it('school frames ring (Mon–Thu and the Friday frame); weekends do not', () => {
    expect(schoolStatus(sched(), MON)).toBe('school');
    expect(schoolStatus(sched(), FRI)).toBe('school');
    expect(schoolStatus(sched(), SAT)).toBe('no-school');
    expect(schoolStatus(sched(), '2026-11-15')).toBe('no-school');
  });
  it('a holiday (frame → open) is no school', () => {
    expect(schoolStatus(sched([holiday(MON)]), MON)).toBe('no-school');
  });
  it('a delayed opening is its own answer; an early release is still school', () => {
    expect(schoolStatus(sched([delayed(MON)]), MON)).toBe('delayed');
    expect(schoolStatus(sched([halfDay(MON)]), MON)).toBe('school');
  });
  it('no baseline → no school (never ring off a missing schedule)', () => {
    expect(schoolStatus({ tz: TZ, baseline: null, oneoffs: [] }, MON)).toBe('no-school');
  });
});

describe('ring plans', () => {
  it('a school day rings at 7:00 local with a 10-minute sunrise', () => {
    const p = planFor(DEFAULT_CONFIG, sched(), MON)!;
    expect(p).toMatchObject({ date: MON, reason: 'school', time: '07:00', ringAt: MON_RING });
    expect(p.sunriseAt).toBe(MON_RING - 10 * MIN);
  });
  it('no school, holiday, or delayed opening → no alarm', () => {
    expect(planFor(DEFAULT_CONFIG, sched(), SAT)).toBeNull();
    expect(planFor(DEFAULT_CONFIG, sched(), MON, false)).toBeNull(); // switched off in the settings
    expect(planFor(DEFAULT_CONFIG, sched([holiday(MON)]), MON)).toBeNull();
    expect(planFor(DEFAULT_CONFIG, sched([delayed(MON)]), MON)).toBeNull();
  });
  it('a one-off rings on its date, school or not', () => {
    const cfg: AlarmConfig = { ...DEFAULT_CONFIG, oneOffs: { [SAT]: '09:15' } };
    expect(planFor(cfg, sched(), SAT)).toMatchObject({ reason: 'one-off', time: '09:15', ringAt: at('2026-11-14T14:15:00Z') });
  });
  it('wall-clock across the DST change: 7:00 stays 7:00', () => {
    expect(planFor(DEFAULT_CONFIG, sched(), '2026-10-30')!.ringAt).toBe(at('2026-10-30T11:00:00Z')); // EDT
    expect(planFor(DEFAULT_CONFIG, sched(), '2026-11-02')!.ringAt).toBe(at('2026-11-02T12:00:00Z')); // EST
  });
  it('from Saturday the next ring is Monday', () => {
    expect(nextPlan(DEFAULT_CONFIG, sched(), at('2026-11-14T15:00:00Z'))?.date).toBe(MON);
  });
  it('a ring stays "next" until its window closes, then the next day takes over', () => {
    expect(nextPlan(DEFAULT_CONFIG, sched(), MON_RING + 5 * MIN)?.date).toBe(MON);
    expect(nextPlan(DEFAULT_CONFIG, sched(), MON_RING + 16 * MIN)?.date).toBe('2026-11-17');
  });
});

describe("the family's rules (server-enforced)", () => {
  const now = at('2026-11-14T15:00:00Z'); // Saturday morning
  const set = (input: unknown, cfg = DEFAULT_CONFIG, s = sched()) => applySetAlarm(cfg, SetAlarmInputSchema.parse(input), s, now);

  it('school days: no later than 7:10, any earlier time is fine', () => {
    expect(set({ schoolTime: '07:10' })).toMatchObject({ ok: true });
    expect(set({ schoolTime: '06:15' })).toMatchObject({ ok: true });
    expect(set({ schoolTime: '07:15' })).toMatchObject({ ok: false });
    expect(set({ schoolTime: '04:30' })).toMatchObject({ ok: false });
  });
  it('weekend one-off: any time', () => {
    const r = set({ oneOff: { date: '2026-11-15', time: '10:30' } });
    expect(r.ok && r.config.oneOffs['2026-11-15']).toBe('10:30');
  });
  it('a one-off on a school day is still capped', () => {
    expect(set({ oneOff: { date: MON, time: '08:00' } })).toMatchObject({ ok: false });
    expect(set({ oneOff: { date: MON, time: '07:00' } })).toMatchObject({ ok: true });
  });
  it('a one-off on a holiday or delayed day is not capped (no school that morning)', () => {
    expect(set({ oneOff: { date: MON, time: '09:00' } }, DEFAULT_CONFIG, sched([holiday(MON)]))).toMatchObject({ ok: true });
    expect(set({ oneOff: { date: MON, time: '09:00' } }, DEFAULT_CONFIG, sched([delayed(MON)]))).toMatchObject({ ok: true });
  });
  it('one-offs: today … two weeks; null clears; past ones are pruned', () => {
    expect(set({ oneOff: { date: '2026-11-13', time: '09:00' } })).toMatchObject({ ok: false });
    expect(set({ oneOff: { date: '2026-11-29', time: '09:00' } })).toMatchObject({ ok: false });
    const cfg = { ...DEFAULT_CONFIG, oneOffs: { '2026-11-01': '09:00', '2026-11-15': '10:00' } };
    const r = set({ oneOff: { date: '2026-11-15', time: null } }, cfg);
    expect(r.ok && r.config.oneOffs).toEqual({});
  });
  it('the input is strict: no smuggled fields, no bad times', () => {
    expect(SetAlarmInputSchema.safeParse({ schoolTime: '07:00', cap: '09:00' }).success).toBe(false);
    expect(SetAlarmInputSchema.safeParse({ schoolTime: '7:30' }).success).toBe(false);
    expect(SetAlarmInputSchema.safeParse({ wakeTrack: '../../etc' }).success).toBe(false);
  });
});

describe('sunrise, ring, snooze — the light steps', () => {
  const plan = planFor(DEFAULT_CONFIG, sched(), MON)!;

  it('the sunrise starts as a dim ember and only brightens', () => {
    const steps = Array.from({ length: 10 }, (_, k) => sunriseLight(k));
    expect(steps[0]).toMatchObject({ kind: 'color', brightness: 1 });
    expect(steps[9]).toMatchObject({ kind: 'white' });
    for (let k = 1; k < 10; k++) expect(steps[k].brightness).toBeGreaterThanOrEqual(steps[k - 1].brightness);
    expect(steps[9].brightness).toBeLessThan(RING_LIGHT.brightness);
  });
  it('one step per minute, never repeated', () => {
    const s0 = alarmStep(plan, null, plan.sunriseAt + 10_000)!;
    expect(s0.step).toBe('sunrise-0');
    expect(alarmStep(plan, { date: MON, occurrenceId: plan.occurrenceId, lastStep: 'sunrise-0' }, plan.sunriseAt + 50_000)).toBeNull();
    expect(alarmStep(plan, { date: MON, occurrenceId: plan.occurrenceId, lastStep: 'sunrise-0' }, plan.sunriseAt + 61_000)?.step).toBe('sunrise-1');
  });
  it('ring → full daylight; snooze → a glow; snooze over → daylight again', () => {
    expect(alarmStep(plan, null, MON_RING)).toEqual({ step: 'ring-0', light: RING_LIGHT });
    const snoozed = { date: MON, occurrenceId: plan.occurrenceId, snoozeUntil: MON_RING + 10 * MIN, snoozes: 1, lastStep: 'ring-0' };
    expect(alarmStep(plan, snoozed, MON_RING + 2 * MIN)).toEqual({ step: 'snooze-1', light: SNOOZE_LIGHT });
    expect(alarmStep(plan, { ...snoozed, lastStep: 'snooze-1' }, MON_RING + 10 * MIN)).toEqual({ step: 'ring-1', light: RING_LIGHT });
  });
  it("I'M UP ends it; yesterday's state never leaks into today", () => {
    expect(phaseAt(plan, { date: MON, occurrenceId: plan.occurrenceId, up: true }, MON_RING + MIN)).toBe('done');
    expect(alarmStep(plan, { date: MON, occurrenceId: plan.occurrenceId, up: true }, MON_RING + MIN)).toBeNull();
    expect(phaseAt(plan, { date: '2026-11-13', occurrenceId: 'other', up: true }, MON_RING + MIN)).toBe('ringing');
  });
  it('the music stops on its own 15 minutes after the (last) ring', () => {
    expect(phaseAt(plan, null, MON_RING + 14 * MIN)).toBe('ringing');
    expect(phaseAt(plan, null, MON_RING + 15 * MIN)).toBe('done');
    expect(phaseAt(plan, { date: MON, occurrenceId: plan.occurrenceId, snoozeUntil: MON_RING + 9 * MIN }, MON_RING + 20 * MIN)).toBe('ringing');
  });
});

describe('alarm services (Firestore)', () => {
  let fake: FakeFirestore;
  let db: Firestore;
  let sent: LightTarget[];
  let failures: unknown[];
  const deps = (now: number, opts: { failLights?: 'sent' | 'unsent' } = {}): AlarmDeps => ({
    db,
    now,
    lights: async (t) => {
      if (opts.failLights) {
        // What setRoomLightsCore throws: tagged with whether any packet was written.
        const failure = new Error(opts.failLights === 'sent' ? 'no ack' : 'could not connect');
        tagPacketsSent(failure, opts.failLights === 'sent');
        throw failure;
      }
      sent.push(t as LightTarget);
      return { confirmed: true } as RoomLightsResult;
    },
    onLightError: async (e) => {
      failures.push(e);
    },
  });

  beforeEach(() => {
    fake = new FakeFirestore();
    db = fake as unknown as Firestore;
    sent = [];
    failures = [];
    fake.docs.set('scheduleV2/current', { tz: TZ, baseline: sampleBaseline, oneoffs: [] });
  });

  it('outside a ring window the tick touches no lights and publishes the next ring', async () => {
    const v = await alarmTickCore(deps(at('2026-11-14T15:00:00Z')));
    expect(sent).toEqual([]);
    expect(v.phase).toBe('idle');
    expect(v.plan?.date).toBe(MON);
    expect(v.tomorrow).toEqual({ date: '2026-11-15', school: 'no-school' });
    expect(fake.docs.get('alarm/current')?.plan.ringAt).toBe(MON_RING);
  });

  it('sunrise: one light command per minute, even if the tick runs twice', async () => {
    const t = MON_RING - 10 * MIN + 5_000;
    await alarmTickCore(deps(t));
    await alarmTickCore(deps(t + 20_000));
    expect(sent).toHaveLength(1);
    await alarmTickCore(deps(t + MIN));
    expect(sent).toHaveLength(2);
    expect(fake.docs.get('alarm/state')).toMatchObject({ date: MON, occurrenceId: expect.any(String), lastStep: 'sunrise-1' });
  });

  it('logs a failed dispatch without replaying a light command that may have reached the bulbs', async () => {
    await alarmTickCore(deps(MON_RING, { failLights: 'sent' }));
    expect(failures).toHaveLength(1);
    expect(fake.docs.get('alarm/state')).toMatchObject({ lastStep: 'ring-0' });
    await alarmTickCore(deps(MON_RING + 30_000));
    expect(sent).toEqual([]);
  });

  it('gives a step back when no packet was sent, so the next tick rings the lights', async () => {
    await alarmTickCore(deps(MON_RING, { failLights: 'unsent' }));
    expect(failures).toHaveLength(1);
    expect(fake.docs.get('alarm/state')?.lastStep).toBeUndefined();
    await alarmTickCore(deps(MON_RING + 30_000));
    expect(sent).toEqual([RING_LIGHT]);
  });

  it('alarm/current is rewritten only when something the kiosk sees changes', async () => {
    const t = at('2026-11-14T15:00:00Z');
    await alarmTickCore(deps(t));
    const writes = fake.writes.filter((w) => w.path === 'alarm/current').length;
    await alarmTickCore(deps(t + MIN));
    expect(fake.writes.filter((w) => w.path === 'alarm/current').length).toBe(writes);
  });

  it('stableJson ignores key order', () => {
    expect(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 3 } })).toBe(stableJson({ a: { c: 3, d: [1, { x: 1, y: 2 }] }, b: 1 }));
  });

  it('setAlarm enforces the cap and republishes', async () => {
    await expect(setAlarmCore(deps(at('2026-11-14T15:00:00Z')), { schoolTime: '07:15' })).rejects.toBeInstanceOf(ServiceError);
    const now = at('2026-11-14T15:00:00Z');
    const v = await setAlarmCore(deps(now), { schoolTime: '06:40', volume: 35 });
    expect(v.plan).toMatchObject({ date: MON, time: '06:40' });
    expect(fake.docs.get('alarm/config')).toMatchObject({ schoolTime: '06:40', volume: 35 });
    expect(await loadConfig(db)).toMatchObject({ schoolTime: '06:40', volume: 35 });
    const tick = await alarmTickCore(deps(now + MIN));
    expect(tick.plan?.time).toBe('06:40');
    expect(tick.config.volume).toBe(35);
  });

  it('a weekend one-off becomes the next ring', async () => {
    const v = await setAlarmCore(deps(at('2026-11-14T15:00:00Z')), { oneOff: { date: '2026-11-15', time: '09:30' } });
    expect(v.plan).toMatchObject({ date: '2026-11-15', reason: 'one-off', time: '09:30' });
  });

  const tap = (action: 'snooze' | 'up', actedAt: number) => ({
    action, actedAt, operationId: randomUUID(), occurrenceId: planFor(DEFAULT_CONFIG, sched(), MON)!.occurrenceId,
  });

  it('snooze only while ringing; it dims the lights at once', async () => {
    await expect(alarmActionCore(deps(MON_RING - 5 * MIN), tap('snooze', MON_RING - 5 * MIN))).rejects.toBeInstanceOf(ServiceError);
    const v = await alarmActionCore(deps(MON_RING + MIN), tap('snooze', MON_RING + MIN));
    expect(v.phase).toBe('snoozed');
    expect(v.snoozeUntil).toBe(MON_RING + 10 * MIN);
    expect(sent).toEqual([SNOOZE_LIGHT]);
  });

  it("I'M UP during the sunrise stops the ramp", async () => {
    const v = await alarmActionCore(deps(MON_RING - 3 * MIN), tap('up', MON_RING - 3 * MIN));
    expect(v.up).toBe(true);
    await alarmTickCore(deps(MON_RING - 2 * MIN));
    await alarmTickCore(deps(MON_RING));
    expect(sent).toEqual([]);
  });

  it('no alarm going off → action refused', async () => {
    await expect(alarmActionCore(deps(at('2026-11-14T15:00:00Z')), tap('up', at('2026-11-14T15:00:00Z')))).rejects.toBeInstanceOf(ServiceError);
    await expect(alarmActionCore(deps(MON_RING), { action: 'dismiss' })).rejects.toBeInstanceOf(ServiceError);
  });

  it('without lights configured the alarm still runs', async () => {
    const v = await alarmTickCore({ db, now: MON_RING });
    expect(v.phase).toBe('ringing');
  });

  it("accepts taps from a kiosk whose clock is off, counting them inside the ring window", async () => {
    // Kiosk 90 s behind: its snooze looks like a sunrise tap; it counts from the ring.
    const behind = await alarmActionCore(deps(MON_RING + 30_000), tap('snooze', MON_RING - 60_000));
    expect(behind).toMatchObject({ phase: 'snoozed', snoozeUntil: MON_RING + 9 * MIN });
  });

  it('accepts a tap stamped ahead of the server clock as made now', async () => {
    const ahead = await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + 3 * MIN));
    expect(ahead).toMatchObject({ phase: 'done', up: true });
    expect(fake.docs.get('alarm/state')?.lastActionAt).toBe(MON_RING + MIN);
  });

  it.each([['later', '07:05'], ['already passed', '06:55']])(
    "a standing school-time change (%s) after I'M UP does not ring again today", async (_name, time) => {
      await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + MIN));
      const moved = await setAlarmCore(deps(MON_RING + 2 * MIN), { schoolTime: time });
      expect(moved).toMatchObject({ up: true, phase: 'done' });
      expect(fake.docs.get('alarm/state')?.explicit).toBeUndefined();
      await alarmTickCore(deps(MON_RING + 3 * MIN));
      await alarmTickCore(deps(MON_RING + 6 * MIN));
      expect(sent).toEqual([]);
    });

  it("a one-off for today, still ahead, rings after I'M UP", async () => {
    await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + MIN));
    // The child goes back to bed and sets 07:09 for this morning (a parent re-setting is the same).
    const moved = await setAlarmCore(deps(MON_RING + 2 * MIN), { oneOff: { date: MON, time: '07:09' } });
    expect(moved).toMatchObject({ up: false, plan: { time: '07:09' } });
    expect(fake.docs.get('alarm/state')).toMatchObject({ explicit: true, occurrenceId: moved.plan!.occurrenceId });
    await alarmTickCore(deps(MON_RING + 9 * MIN));
    expect(sent).toEqual([RING_LIGHT]);
  });

  it("a one-off for today whose time has passed does not ring after I'M UP", async () => {
    await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + MIN));
    const moved = await setAlarmCore(deps(MON_RING + 2 * MIN), { oneOff: { date: MON, time: '06:55' } });
    expect(moved).toMatchObject({ up: true });
    await alarmTickCore(deps(MON_RING + 3 * MIN));
    expect(sent).toEqual([]);
  });

  it("a standing change after today's I'M UP still rings the next school day", async () => {
    await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + MIN));
    await setAlarmCore(deps(MON_RING + 2 * MIN), { schoolTime: '06:50' });
    const tuesdayRing = MON_RING + 24 * 60 * MIN - 10 * MIN; // 06:50 the next day
    const view = await alarmTickCore(deps(tuesdayRing));
    expect(view).toMatchObject({ phase: 'ringing', up: false, plan: { date: '2026-11-17', time: '06:50' } });
    expect(sent).toEqual([RING_LIGHT]);
  });

  it("a ring time that moves without setAlarm keeps I'M UP: no second ring that morning", async () => {
    await alarmActionCore(deps(MON_RING + MIN), tap('up', MON_RING + MIN));
    // The config changes underneath (an operator edit, a new default), not through setAlarm.
    fake.docs.set('alarm/config', { ...DEFAULT_CONFIG, schoolTime: '07:05' });
    const view = await alarmTickCore(deps(MON_RING + 6 * MIN));
    expect(view).toMatchObject({ phase: 'done', up: true, plan: { time: '07:05' } });
    expect(sent).toEqual([]);
  });

  it('a ring that already finished is not repeated when the time moves without setAlarm', async () => {
    await alarmTickCore(deps(MON_RING));
    fake.docs.set('alarm/config', { ...DEFAULT_CONFIG, oneOffs: { [MON]: '07:09' } });
    const view = await alarmTickCore(deps(MON_RING + 16 * MIN));
    expect(view).toMatchObject({ up: true });
    expect(sent).toEqual([RING_LIGHT]);
  });

  it('a ring still going when the time moves keeps going at the new time', async () => {
    await alarmTickCore(deps(MON_RING));
    const moved = await setAlarmCore(deps(MON_RING + 5 * MIN), { schoolTime: '07:02' });
    expect(moved).toMatchObject({ phase: 'ringing', up: false });
  });
});
