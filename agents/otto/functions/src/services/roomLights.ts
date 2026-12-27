import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { ServiceError } from '../lib/errors';
import { COLLECTIONS } from '../lib/types';
import { TONE_RGB, comboPacket, powerPacket, type BulbState, type ComboState } from '../lib/cync/protocol';
import type { CyncRoom, CyncSession } from '../lib/cync/session';
import { isRealAlarmActive, TEST_RESTORE_LIMIT_MS } from './alarmContext';

/**
 * Room control — the child's ceiling lights (GE Cync).
 *
 * The request names WHAT (a color, a white, a brightness, on/off) and at most a SIDE ('left' |
 * 'right'), never an address: packets go to the group in the CYNC_CREDENTIALS secret, or to one of
 * that group's own bulbs, looked up by side in the same secret. `.strict()` rejects any extra key,
 * so a caller cannot smuggle in a group or device id. The resulting state is mirrored to `roomLights/current`,
 * which the kiosk renders (it renders Firestore, never decides).
 */

const pct = z.number().int().min(0).max(100);
const byte = z.number().int().min(0).max(255);
/** Optional: drive one bulb. Absent = the whole group (the default "together" mode). */
const bulb = z.enum(['left', 'right']).optional();

export const RoomLightsInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('color'), rgb: z.tuple([byte, byte, byte]), brightness: pct.min(1).optional(), bulb }).strict(),
  /** temp: 0 = warmest (2000K) … 100 = coolest (7000K) */
  z.object({ kind: z.literal('white'), temp: pct, brightness: pct.min(1).optional(), bulb }).strict(),
  z.object({ kind: z.literal('brightness'), brightness: pct.min(1), bulb }).strict(),
  z.object({ kind: z.literal('power'), on: z.boolean(), bulb }).strict(),
]);
export type RoomLightsInput = z.infer<typeof RoomLightsInputSchema>;
export type Side = 'left' | 'right';

/** What the kiosk renders. `rgb` is meaningful in color mode, `temp` in white mode. */
export interface RoomLightsState {
  on: boolean;
  brightness: number;
  mode: 'color' | 'white';
  rgb: [number, number, number];
  temp: number;
}

export const ROOM_LIGHTS_DOC = { collection: COLLECTIONS.roomLights, id: 'current' } as const;

export const DEFAULT_STATE: RoomLightsState = { on: true, brightness: 100, mode: 'white', rgb: [255, 255, 255], temp: 30 };

export type Plan = { kind: 'combo'; state: ComboState } | { kind: 'power'; on: boolean };

/**
 * Turn a request into one packet plan plus the state we expect afterwards. `prev` fills what the
 * request leaves out (a brightness tap keeps the current color; a color tap keeps the brightness).
 */
export function planRoomLights(input: RoomLightsInput, prev: RoomLightsState): { plan: Plan; expected: RoomLightsState } {
  if (input.kind === 'power') {
    // Power-only keeps the bulbs' color, so the next "on" comes back the same.
    return { plan: { kind: 'power', on: input.on }, expected: { ...prev, on: input.on } };
  }
  let next: RoomLightsState;
  if (input.kind === 'color') {
    next = { ...prev, on: true, mode: 'color', rgb: [...input.rgb], brightness: input.brightness ?? prev.brightness };
  } else if (input.kind === 'white') {
    next = { ...prev, on: true, mode: 'white', temp: input.temp, brightness: input.brightness ?? prev.brightness };
  } else {
    next = { ...prev, on: true, brightness: input.brightness };
  }
  const state: ComboState =
    next.mode === 'color'
      ? { on: true, brightness: next.brightness, tone: TONE_RGB, rgb: next.rgb }
      : { on: true, brightness: next.brightness, tone: next.temp, rgb: [255, 255, 255] };
  return { plan: { kind: 'combo', state }, expected: next };
}

/** The mesh address for a request: the room's group, or one of ITS bulbs by side. Nothing else. */
export function targetMesh(room: CyncRoom, side: Side | undefined): number {
  if (!side) return room.groupId;
  const b = room.bulbs.find((x) => x.side === side);
  if (!b) throw new ServiceError('invalid-argument', `There is no ${side} light.`);
  return b.meshIndex;
}

