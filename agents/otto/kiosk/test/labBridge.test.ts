import { describe, expect, it } from 'vitest';
import { labRequest, parseLabMessage, planLabRequests, restoreRequests } from '../src/lib/labBridge';
import type { RoomLights } from '../src/store/roomLights';

describe('labRequest', () => {
  it('off is power off, white is a warm white, colours are RGB', () => {
    expect(labRequest('off')).toStrictEqual({ kind: 'power', on: false }); // no bulb key: "both"
    expect(labRequest('white', 'left')).toMatchObject({ kind: 'white', temp: 10, bulb: 'left' });
    expect(labRequest('red', 'right')).toEqual({ kind: 'color', rgb: [255, 0, 0], brightness: 100, bulb: 'right' });
  });
});

describe('parseLabMessage', () => {
  it('maps L1/L2 to left/right; a one-light level drives both bulbs', () => {
    expect(parseLabMessage({ source: 'otto-lab', type: 'lights', state: { L1: 'white' } })).toEqual({
      type: 'lights',
      lights: { left: 'white', right: 'white' },
    });
  });
  it('parses chapter progress', () => {
    expect(parseLabMessage({ source: 'otto-lab', type: 'progress', solved: 12, total: 12, complete: true })).toEqual({
      type: 'progress',
      solved: 12,
      total: 12,
      complete: true,
    });
  });
  it('ignores other sources and unknown colours', () => {
    expect(parseLabMessage({ type: 'lights', state: { L1: 'red' } })).toBeNull();
    expect(parseLabMessage({ source: 'otto-lab', type: 'lights', state: { L1: 'magenta' } })).toBeNull();
    expect(parseLabMessage('nope')).toBeNull();
  });
});

describe('planLabRequests', () => {
  it('sends one group command when both bulbs change to the same colour', () => {
    expect(planLabRequests({}, { left: 'off', right: 'off' })).toEqual([labRequest('off')]);
  });
  it('sends only the bulb that changed', () => {
    expect(planLabRequests({ left: 'off', right: 'off' }, { left: 'red', right: 'off' })).toEqual([labRequest('red', 'left')]);
  });
  it('sends nothing when nothing changed', () => {
    expect(planLabRequests({ left: 'red', right: 'off' }, { left: 'red', right: 'off' })).toEqual([]);
  });
});

describe('restoreRequests', () => {
  const base = { on: true, brightness: 60, mode: 'white' as const, rgb: [255, 255, 255] as [number, number, number], temp: 30 };
  it('restores each bulb, re-darkening one that was off after giving its look back', () => {
    const room: RoomLights = {
      ...base,
      reachable: true,
      confirmed: true,
      bulbs: { left: { ...base, mode: 'color', rgb: [0, 0, 255] }, right: { ...base, on: false } },
    };
    expect(restoreRequests(room)).toEqual([
      { kind: 'color', rgb: [0, 0, 255], brightness: 60, bulb: 'left' },
      { kind: 'white', temp: 30, brightness: 60, bulb: 'right' },
      { kind: 'power', on: false, bulb: 'right' },
    ]);
  });
  it('falls back to the room summary when bulbs are unknown', () => {
    expect(restoreRequests({ ...base, reachable: true, confirmed: false, bulbs: {} })).toEqual([
      { kind: 'white', temp: 30, brightness: 60 },
    ]);
    expect('bulb' in restoreRequests({ ...base, reachable: true, confirmed: false, bulbs: {} })[0]).toBe(false);
  });
});
