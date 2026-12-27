import { describe, it, expect } from 'vitest';
import { AlarmTestSchema, confirmedTestMirror } from '../src/services/alarmTest';
import { restoreInputs, type RoomLightsResult, type RoomLightsState } from '../src/services/roomLights';
const white: RoomLightsState = { on: true, brightness: 60, mode: 'white', rgb: [255, 255, 255], temp: 30 };
const mirror = { room: white, bulbs: { left: white, right: white } };
const observation = (): RoomLightsResult => ({
  state: white, bulbs: mirror.bulbs, confirmed: true, reachable: true, requested: {}, fullyAddressable: true, configuredBulbs: ['left', 'right'],
  operationId: 'fresh', revision: 2, coverage: ['left', 'right'],
  observations: {
    left: { state: white, operationId: 'fresh', revision: 2, observedAtMs: 100 },
    right: { state: white, operationId: 'fresh', revision: 2, observedAtMs: 100 },
  },
});
describe('test restoration evidence', () => {
  it('requires a session identity and rejects extra authority', () => {
    expect(AlarmTestSchema.safeParse({ action: 'end' }).success).toBe(false);
    expect(AlarmTestSchema.safeParse({ action: 'end', sessionId: 'ce8d79ec-bd34-4f12-87de-7aa802ffbdec', force: true }).success).toBe(false);
  });
  it('accepts fresh matching reports covering every configured bulb', () => {
    expect(confirmedTestMirror(observation(), mirror)).toEqual(mirror);
  });
  it('rejects partial, stale, unlabeled and nonmatching evidence despite a matching mirror', () => {
    const partial = observation(); partial.coverage = ['right'];
    const stale = observation(); stale.observations.left!.operationId = 'old';
    const missing = observation(); missing.fullyAddressable = false;
    const wrong = observation(); wrong.observations.left!.state = { ...white, temp: 90 };
    for (const seen of [partial, stale, missing, wrong]) expect(confirmedTestMirror(seen, mirror)).toBeNull();
  });
  it('off reports prove power only, not retained off colour', () => {
    const seen = observation(); seen.observations.right!.state = { ...white, on: false, brightness: 0, temp: 0 };
    expect(confirmedTestMirror(seen, { ...mirror, bulbs: { left: white, right: { ...white, on: false } } })).not.toBeNull();
  });
  it('retains sequential per-bulb appearance then off restoration', () => {
    expect(restoreInputs({ room: white, bulbs: { left: white, right: { ...white, on: false } } }))
      .toEqual([{ kind: 'white', temp: 30, brightness: 60, bulb: 'left' },
        { kind: 'white', temp: 30, brightness: 60, bulb: 'right' }, { kind: 'power', on: false, bulb: 'right' }]);
  });
});