export function buildPacket(plan: Plan, meshId: number, controller: number, seq: number): Buffer {
  return plan.kind === 'power'
    ? powerPacket(controller, seq, meshId, plan.on)
    : comboPacket(controller, seq, meshId, plan.state);
}

/** Summarize the bulbs' reported states as one room state (any bulb on ⇒ on; first lit bulb's color). */
export function summarizeBulbs(bulbs: BulbState[], fallback: RoomLightsState): RoomLightsState {
  if (bulbs.length === 0) return fallback;
  const lit = bulbs.find((b) => b.on) ?? bulbs[0];
  const on = bulbs.some((b) => b.on);
  const color = lit.tone === TONE_RGB;
  return {
    on,
    // An off bulb reports brightness 0 — keep the last known level so "on" shows what it'll be.
    brightness: on ? lit.brightness : fallback.brightness,
    mode: color ? 'color' : 'white',
    rgb: color ? [lit.rgb[0], lit.rgb[1], lit.rgb[2]] : fallback.rgb,
    temp: color ? fallback.temp : Math.min(100, lit.tone),
  };
}

function readState(d: FirebaseFirestore.DocumentData | undefined): RoomLightsState | undefined {
  if (!d || typeof d !== 'object') return undefined;
  return {
    on: d.on === true,
    brightness: typeof d.brightness === 'number' ? d.brightness : DEFAULT_STATE.brightness,
    mode: d.mode === 'color' ? 'color' : 'white',
    rgb: Array.isArray(d.rgb) && d.rgb.length === 3 ? (d.rgb as [number, number, number]) : DEFAULT_STATE.rgb,
    temp: typeof d.temp === 'number' ? d.temp : DEFAULT_STATE.temp,
  };
}

/** The mirror doc: a room summary (top level) plus each side's own state. */
export interface Mirror {
  room: RoomLightsState;
  bulbs: Partial<Record<Side, RoomLightsState>>;
}
export function readMirror(d: FirebaseFirestore.DocumentData | undefined): Mirror {
  const room = readState(d) ?? DEFAULT_STATE;
  const bulbs: Partial<Record<Side, RoomLightsState>> = {};
  for (const side of ['left', 'right'] as const) {
    const s = readState(d?.bulbs?.[side]);
    if (s) bulbs[side] = s;
  }
  return { room, bulbs };
}

/**
 * The commands that put the lights back to a saved mirror — each side on its own when both sides
 * are known (they may differ), else the room. An OFF light gets its look back first, then power
 * off, so the next "on" shows what it had (not whatever was set in between).
 */
export function restoreInputs(m: Mirror): RoomLightsInput[] {
  const one = (st: RoomLightsState, bulb?: Side): RoomLightsInput[] => {
    const brightness = Math.max(1, st.brightness || 50);
    const look: RoomLightsInput =
      st.mode === 'color' ? { kind: 'color', rgb: st.rgb, brightness, bulb } : { kind: 'white', temp: st.temp, brightness, bulb };
    return st.on ? [look] : [look, { kind: 'power', on: false, bulb }];
  };
  if (m.bulbs.left && m.bulbs.right) return [...one(m.bulbs.left, 'left'), ...one(m.bulbs.right, 'right')];
  return one(m.room);
}

/** Room summary is a presentation projection, not readback evidence. */
function combine(states: RoomLightsState[], fallback: RoomLightsState): RoomLightsState {
  if (!states.length) return fallback;
  return { ...(states.find(s => s.on) ?? states[0]), on: states.some(s => s.on) };
}

export type RoomLightGuard = (tx: Transaction) => Promise<boolean>;
export interface RoomLightsDeps {
  db: Firestore;
  room: CyncRoom;
  open: (signal?: AbortSignal) => Promise<CyncSession>;
  readbackMs?: number;
  priority?: 'normal' | 'test' | 'alarm';
  guard?: RoomLightGuard;
  now?: () => number;
  lockWaitMs?: number;
  /**
   * The invocation's one overall deadline (epoch ms, on `now`). A room operation does not start unless
   * `ROOM_OPERATION_BUDGET_MS` is left, so a callable's timeout can never cut one off holding the room.
   */
  deadlineAtMs?: number;
}

const PACKETS_SENT = Symbol('roomPacketsSent');
/**
 * Whether a failed room operation wrote any packet to the lights: false means the bulbs were never
 * told anything (busy, cancelled, out of time, could not connect), so the caller may safely retry.
 */
