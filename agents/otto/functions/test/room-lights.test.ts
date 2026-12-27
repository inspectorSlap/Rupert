import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { FakeFirestore } from './helpers/fake-firestore';
import { ServiceError } from '../src/lib/errors';
import { TONE_RGB, splitFrames, type BulbState } from '../src/lib/cync/protocol';
import { openCyncSession, parseCyncSecret, type CyncRoom, type CyncSession, type CyncSocket } from '../src/lib/cync/session';
import {
  DEFAULT_STATE,
  ROOM_OPERATION_BUDGET_MS,
  packetsSent,
  RoomLightsInputSchema,
  planRoomLights,
  refreshRoomLightsCore,
  setRoomLightsCore,
  summarizeBulbs,
} from '../src/services/roomLights';

const ROOM: CyncRoom = {
  homeId: 1000000001,
  groupId: 32770,
  name: 'Bedroom Ceiling',
  bulbs: [
    { name: 'Bedroom Ceiling Light R', meshIndex: 5, side: 'right' },
    { name: 'Bedroom Ceiling Light L', meshIndex: 6, side: 'left' },
  ],
  controllers: [1234567890, 1234567891],
};

/** Mesh id as it sits in a command payload: bytes 21-22, little-endian. */
const meshOf = (packet: Buffer) => packet.readUInt16LE(5 + 21);

function fakeSession(opts: { ackOn?: number | null; report?: BulbState[] } = {}) {
  const sent: { controller: number; packet: Buffer }[] = [];
  let closed = false;
  const session: CyncSession = {
    async command(build, beforeSend) {
      for (const c of ROOM.controllers) {
        await beforeSend?.();
        sent.push({ controller: c, packet: build(c, 7) });
        if (opts.ackOn === undefined || opts.ackOn === c) return c;
      }
      return null;
    },
    async readStates() {
      return opts.report ?? [];
    },
    close() {
      closed = true;
    },
  };
  return { session, sent, isClosed: () => closed };
}

