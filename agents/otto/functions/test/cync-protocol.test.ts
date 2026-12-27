import { describe, it, expect } from 'vitest';
import {
  TONE_RGB,
  ackSeq,
  comboPacket,
  loginPacket,
  parseBulbStates,
  powerPacket,
  splitFrames,
  stateRequestPacket,
} from '../src/lib/cync/protocol';

// Golden packets for an invented controller and group. The builders were first proved byte for byte against
// the Python reference (nikshriv/cync_lights cync_hub.py) for a real pair; these are the same builders' output.
const CONTROLLER = 1234567890;
const GROUP = 32770;
const GOLDEN = {
  comboRed: '7300000022499602d2012c007e00000000f8f0100000000000000280f000000164feff0000d47e',
  comboWhite: '7300000022499602d2012d007e00000000f8f0100000000000000280f00000013c0affffffb67e',
  on: '730000001f499602d2012e007e00000000f8d00d0000000000000280d00000010000307e',
  off: '730000001f499602d2012f007e00000000f8d00d0000000000000280d000000000002f7e',
  state: '7300000018499602d20130007e00000000f85206000000ffff0000567e',
  login: '1300000010030000303900066162633132330000b4',
};

describe('cync packet builders match the Python reference byte-for-byte', () => {
  it('combo: RGB red at 100%', () => {
    const p = comboPacket(CONTROLLER, 300, GROUP, { on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] });
    expect(p.toString('hex')).toBe(GOLDEN.comboRed);
  });
  it('combo: warm white (temp 10) at 60%', () => {
    const p = comboPacket(CONTROLLER, 301, GROUP, { on: true, brightness: 60, tone: 10, rgb: [255, 255, 255] });
    expect(p.toString('hex')).toBe(GOLDEN.comboWhite);
  });
  it('power on / off', () => {
    expect(powerPacket(CONTROLLER, 302, GROUP, true).toString('hex')).toBe(GOLDEN.on);
    expect(powerPacket(CONTROLLER, 303, GROUP, false).toString('hex')).toBe(GOLDEN.off);
  });
  it('state request', () => {
    expect(stateRequestPacket(CONTROLLER, 304).toString('hex')).toBe(GOLDEN.state);
  });
  it('login', () => {
    expect(loginPacket(12345, 'abc123').toString('hex')).toBe(GOLDEN.login);
  });
  it('every frame header length matches its payload', () => {
    for (const h of Object.values(GOLDEN)) {
      const b = Buffer.from(h, 'hex');
      expect(b.readUInt32BE(1)).toBe(b.length - 5);
    }
  });
});

describe('frame parsing', () => {
  it('splits a stream and keeps a partial tail', () => {
    const ack = Buffer.from('7b00000007' + '499602d2' + '012c' + '00', 'hex');
    const partial = Buffer.from('7b000000', 'hex');
    const { frames, rest } = splitFrames(Buffer.concat([ack, ack, partial]));
    expect(frames).toHaveLength(2);
    expect(ackSeq(frames[0])).toBe(300);
    expect(rest.toString('hex')).toBe('7b000000');
  });

  it('reads bulb states from a 0x43 status push', () => {
    const rec = (mesh: number, on: number, bri: number, tone: number, rgb: number[]) =>
      Buffer.from([0, 0, 0, mesh, on, bri, tone, ...rgb, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const payload = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 1, 1, 6]),
      rec(5, 1, 100, TONE_RGB, [255, 0, 0]),
      rec(6, 0, 0, 10, [0, 0, 0]),
    ]);
    const states = parseBulbStates({ type: 0x43, payload });
    expect(states).toEqual([
      { meshIndex: 5, on: true, brightness: 100, tone: TONE_RGB, rgb: [255, 0, 0] },
      { meshIndex: 6, on: false, brightness: 0, tone: 10, rgb: [0, 0, 0] },
    ]);
  });

  it('ignores frames that carry no state', () => {
    expect(parseBulbStates({ type: 0x7b, payload: Buffer.alloc(30) })).toEqual([]);
  });
});