export function packetsSent(error: unknown): boolean | undefined {
  return typeof error === 'object' && error !== null ? (error as { [PACKETS_SENT]?: boolean })[PACKETS_SENT] : undefined;
}
export function tagPacketsSent(error: unknown, sent: boolean): void {
  if (typeof error === 'object' && error !== null && !Object.isFrozen(error)) {
    Object.defineProperty(error, PACKETS_SENT, { value: sent, configurable: true });
  }
}

interface Operation {
  operationId: string;
  revision: number;
}

export interface RoomLightObservation extends Operation {
  state: RoomLightsState;
  observedAtMs: number;
}

export interface RoomLightRequest extends Operation {
  state: RoomLightsState;
  requestedAtMs: number;
  controllerAcknowledged: boolean;
}

export interface RoomLightsResult extends Operation {
  state: RoomLightsState;
  bulbs: Partial<Record<Side, RoomLightsState>>;
  confirmed: boolean;
  reachable: boolean;
  fullyAddressable: boolean;
  configuredBulbs: Side[];
  coverage: Side[];
  observations: Partial<Record<Side, RoomLightObservation>>;
  requested: Partial<Record<Side, RoomLightRequest>>;
}

interface DeviceState {
  state: RoomLightsState;
  observation?: RoomLightObservation;
  request?: RoomLightRequest;
}
type DeviceStates = Record<string, DeviceState>;
type Bulb = CyncRoom['bulbs'][number];
const LOCK_WAIT_MS = 2_500;
const LOCK_RETRY_MS = 175;
const SESSION_OPEN_MS = 12_000;
const OPEN_CLEANUP_MS = 250;
const SESSION_IO_MS = 9_000;
/** The most one room operation can take: the lock wait, the open, the exchange and its transactions. */
export const ROOM_OPERATION_BUDGET_MS = LOCK_WAIT_MS + SESSION_OPEN_MS + OPEN_CLEANUP_MS + SESSION_IO_MS + 2_250;
/**
 * The room lock is a lease. Its holder is past every one of its own deadlines by then, and each packet
 * it sends is preceded by a transactional owner check, so a later caller may take an expired lease
 * (a worker killed mid-operation, or one that could not verify its socket closed) instead of the
 * room staying locked forever.
 */
export const ROOM_LEASE_MS = ROOM_OPERATION_BUDGET_MS + 5_000;
const ROOM_OPERATION_PATH = COLLECTIONS.roomLightOperations;
const lockRef = (db: Firestore) => db.collection(ROOM_OPERATION_PATH).doc('current');
const mirrorRef = (db: Firestore) => db.collection(ROOM_LIGHTS_DOC.collection).doc(ROOM_LIGHTS_DOC.id);

type HeldOperation = Operation & { devices: DeviceStates; fallback: RoomLightsState };

function checkOwner(d: FirebaseFirestore.DocumentData | undefined, op: Operation): void {
  if (d?.owner !== op.operationId || d?.revision !== op.revision) {
    throw new ServiceError('failed-precondition', 'This room-light operation is no longer current.');
  }
}

function clock(deps: RoomLightsDeps): number {
  return deps.now?.() ?? Date.now();
}

async function checkGuard(deps: RoomLightsDeps, tx: Transaction, writes: boolean): Promise<void> {
  if (deps.guard && !await deps.guard(tx)) {
    throw new ServiceError('failed-precondition', 'This room-light operation was cancelled.');
  }
  if (!writes || deps.priority === 'alarm') return;
  if (await isRealAlarmActive(deps.db, tx, clock(deps))) {
    throw new ServiceError('failed-precondition', 'The wake-up alarm is using the room lights.');
  }
  if (deps.priority !== 'test') {
    const pointer = (await tx.get(deps.db.collection(COLLECTIONS.alarm).doc('test'))).data();
    if (typeof pointer?.sessionId === 'string' && /^[a-f0-9-]{36}$/i.test(pointer.sessionId)) {
      const test = (await tx.get(deps.db.collection(COLLECTIONS.alarmTestSessions).doc(pointer.sessionId))).data();
      // A restore stuck past its limit no longer holds the room (alarmTest.ts abandons it and logs why).
      const since = typeof test?.restoringSince === 'number' ? test.restoringSince : test?.startedAt;
      const staleRestore = test?.phase === 'restoring' && typeof since === 'number'
        && clock(deps) - since >= TEST_RESTORE_LIMIT_MS;
      if ((test?.phase === 'capturing' || test?.phase === 'running' || test?.phase === 'restoring') && !staleRestore) {
        throw new ServiceError('failed-precondition', 'The alarm test is using the room lights.');
      }
    }
  }
}