describe('room lights input: what, never where', () => {
  it('rejects any attempt to name a target', () => {
    for (const bad of [
      { kind: 'color', rgb: [255, 0, 0], groupId: 1 },
      { kind: 'power', on: true, deviceId: 'jens-room' },
      { kind: 'white', temp: 10, room: 'Family Room' },
      { kind: 'color', rgb: [255, 0, 0], bulb: 'middle' },
      { kind: 'color', rgb: [255, 0, 0], bulb: 7 },
    ]) {
      expect(RoomLightsInputSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('rejects out-of-range values', () => {
    expect(RoomLightsInputSchema.safeParse({ kind: 'color', rgb: [256, 0, 0] }).success).toBe(false);
    expect(RoomLightsInputSchema.safeParse({ kind: 'brightness', brightness: 0 }).success).toBe(false);
    expect(RoomLightsInputSchema.safeParse({ kind: 'white', temp: 101 }).success).toBe(false);
  });
});

describe('planRoomLights', () => {
  it('a color keeps the current brightness', () => {
    const { plan, expected } = planRoomLights({ kind: 'color', rgb: [255, 0, 0] }, { ...DEFAULT_STATE, brightness: 40 });
    expect(plan).toEqual({ kind: 'combo', state: { on: true, brightness: 40, tone: TONE_RGB, rgb: [255, 0, 0] } });
    expect(expected.mode).toBe('color');
  });
  it('a brightness tap keeps the current color', () => {
    const prev = { ...DEFAULT_STATE, mode: 'color' as const, rgb: [0, 60, 255] as [number, number, number] };
    const { plan } = planRoomLights({ kind: 'brightness', brightness: 25 }, prev);
    expect(plan).toEqual({ kind: 'combo', state: { on: true, brightness: 25, tone: TONE_RGB, rgb: [0, 60, 255] } });
  });
  it('white sends the temperature as the tone byte', () => {
    const { plan } = planRoomLights({ kind: 'white', temp: 10, brightness: 60 }, DEFAULT_STATE);
    expect(plan).toEqual({ kind: 'combo', state: { on: true, brightness: 60, tone: 10, rgb: [255, 255, 255] } });
  });
  it('off is power-only, so the color survives to the next on', () => {
    const prev = { ...DEFAULT_STATE, mode: 'color' as const, rgb: [255, 0, 0] as [number, number, number] };
    const { plan, expected } = planRoomLights({ kind: 'power', on: false }, prev);
    expect(plan).toEqual({ kind: 'power', on: false });
    expect(expected).toEqual({ ...prev, on: false });
  });
});

describe('summarizeBulbs', () => {
  it('reads color mode from the bulbs', () => {
    const s = summarizeBulbs(
      [
        { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] },
        { meshIndex: 6, on: true, brightness: 100, tone: TONE_RGB, rgb: [248, 0, 0] },
      ],
      DEFAULT_STATE,
    );
    expect(s).toMatchObject({ on: true, brightness: 100, mode: 'color', rgb: [255, 0, 0] });
  });
  it('keeps the last brightness while off', () => {
    const s = summarizeBulbs([{ meshIndex: 5, on: false, brightness: 0, tone: 10, rgb: [0, 0, 0] }], { ...DEFAULT_STATE, brightness: 70 });
    expect(s).toMatchObject({ on: false, brightness: 70, mode: 'white', temp: 10 });
  });
  it('falls back to the expectation when no bulb reported', () => {
    expect(summarizeBulbs([], DEFAULT_STATE)).toBe(DEFAULT_STATE);
  });
});

describe('setRoomLightsCore', () => {
  let fake: FakeFirestore;
  let db: Firestore;
  beforeEach(() => {
    fake = new FakeFirestore();
    db = fake as unknown as Firestore;
  });

  it('only ever addresses the room group from the secret', async () => {
    const f = fakeSession({ ackOn: ROOM.controllers[1] });
    await setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'color', rgb: [140, 0, 255] });
    expect(f.sent).toHaveLength(2); // first controller silent, second acked
    for (const { packet } of f.sent) expect(meshOf(packet)).toBe(ROOM.groupId);
    expect(f.isClosed()).toBe(true);
  });

  it('mirrors the bulbs’ reported state for the kiosk', async () => {
    const report: BulbState = { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] };
    const f = fakeSession({ report: [report, { ...report, meshIndex: 6 }] });
    const r = await setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'color', rgb: [255, 0, 0] });
    expect(r.confirmed).toBe(true);
    expect(fake.docs.get('roomLights/current')).toMatchObject({ on: true, mode: 'color', rgb: [255, 0, 0], confirmed: true, reachable: true });
  });

  it('drives one bulb by side, and only by its own mesh index', async () => {
    const f = fakeSession({ report: [{ meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [140, 0, 255] }] });
    await setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'color', rgb: [140, 0, 255], bulb: 'right' });
    expect(meshOf(f.sent[0].packet)).toBe(5);
    const f2 = fakeSession();
    await setRoomLightsCore({ db, room: ROOM, open: async () => f2.session }, { kind: 'color', rgb: [255, 0, 0], bulb: 'left' });
    expect(meshOf(f2.sent[0].packet)).toBe(6);
  });

  it('refuses a side the room does not have', async () => {
    const oneBulb: CyncRoom = { ...ROOM, bulbs: [ROOM.bulbs[0]] };
    await expect(
      setRoomLightsCore({ db, room: oneBulb, open: async () => fakeSession().session }, { kind: 'power', on: true, bulb: 'left' }),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('mirrors each side separately, and a one-side change leaves the other alone', async () => {
    const open = (report: BulbState[]) => async () => fakeSession({ report }).session;
    const red = { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] as const };
    await setRoomLightsCore(
      { db, room: ROOM, open: open([red, { ...red, meshIndex: 6 }]) },
      { kind: 'color', rgb: [255, 0, 0] },
    );
    // Left goes blue; no readback this time, so left uses the expectation and right keeps red.
    await setRoomLightsCore({ db, room: ROOM, open: open([]) }, { kind: 'color', rgb: [0, 60, 255], bulb: 'left' });
    const doc = fake.docs.get('roomLights/current')!;
    expect(doc.bulbs.left).toMatchObject({ mode: 'color', rgb: [0, 60, 255] });
    expect(doc.bulbs.right).toMatchObject({ mode: 'color', rgb: [255, 0, 0] });
    expect(doc.on).toBe(true);
  });

  it('a side brightness tap keeps that side’s own color', async () => {
    fake.docs.set('roomLights/current', {
      ...DEFAULT_STATE,
      bulbs: { left: { ...DEFAULT_STATE, mode: 'color', rgb: [0, 60, 255] }, right: { ...DEFAULT_STATE, mode: 'color', rgb: [255, 0, 0] } },
    });
    const f = fakeSession();
    await setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'brightness', brightness: 25, bulb: 'left' });
    const p = f.sent[0].packet;
    // combo payload tail: on, brightness, tone, r, g, b
    expect([...p.subarray(p.length - 8, p.length - 2)]).toEqual([1, 25, TONE_RGB, 0, 60, 255]);
  });

  it('reports fresh coverage separately and requires the target to match', async () => {
    const red: BulbState = { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] };
    const rightOnly = fakeSession({ report: [red] });
    const desired = { kind: 'color', rgb: [255, 0, 0], bulb: 'left' };
    const partial = await setRoomLightsCore({ db, room: ROOM, open: async () => rightOnly.session }, desired);
    expect(partial).toMatchObject({
      confirmed: false, coverage: ['right'], configuredBulbs: ['right', 'left'], fullyAddressable: true,
      observations: { right: { operationId: partial.operationId, revision: partial.revision } },
      requested: { left: { controllerAcknowledged: true, operationId: partial.operationId } },
    });
    expect(partial.observations.left).toBeUndefined();

    const wrongColor = fakeSession({ report: [{ ...red, meshIndex: 6, rgb: [0, 0, 255] }] });
    const mismatch = await setRoomLightsCore({ db, room: ROOM, open: async () => wrongColor.session }, desired);
    expect(mismatch).toMatchObject({
      confirmed: false, coverage: ['left'],
      observations: { left: { state: { rgb: [0, 0, 255] } } },
      requested: { left: { state: { rgb: [255, 0, 0] } } },
    });
    expect(mismatch.observations.right?.operationId).toBe(partial.operationId);

    const both = fakeSession({ report: [red, { ...red, meshIndex: 6 }] });
    const refresh = await refreshRoomLightsCore({ db, room: ROOM, open: async () => both.session });
    expect(refresh).toMatchObject({ confirmed: true, coverage: ['right', 'left'] });
    expect(refresh.observations.left?.operationId).toBe(refresh.operationId);
    expect(refresh.observations.right?.operationId).toBe(refresh.operationId);

    const empty = await refreshRoomLightsCore({ db, room: ROOM, open: async () => fakeSession().session });
    expect(empty).toMatchObject({ confirmed: false, reachable: false, coverage: [] });
    expect(empty.observations.left?.operationId).toBe(refresh.operationId);
  });

  it('uses a newer observation rather than an older requested look for a brightness tap', async () => {
    await setRoomLightsCore({ db, room: ROOM, open: async () => fakeSession().session },
      { kind: 'color', rgb: [255, 0, 0], bulb: 'right' });
    const blue: BulbState = { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [0, 60, 255] };
    await refreshRoomLightsCore({ db, room: ROOM, open: async () => fakeSession({ report: [blue] }).session });
    const f = fakeSession();
    await setRoomLightsCore({ db, room: ROOM, open: async () => f.session },
      { kind: 'brightness', brightness: 25, bulb: 'right' });
    const packet = f.sent[0].packet;
    expect([...packet.subarray(packet.length - 8, packet.length - 2)]).toEqual([1, 25, TONE_RGB, 0, 60, 255]);
  });

  it('uses separate packets when group brightness must preserve different bulb looks', async () => {
    fake.docs.set('roomLights/current', {
      ...DEFAULT_STATE,
      bulbs: { left: { ...DEFAULT_STATE, mode: 'color', rgb: [0, 60, 255] }, right: { ...DEFAULT_STATE, temp: 65 } },
    });
    const f = fakeSession();
    await setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'brightness', brightness: 25 });
    const packets = f.sent.map(({ packet }) => [meshOf(packet), ...packet.subarray(packet.length - 8, packet.length - 2)]);
    expect(packets).toEqual([[5, 1, 25, 65, 255, 255, 255], [6, 1, 25, TONE_RGB, 0, 60, 255]]);
  });

  it('never treats unlabeled configured bulbs as complete public restoration coverage', async () => {
    const room = { ...ROOM, bulbs: [ROOM.bulbs[0], { ...ROOM.bulbs[1], side: undefined }] };
    const f = fakeSession({ report: [ { meshIndex: 5, on: false, brightness: 0, tone: 30, rgb: [0, 0, 0] } ] });
    const r = await refreshRoomLightsCore({ db, room, open: async () => f.session });
    expect(r).toMatchObject({ confirmed: false, configuredBulbs: ['right'], coverage: ['right'], fullyAddressable: false });
  });

  it('keeps a live lease rather than stealing it', async () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    fake.docs.set('roomLightOperations/current', { owner: 'previous-owner', revision: 3, leaseExpiresAtMs: now + 1_000 });
    const open = vi.fn(async () => fakeSession().session);
    await expect(refreshRoomLightsCore({ db, room: ROOM, open, lockWaitMs: 0, now: () => now }))
      .rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(open).not.toHaveBeenCalled();
    expect(fake.docs.get('roomLightOperations/current')?.owner).toBe('previous-owner');
  });

  it.each([
    ['an expired lease', { leaseExpiresAtMs: Date.parse('2026-11-20T12:00:00Z') - 1 }],
    ['a crash-held lock from before leases', { claimedAt: new Date(0) }],
  ])('takes over %s', async (_name, held) => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    fake.docs.set('roomLightOperations/current', { owner: 'previous-owner', revision: 3, ...held });
    const f = fakeSession();
    const open = vi.fn(async () => f.session);
    await refreshRoomLightsCore({ db, room: ROOM, open, lockWaitMs: 0, now: () => now });
    const lock = fake.docs.get('roomLightOperations/current');
    expect(lock).toMatchObject({ owner: null, revision: 4, tookOverFrom: { owner: 'previous-owner' } });
  });

  it('reports whether a failed operation wrote any packet', async () => {
    const unreachable = await setRoomLightsCore(
      { db, room: ROOM, open: async () => { throw new Error('GE unreachable'); } }, { kind: 'power', on: true },
    ).catch((error: unknown) => error);
    expect(packetsSent(unreachable)).toBe(false);
  });

  it('does not start an operation the invocation has no time left to finish', async () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const open = vi.fn(async () => fakeSession().session);
    const failure = await setRoomLightsCore(
      { db, room: ROOM, open, now: () => now, deadlineAtMs: now + ROOM_OPERATION_BUDGET_MS - 1 },
      { kind: 'power', on: true },
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'deadline-exceeded' });
    expect(packetsSent(failure)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(fake.docs.get('roomLightOperations/current')).toBeUndefined();
  });

  it('retains ownership when a connection does not stop by the opening deadline', async () => {
    vi.useFakeTimers();
    try {
      let finishOpen!: (s: CyncSession) => void;
      const f = fakeSession();
      const open = vi.fn((_signal?: AbortSignal) => new Promise<CyncSession>(resolve => { finishOpen = resolve; }));
      const failed = expect(refreshRoomLightsCore({ db, room: ROOM, open })).rejects.toThrow('connect in time');
      await vi.advanceTimersByTimeAsync(12_250);
      await failed;
      expect(open.mock.calls[0][0]?.aborted).toBe(true);
      const held = fake.docs.get('roomLightOperations/current')?.owner;
      expect(held).toEqual(expect.any(String));
      finishOpen(f.session);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.isClosed()).toBe(true);
      expect(f.sent).toEqual([]);
      expect(fake.docs.get('roomLightOperations/current')?.owner).toBe(held);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the room unreachable when no controller acks', async () => {
    const f = fakeSession({ ackOn: null });
    await expect(
      setRoomLightsCore({ db, room: ROOM, open: async () => f.session }, { kind: 'power', on: true }),
    ).rejects.toBeInstanceOf(ServiceError);
    expect(fake.docs.get('roomLights/current')).toMatchObject({ reachable: false });
    expect(f.isClosed()).toBe(true);
  });

  it('refuses a bad request before touching the lights', async () => {
    let opened = false;
    await expect(
      setRoomLightsCore({ db, room: ROOM, open: async () => ((opened = true), fakeSession().session) }, { kind: 'color', rgb: [1, 2] }),
    ).rejects.toBeInstanceOf(ServiceError);
    expect(opened).toBe(false);
  });
});

