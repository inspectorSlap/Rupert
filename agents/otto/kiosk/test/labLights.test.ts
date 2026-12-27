import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { labRequest } from '../src/lib/labBridge';
import { LabLightsController, roomMatches } from '../src/lib/labLights';
import type { LightRefresh, LightRequest, LightState, RoomLights } from '../src/store/roomLights';

const white = (on = true): LightState => ({ on, brightness: 60, mode: 'white', rgb: [255, 255, 255], temp: 30 });
const BEFORE: RoomLights = {
  ...white(),
  reachable: true,
  confirmed: true,
  bulbs: { left: white(), right: { ...white(), mode: 'color', rgb: [0, 0, 255] } },
};

/** A fake room: commands change it, the mirror reads it, the store persists across "reloads". */
function rig(opts: { bulbsIgnoreFirstRestores?: number; denyStorage?: boolean; denyDirtyWrite?: boolean } = {}) {
  let verification: 'all' | 'none' | 'partial' | 'stale' | 'offline' = 'all';
  let revision = 0;
  const sent: LightRequest[] = [];
  let room: RoomLights = structuredClone(BEFORE);
  let ignore = opts.bulbsIgnoreFirstRestores ?? 0;
  const storage: { v: string | null } = { v: null };
  const apply = (r: LightRequest) => {
    const sides = r.bulb ? [r.bulb] : (['left', 'right'] as const);
    for (const s of sides) {
      const b = { ...(room.bulbs[s] ?? white()) };
      if (r.kind === 'power') b.on = r.on;
      if (r.kind === 'color') Object.assign(b, { on: true, mode: 'color', rgb: r.rgb, brightness: r.brightness ?? b.brightness });
      if (r.kind === 'white') Object.assign(b, { on: true, mode: 'white', temp: r.temp, brightness: r.brightness ?? b.brightness });
      room = { ...room, bulbs: { ...room.bulbs, [s]: b } };
    }
  };
  const make = () =>
    new LabLightsController({
      send: async (r) => {
        sent.push(r);
        // A flaky bulb: the first N restore commands (non-lab brightness 60) are dropped.
        if (ignore > 0 && 'brightness' in r && r.brightness === 60) {
          ignore--;
          return;
        }
        apply(r);
      },
      refresh: async (): Promise<LightRefresh> => {
        if (verification === 'offline') throw new Error('offline');
        revision++;
        const operationId = 'refresh-' + revision;
        const coverage = verification === 'none' ? [] : verification === 'partial' ? ['right'] as const : ['left', 'right'] as const;
        const observations: LightRefresh['observations'] = {};
        for (const side of coverage) {
          observations[side] = {
            state: structuredClone(room.bulbs[side]!),
            operationId: verification === 'stale' ? 'previous' : operationId,
            revision,
            observedAtMs: Date.now(),
          };
        }
        return { operationId, revision, observations, configuredBulbs: ['left', 'right'], fullyAddressable: true,
          coverage: [...coverage], confirmed: coverage.length === 2, reachable: coverage.length > 0 };
      },
      store: {
        get: () => storage.v,
        set: (v) => {
          if (opts.denyStorage || (opts.denyDirtyWrite && JSON.parse(v).dirty)) throw new Error('blocked');
          storage.v = v;
        },
        clear: () => (storage.v = null),
      },
      sleep: async () => {},
      debounceMs: 10,
      verifyDelayMs: 0,
    });
  return { sent, storage, make, verifyWith: (value: typeof verification) => { verification = value; }, get room() { return room; } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function settle(c: LabLightsController) {
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(20);
  }
  await c.idle();
}

describe('LabLightsController', () => {
  it('follows the board while open, then restores the room and confirms it', async () => {
    const r = rig();
    const c = r.make();
    c.enter();
    c.push({ left: 'off', right: 'off' });
    await settle(c);
    expect(r.sent).toEqual([labRequest('off')]);
    c.push({ left: 'red', right: 'red' });
    await settle(c);
    expect(r.room.bulbs.left?.rgb).toEqual([255, 0, 0]);
    c.leave();
    await settle(c);
    expect(roomMatches(r.room, BEFORE)).toBe(true);
    expect(r.storage.v).toBeNull(); // confirmed → snapshot dropped
  });

  it('rapid in/out never snapshots the lab colours as "before"', async () => {
    const r = rig();
    const c = r.make();
    c.enter();
    c.push({ left: 'green', right: 'green' });
    await settle(c);
    // Out and straight back in before anything settles, several times.
    for (let i = 0; i < 4; i++) {
      c.leave();
      await vi.advanceTimersByTimeAsync(5);
      c.enter();
      c.push({ left: 'green', right: 'green' });
      await vi.advanceTimersByTimeAsync(5);
    }
    await settle(c);
    expect(r.room.bulbs.left?.rgb).toEqual([0, 255, 0]); // still following the board
    c.leave();
    await settle(c);
    expect(roomMatches(r.room, BEFORE)).toBe(true); // back to the ORIGINAL room
  });

  it('re-entering mid-restore keeps the original snapshot and re-sends the board', async () => {
    const r = rig();
    const c = r.make();
    c.enter();
    c.push({ left: 'red', right: 'off' });
    await settle(c);
    c.leave();
    await vi.advanceTimersByTimeAsync(15); // restore under way
    c.enter();
    c.push({ left: 'red', right: 'off' });
    await settle(c);
    expect(r.room.bulbs.left?.rgb).toEqual([255, 0, 0]);
    expect(r.room.bulbs.right?.on).toBe(false);
    c.leave();
    await settle(c);
    expect(roomMatches(r.room, BEFORE)).toBe(true);
  });

  it('retries a restore the bulbs did not take', async () => {
    const r = rig({ bulbsIgnoreFirstRestores: 2 });
    const c = r.make();
    c.enter();
    c.push({ left: 'purple', right: 'purple' });
    await settle(c);
    c.leave();
    await settle(c);
    expect(roomMatches(r.room, BEFORE)).toBe(true);
    expect(r.storage.v).toBeNull();
  });

  it('a restart while the lab owned the lights restores them at startup', async () => {
    const r = rig();
    const c1 = r.make();
    c1.enter();
    c1.push({ left: 'cyan', right: 'cyan' });
    await settle(c1);
    expect(r.storage.v).not.toBeNull(); // persisted "before"
    // Kiosk reloads: a new controller, nobody in the lab.
    const c2 = r.make();
    c2.recover();
    await settle(c2);
    expect(roomMatches(r.room, BEFORE)).toBe(true);
    expect(r.storage.v).toBeNull();
  });

  it.each(['none', 'partial', 'stale', 'offline'] as const)('retains recovery on %s readback even when expected looks match', async (mode) => {
    const r = rig();
    const c = r.make();
    c.enter();
    c.push({ left: 'red', right: 'red' });
    await settle(c);
    const before = r.storage.v;
    expect(before).not.toBeNull();
    r.verifyWith(mode);
    c.leave();
    await settle(c);
    expect(roomMatches(r.room, BEFORE)).toBe(true);
    expect(r.storage.v).toBe(before);
    r.verifyWith('all');
    r.make().recover();
    await vi.advanceTimersByTimeAsync(40);
    expect(r.storage.v).toBeNull();
  });

  it.each([{ denyStorage: true }, { denyDirtyWrite: true }])('never takes the lights if recovery cannot be written (%j)', async (options) => {
    const r = rig(options);
    const c = r.make();
    c.enter();
    c.push({ left: 'red', right: 'red' });
    await settle(c);
    expect(r.sent).toEqual([]);
  });

  it('keeps the board target queued until a complete initial observation is available', async () => {
    const r = rig();
    const c = r.make();
    r.verifyWith('partial');
    c.enter();
    c.push({ left: 'red', right: 'red' });
    await settle(c);
    expect(r.sent).toEqual([]);
    r.verifyWith('all');
    c.recover();
    await settle(c);
    expect(r.sent).toEqual([labRequest('red')]);
  });

  it('opening and closing the lab without touching anything sends nothing', async () => {
    const r = rig();
    const c = r.make();
    c.enter();
    await settle(c);
    c.leave();
    await settle(c);
    expect(r.sent).toEqual([]);
    expect(r.storage.v).toBeNull();
  });
});