async function acquire(deps: RoomLightsDeps, writes: boolean, by: string): Promise<HeldOperation> {
  const operationId = randomUUID();
  const ref = lockRef(deps.db);
  const roomKey = JSON.stringify([deps.room.homeId, deps.room.groupId, deps.room.bulbs
    .map(b => [b.meshIndex, b.side ?? null]).sort((a, b) => Number(a[0]) - Number(b[0]))]);
  const waitUntil = performance.now() + (deps.lockWaitMs ?? LOCK_WAIT_MS);
  let firstAttempt = true;
  do {
    const mayTryImmediately = firstAttempt;
    firstAttempt = false;
    const claimed = await deps.db.runTransaction(async tx => {
      const lock = (await tx.get(ref)).data();
      const leaseLive = typeof lock?.leaseExpiresAtMs === 'number' && lock.leaseExpiresAtMs > clock(deps);
      // A holder with no lease on record predates leases; it can only be a stuck lock.
      if (lock?.owner && leaseLive) return null;
      if (!mayTryImmediately && performance.now() >= waitUntil) return null;
      await checkGuard(deps, tx, writes);
      const previous = readMirror((await tx.get(mirrorRef(deps.db))).data());
      const matching = lock?.roomKey === roomKey;
      const legacy = !lock?.roomKey;
      const fallback = matching || legacy ? previous.room : DEFAULT_STATE;
      const devices: DeviceStates = {};
      for (const b of deps.room.bulbs) {
        const old = matching ? (lock?.devices as DeviceStates | undefined)?.[b.meshIndex] : undefined;
        devices[b.meshIndex] = old ?? { state: legacy && b.side ? previous.bulbs[b.side] ?? fallback : fallback };
      }
      const revision = (lock?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision) || revision <= 0) throw new Error('Invalid room-light operation revision.');
      tx.set(ref, {
        owner: operationId, revision, by, claimedAt: FieldValue.serverTimestamp(), roomKey, devices,
        leaseExpiresAtMs: clock(deps) + ROOM_LEASE_MS,
        ...(lock?.owner ? { tookOverFrom: { owner: lock.owner, by: lock.by ?? null, leaseExpiresAtMs: lock.leaseExpiresAtMs ?? null } } : { tookOverFrom: null }),
      });
      return { operationId, revision, devices, fallback };
    }, { maxAttempts: 3 });
    if (claimed) return claimed;
    const remaining = waitUntil - performance.now();
    if (remaining <= 0) break;
    await sleep(Math.min(LOCK_RETRY_MS, remaining));
  } while (performance.now() < waitUntil);
  throw new ServiceError('resource-exhausted', 'The room lights are busy. Try again shortly.');
}

async function beforeCommand(deps: RoomLightsDeps, op: Operation): Promise<void> {
  await deps.db.runTransaction(async tx => {
    checkOwner((await tx.get(lockRef(deps.db))).data(), op);
    await checkGuard(deps, tx, true);
  }, { maxAttempts: 3 });
}

async function release(deps: RoomLightsDeps, op: HeldOperation): Promise<void> {
  await deps.db.runTransaction(async tx => {
    const ref = lockRef(deps.db);
    const d = (await tx.get(ref)).data();
    if (d?.owner === op.operationId && d.revision === op.revision) {
      tx.set(ref, { ...d, owner: null, leaseExpiresAtMs: null });
    }
  }, { maxAttempts: 3 });
}

function isKnownSide(room: CyncRoom, b: Bulb): b is Bulb & { side: Side } {
  return !!b.side && room.bulbs.filter(other => other.side === b.side).length === 1;
}

function observedState(report: BulbState, fallback: RoomLightsState): RoomLightsState {
  return { ...summarizeBulbs([report], fallback), brightness: report.brightness };
}

