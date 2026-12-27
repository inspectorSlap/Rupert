import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { FRAME, MAX_CYNC_PAYLOAD_BYTES, comboPacket, splitFrames } from '../src/lib/cync/protocol';
import { openCyncSession, type CyncSecret } from '../src/lib/cync/session';

const secret: CyncSecret = {
  user_id: 42, authorize: 'synthetic-login',
  room: {
    homeId: 1, groupId: 2, name: 'Fixture room',
    bulbs: [{ name: 'Fixture bulb', meshIndex: 5 }],
    controllers: [3, 4],
  },
};

function packet(type: number, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function status() {
  const payload = Buffer.alloc(26);
  Buffer.from([1, 1, 6]).copy(payload, 4);
  Buffer.from([5, 1, 75, 20, 100, 110, 120]).copy(payload, 10);
  return packet(FRAME.status, payload);
}

function fixture() {
  const deadlines = new Map<() => void, number>();
  const schedule = (task: () => void, ms: number) => {
    deadlines.set(task, ms);
    return () => { deadlines.delete(task); };
  };
  class Socket extends EventEmitter {
    write = vi.fn((_packet: Buffer) => true);
    destroy = vi.fn(() => { this.emit('close'); });
  }
  const socket = new Socket();
  const opening = openCyncSession(secret, {
    connect: async () => socket, loginTimeoutMs: 8, ackTimeoutMs: 4,
    partialFrameTimeoutMs: 3, schedule,
  });
  return { socket, opening, deadlines };
}

const command = (controller: number, seq: number) =>
  comboPacket(controller, seq, 2, { on: true, brightness: 50, tone: 20, rgb: [255, 255, 255] });

describe('Cync frame assembly and session ownership', () => {
  it('handles a fragmented login, coalesced acknowledgement/report, and a full 256-entry state dump', async () => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    const login = packet(FRAME.loginOk);
    socket.emit('data', login.subarray(0, 2));
    expect([...deadlines.values()].sort()).toEqual([3, 8]);
    socket.emit('data', login.subarray(2));
    const session = await opening;
    expect(deadlines.size).toBe(0);

    const sent = session.command(command);
    const ack = packet(FRAME.ack, socket.write.mock.calls.at(-1)![0].subarray(5, 11));
    const stateRead = session.readStates(50);
    const dump = Buffer.alloc(22 + 256 * 24 + 1);
    dump[13] = 0x52;
    for (let i = 0; i < 256; i++) dump[22 + i * 24] = i;
    dump[22 + 5 * 24 + 8] = 1;
    dump[22 + 5 * 24 + 12] = 88;
    socket.emit('data', Buffer.concat([ack, status(), packet(FRAME.command, dump), ack]));
    await expect(sent).resolves.toBe(3);
    [...deadlines].find(([, ms]) => ms === 50)![0]();
    await expect(stateRead).resolves.toMatchObject([{ meshIndex: 5, on: true, brightness: 88 }]);
    expect(deadlines.size).toBe(0);
    session.close();
  });

  it('handles near-cap payload fragments followed by coalesced frames above the per-frame cap', async () => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk));
    const session = await opening;
    const frame = packet(0xff, Buffer.alloc(MAX_CYNC_PAYLOAD_BYTES));
    for (let offset = 0; offset < frame.length - 100; offset += 100) {
      socket.emit('data', frame.subarray(offset, offset + 100));
    }
    expect([...deadlines.values()]).toEqual([3]);
    const tailOffset = Math.ceil((frame.length - 100) / 100) * 100;
    socket.emit('data', Buffer.concat([frame.subarray(tailOffset), frame, frame]));
    expect(socket.destroy).not.toHaveBeenCalled();
    expect(deadlines.size).toBe(0);
    session.close();
  });

  it('rejects an oversized length from a fragmented header before retaining its body', async () => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk));
    const session = await opening;
    const commandResult = expect(session.command(command)).rejects.toMatchObject({ reason: 'protocol' });
    const readResult = expect(session.readStates(50)).rejects.toMatchObject({ reason: 'protocol' });
    const header = Buffer.from('73ffffffff', 'hex');
    socket.emit('data', header.subarray(0, 4));
    expect(socket.destroy).not.toHaveBeenCalled();
    socket.emit('data', header.subarray(4));
    await Promise.all([commandResult, readResult]);
    expect(() => splitFrames(header)).toThrow(/supported size/);
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect(deadlines.size).toBe(0);
  });

  it('uses one absolute deadline for partial-frame trickles', async () => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk));
    const session = await opening;
    const readResult = expect(session.readStates(50)).rejects.toMatchObject({ reason: 'protocol' });
    const frame = status();
    socket.emit('data', frame.subarray(0, 2));
    const partial = [...deadlines].find(([, ms]) => ms === 3)![0];
    socket.emit('data', frame.subarray(2, 7));
    expect(deadlines.get(partial)).toBe(3);
    partial();
    await readResult;
    expect(deadlines.size).toBe(0);
  });

  it.each(['end', 'close', 'error', 'explicit'])('terminates every waiter and excludes late traffic on %s', async reason => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk));
    const session = await opening;
    const type = reason === 'explicit' ? 'closed' : 'transport';
    const first = expect(session.command(command)).rejects.toMatchObject({ reason: type });
    const second = expect(session.command(command)).rejects.toMatchObject({ reason: type });
    // A read ends with what it collected when GE hangs up (the command before it already landed).
    const read = type === 'transport'
      ? expect(session.readStates(50)).resolves.toEqual([])
      : expect(session.readStates(50)).rejects.toMatchObject({ reason: type });
    const beforeClose = socket.write.mock.calls.length;
    if (reason === 'explicit') session.close();
    else socket.emit(reason, new Error('test peer disconnected'));
    await Promise.all([first, second, read]);
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect(deadlines.size).toBe(0);
    expect(socket.listenerCount('data')).toBe(0);
    expect(socket.listenerCount('error')).toBe(1);
    socket.emit('data', packet(FRAME.command, Buffer.alloc(7)));
    expect(() => socket.emit('error', new Error('late error'))).not.toThrow();
    await expect(session.command(command)).rejects.toMatchObject({ reason: type });
    if (type === 'transport') await expect(session.readStates(1)).resolves.toEqual([]);
    else await expect(session.readStates(1)).rejects.toMatchObject({ reason: type });
    expect(socket.write).toHaveBeenCalledTimes(beforeClose);
    session.close();
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('releases a pending login and its deadlines on transport close', async () => {
    const { socket, opening, deadlines } = fixture();
    const failure = expect(opening).rejects.toMatchObject({ reason: 'transport' });
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk).subarray(0, 1));
    socket.emit('close');
    await failure;
    expect(deadlines.size).toBe(0);
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('keeps an acknowledged command and the states reported before GE closes the socket', async () => {
    const { socket, opening, deadlines } = fixture();
    await Promise.resolve();
    socket.emit('data', packet(FRAME.loginOk));
    const session = await opening;
    const sent = session.command(command);
    socket.emit('data', packet(FRAME.ack, socket.write.mock.calls.at(-1)![0].subarray(5, 11)));
    await expect(sent).resolves.toBe(3);
    const read = session.readStates(50);
    socket.emit('data', status());
    socket.emit('end');
    await expect(read).resolves.toMatchObject([{ meshIndex: 5, on: true }]);
    expect(deadlines.size).toBe(0);
    session.close();
  });
});