describe('the CYNC_CREDENTIALS secret', () => {
  it('requires a room target', () => {
    expect(() => parseCyncSecret(JSON.stringify({ user_id: 1, authorize: 'x' }))).toThrow(/discover/);
    expect(parseCyncSecret(JSON.stringify({ user_id: 1, authorize: 'x', access_token: 'ignored', room: ROOM })).room).toEqual(ROOM);
  });
});

describe('openCyncSession over a fake socket', () => {
  function fakeSocket(onWrite: (b: Buffer, push: (hex: string) => void) => void) {
    const handlers: Record<string, ((b?: any) => void)[]> = {};
    const writes: Buffer[] = [];
    const push = (hex: string) => setTimeout(() => handlers.data?.forEach((h) => h(Buffer.from(hex, 'hex'))), 0);
    const socket: CyncSocket = {
      write: (b: Buffer) => {
        writes.push(b);
        onWrite(b, push);
        return true;
      },
      on: (ev: string, cb: (b?: any) => void) => {
        (handlers[ev] ??= []).push(cb);
        return socket;
      },
      removeListener: (ev: string, cb: (b?: any) => void) => {
        handlers[ev] = (handlers[ev] ?? []).filter(handler => handler !== cb);
        return socket;
      },
      destroy: () => undefined,
    };
    return { socket, writes };
  }
  const secret = { user_id: 12345, authorize: 'abc123', room: ROOM };

  it('closes a connection that resolves after cancellation without writing login bytes', async () => {
    const { socket, writes } = fakeSocket(() => {});
    const destroy = vi.spyOn(socket, 'destroy');
    const abort = new AbortController();
    let finishOpen!: (s: CyncSocket) => void;
    const connected = openCyncSession(secret, {
      connect: () => new Promise(resolve => { finishOpen = resolve; }), signal: abort.signal,
    });
    const rejected = expect(connected).rejects.toThrow('session is cancelled');
    abort.abort();
    finishOpen(socket);
    await rejected;
    expect(destroy).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  });

  it('checks cancellation again before falling back to the second controller', async () => {
    const { socket, writes } = fakeSocket((bytes, push) => {
      if (bytes[0] === 0x13) push('1800000000');
    });
    const s = await openCyncSession(secret, { connect: async () => socket, ackTimeoutMs: 1 });
    try {
      const guard = vi.fn(async () => {});
      guard.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('cancelled'));
      await expect(s.command(() => Buffer.from('7300000000', 'hex'), guard)).rejects.toThrow('cancelled');
      expect(guard).toHaveBeenCalledTimes(2);
      expect(writes).toHaveLength(2); // login plus the first controller; no fallback packet
    } finally {
      s.close();
    }
  });

  it('logs in, then resolves a command on its ack', async () => {
    const { socket } = fakeSocket((b, push) => {
      if (b[0] === 0x13) push('1800000000');
      else {
        const seq = b.readUInt16BE(9).toString(16).padStart(4, '0');
        push(`7b00000007${b.subarray(5, 9).toString('hex')}${seq}00`);
      }
    });
    const s = await openCyncSession(secret, { connect: async () => socket });
    const controller = await s.command((c, seq) =>
      Buffer.concat([Buffer.from('7300000006', 'hex'), Buffer.from(c.toString(16).padStart(8, '0'), 'hex'), Buffer.from(seq.toString(16).padStart(4, '0'), 'hex')]),
    );
    expect(controller).toBe(ROOM.controllers[0]);
    s.close();
  });

  it('fails cleanly when Cync rejects the login', async () => {
    const { socket } = fakeSocket((b, push) => {
      if (b[0] === 0x13) push('1e00000000');
    });
    await expect(openCyncSession(secret, { connect: async () => socket })).rejects.toMatchObject({ reason: 'login' });
  });

  it('times out to null when nothing acks', async () => {
    const { socket } = fakeSocket((b, push) => {
      if (b[0] === 0x13) push('1800000000');
    });
    const s = await openCyncSession(secret, { connect: async () => socket, ackTimeoutMs: 20 });
    expect(await s.command((c, seq) => Buffer.from([0x73, 0, 0, 0, 0, c & 0xff, seq & 0xff]))).toBeNull();
    s.close();
  });

  it('splitFrames sanity for the login reply', () => {
    expect(splitFrames(Buffer.from('1800000000', 'hex')).frames[0].type).toBe(0x18);
  });
});