function applyReports(deps: RoomLightsDeps, op: HeldOperation, reports: BulbState[]): void {
  const observedAtMs = clock(deps);
  for (const report of reports) {
    const target = op.devices[report.meshIndex];
    if (!target) continue;
    target.observation = {
      state: observedState(report, target.state),
      operationId: op.operationId, revision: op.revision, observedAtMs,
    };
    target.state = summarizeBulbs([report], target.state);
  }
}

function resultOf(
  deps: RoomLightsDeps, op: HeldOperation, targeted: Bulb[], match: (device: DeviceState) => boolean, reachable: boolean,
): RoomLightsResult {
  const bulbs: RoomLightsResult['bulbs'] = {};
  const observations: RoomLightsResult['observations'] = {};
  const requested: RoomLightsResult['requested'] = {};
  const configuredBulbs: Side[] = [];
  const coverage: Side[] = [];
  for (const b of deps.room.bulbs) {
    if (!isKnownSide(deps.room, b)) continue;
    configuredBulbs.push(b.side);
    const item = op.devices[b.meshIndex];
    bulbs[b.side] = item.state;
    if (item.request) requested[b.side] = item.request;
    if (item.observation) {
      observations[b.side] = item.observation;
      if (item.observation.operationId === op.operationId) coverage.push(b.side);
    }
  }
  const fullyAddressable = configuredBulbs.length === deps.room.bulbs.length;
  const confirmed = targeted.length > 0 && targeted.every(b => {
    const item = op.devices[b.meshIndex];
    return item.observation?.operationId === op.operationId && match(item);
  });
  return {
    operationId: op.operationId, revision: op.revision, confirmed, reachable, fullyAddressable,
    state: combine(deps.room.bulbs.map(b => op.devices[b.meshIndex].state), op.fallback),
    configuredBulbs, coverage, bulbs, observations, requested,
  };
}

async function publish(deps: RoomLightsDeps, op: HeldOperation, result: RoomLightsResult, by: string): Promise<void> {
  const ref = lockRef(deps.db);
  await deps.db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    checkOwner(current, op);
    const { state, ...evidence } = result;
    tx.set(mirrorRef(deps.db), {
      ...state, ...evidence, room: deps.room.name, by, updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(ref, { ...current, devices: op.devices });
  }, { maxAttempts: 3 });
}

function deadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const elapsed = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ServiceError('failed-precondition', message)), ms);
  });
  return Promise.race([promise, elapsed]).finally(() => clearTimeout(timer));
}

async function openSession(deps: RoomLightsDeps, retainLock: () => void): Promise<CyncSession> {
  const abort = new AbortController();
  const opening = deps.open(abort.signal);
  try {
    return await deadline(opening, SESSION_OPEN_MS, 'The lights did not connect in time.');
  } catch (error) {
    abort.abort();
    const cleanup = opening.then(session => session.close(), () => {});
    try {
      await deadline(cleanup, OPEN_CLEANUP_MS, 'The light connection did not close in time.');
    } catch {
      retainLock();
    }
    throw error;
  }
}

interface Dispatch {
  mesh: number;
  plan: Plan;
  bulbs: { bulb: Bulb; expected: RoomLightsState }[];
}

function prepareDispatch(deps: RoomLightsDeps, input: RoomLightsInput, op: HeldOperation): Dispatch[] {
  const individual = deps.room.bulbs.filter(b => input.bulb === undefined || b.side === input.bulb).map(bulb => {
    const item = op.devices[bulb.meshIndex];
    // A newer readback supersedes a previous request, while an unobserved
    // command still provides the latest intended settings for a partial tap.
    const newest = item.request && (!item.observation || item.observation.revision < item.request.revision)
      ? item.request.state : item.state;
    return { bulb, ...planRoomLights(input, newest) };
  });
  const first = individual[0];
  if (input.bulb === undefined && individual.every(item => JSON.stringify(item.plan) === JSON.stringify(first.plan))) {
    return [{ mesh: deps.room.groupId, plan: first.plan, bulbs: individual }];
  }
  return individual.map(item => ({ mesh: item.bulb.meshIndex, plan: item.plan, bulbs: [item] }));
}

function observedRequested(device: DeviceState, input: RoomLightsInput): boolean {
  const expected = device.request?.state;
  const observed = device.observation?.state;
  if (!expected || !observed || expected.on !== observed.on) return false;
  if (input.kind === 'power') return true;
  return expected.mode === observed.mode && expected.brightness === observed.brightness &&
    (expected.mode === 'white' ? expected.temp === observed.temp : expected.rgb.every((n, i) => n === observed.rgb[i]));
}

async function runRoomOperation(
  deps: RoomLightsDeps, by: string, input?: RoomLightsInput,
): Promise<RoomLightsResult> {
  const meshIndexes = new Set(deps.room.bulbs.map(b => b.meshIndex));
  if (meshIndexes.size === 0 || meshIndexes.size !== deps.room.bulbs.length) {
    throw new ServiceError('failed-precondition', 'The room-light configuration contains missing or duplicate bulbs.');
  }
  let sent = false;
  try {
    return await runHeldOperation(deps, by, input, () => { sent = true; });
  } catch (error) {
    tagPacketsSent(error, sent);
    throw error;
  }
}

async function runHeldOperation(
  deps: RoomLightsDeps, by: string, input: RoomLightsInput | undefined, onSend: () => void,
): Promise<RoomLightsResult> {
  if (deps.deadlineAtMs !== undefined && deps.deadlineAtMs - clock(deps) < ROOM_OPERATION_BUDGET_MS) {
    throw new ServiceError('deadline-exceeded', 'Not enough time left to drive the lights safely.');
  }
  const op = await acquire(deps, input !== undefined, by);
  let session: CyncSession | undefined;
  let safeToRelease = true;
  try {
    const dispatches = input ? prepareDispatch(deps, input, op) : [];
    const targeted = input ? dispatches.flatMap(d => d.bulbs.map(b => b.bulb)) : deps.room.bulbs;
    const matches = (device: DeviceState) => input ? observedRequested(device, input) : true;
    let reachable = false;
    let failure: unknown;
    let active = true;
    const requireActive = () => {
      if (!active) throw new ServiceError('failed-precondition', 'This room-light operation ended.');
    };
    try {
      session = await openSession(deps, () => { safeToRelease = false; });
      const connected = session;
      const exchange = async () => {
        for (const dispatch of dispatches) {
          async function beforeSend() {
            requireActive();
            await beforeCommand(deps, op);
            requireActive();
            const requestedAtMs = clock(deps);
            for (const { bulb, expected } of dispatch.bulbs) {
              op.devices[bulb.meshIndex].request = {
                state: expected, operationId: op.operationId, revision: op.revision, requestedAtMs, controllerAcknowledged: false,
              };
            }
            onSend(); // the packet is written next
          }
          const controller = await connected.command((id, seq) => buildPacket(dispatch.plan, dispatch.mesh, id, seq), beforeSend);
          requireActive();
          if (controller === null) throw new ServiceError('failed-precondition', 'The lights did not answer.');
          reachable = true;
          for (const { bulb, expected } of dispatch.bulbs) {
            const device = op.devices[bulb.meshIndex];
            device.request!.controllerAcknowledged = true;
            device.state = expected;
          }
        }
        const reports = await connected.readStates(deps.readbackMs ?? (input ? 1200 : 2000));
        requireActive();
        reachable ||= reports.some(report => !!op.devices[report.meshIndex]);
        applyReports(deps, op, reports);
      };
      await deadline(exchange(), SESSION_IO_MS, 'The lights stopped answering.');
    } catch (error) {
      failure = error;
    } finally {
      active = false;
      try { session?.close(); } catch (error) {
        safeToRelease = false;
        failure ??= error;
      }
    }
    const result = resultOf(deps, op, targeted, matches, reachable);
    await publish(deps, op, result, by);
    if (failure) throw failure;
    return result;
  } finally {
    if (safeToRelease) await release(deps, op);
  }
}

export async function setRoomLightsCore(deps: RoomLightsDeps, rawInput: unknown, by = 'kiosk'): Promise<RoomLightsResult> {
  const parsed = RoomLightsInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new ServiceError('invalid-argument', 'Not a valid light setting.');
  if (parsed.data.bulb) {
    const matches = deps.room.bulbs.filter(b => b.side === parsed.data.bulb);
    if (matches.length !== 1) throw new ServiceError('invalid-argument', `There is no unique ${parsed.data.bulb} light.`);
  }
  return runRoomOperation(deps, by, parsed.data);
}

export async function refreshRoomLightsCore(deps: RoomLightsDeps): Promise<RoomLightsResult> {
  return runRoomOperation(deps, 'refresh');
}
