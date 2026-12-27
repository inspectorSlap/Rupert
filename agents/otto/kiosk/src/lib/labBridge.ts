import type { LightRequest, LightState, RoomLights, Side } from '../store/roomLights';

/**
 * The puzzle lab ↔ the room's real ceiling lights.
 *
 * A chapter runs in an iframe (kiosk/public/lab/…) and posts `{source:'otto-lab', type:'lights',
 * state:{L1, L2}}` on every board change. L1 is the left bulb, L2 the right. The lab never talks to
 * the bulbs: this module turns its colour names into setRoomLights requests (the
 * kiosk submits input, the server drives the hardware).
 *
 * Each setRoomLights call opens a Cync session (≈1 s), and a child flips switches faster than that,
 * so the sender is latest-wins: a short debounce, one call in flight, and when it lands only the
 * newest board state is sent. A state that is the same on both sides goes as one group command.
 */

export type LabColor = 'off' | 'red' | 'green' | 'yellow' | 'blue' | 'purple' | 'cyan' | 'white';
export type LabLights = Record<Side, LabColor>;

const RGB: Record<Exclude<LabColor, 'off' | 'white'>, [number, number, number]> = {
  red: [255, 0, 0],
  green: [0, 255, 0],
  yellow: [255, 200, 0],
  blue: [0, 60, 255],
  purple: [150, 0, 255],
  cyan: [0, 230, 255],
};
/** "white" in the lab is a warm white (handoff contract), not the RGB channels all on. */
const WARM_WHITE = 10;

const LAB_COLORS = new Set<string>(['off', 'red', 'green', 'yellow', 'blue', 'purple', 'cyan', 'white']);

/**
 * `bulb` only when one is meant. An undefined key would cross the callable as `null`, which the
 * server's strict schema rejects — "both" is the key left out.
 */
function withBulb<T extends object>(req: T, bulb?: Side): T & { bulb?: Side } {
  return bulb ? { ...req, bulb } : req;
}

/** The request that makes one light (or both, with no `bulb`) show a lab colour. */
export function labRequest(color: LabColor, bulb?: Side): LightRequest {
  if (color === 'off') return withBulb({ kind: 'power' as const, on: false }, bulb);
  if (color === 'white') return withBulb({ kind: 'white' as const, temp: WARM_WHITE, brightness: 100 }, bulb);
  return withBulb({ kind: 'color' as const, rgb: RGB[color], brightness: 100 }, bulb);
}

/** Parse a message from the lab iframe; anything else (other sources, bad shapes) is null. */
export type LabMessage =
  | { type: 'ready' }
  | { type: 'lights'; lights: LabLights }
  | { type: 'solved'; level: number; stars: number; kind: string }
  | { type: 'later'; level: number; title: string; story: string }
  | { type: 'progress'; solved: number; total: number; complete: boolean };

export function parseLabMessage(data: unknown): LabMessage | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.source !== 'otto-lab') return null;
  if (d.type === 'ready') return { type: 'ready' };
  if (d.type === 'lights') {
    const st = d.state as Record<string, unknown> | undefined;
    const l1 = st?.L1;
    // A one-light level is "the ceiling lights": both bulbs follow L1.
    const l2 = st?.L2 ?? l1;
    if (typeof l1 !== 'string' || typeof l2 !== 'string' || !LAB_COLORS.has(l1) || !LAB_COLORS.has(l2)) return null;
    return { type: 'lights', lights: { left: l1 as LabColor, right: l2 as LabColor } };
  }
  if (d.type === 'solved' && typeof d.level === 'number') {
    return { type: 'solved', level: d.level, stars: typeof d.stars === 'number' ? d.stars : 0, kind: String(d.kind ?? '') };
  }
  if (d.type === 'progress' && typeof d.solved === 'number' && typeof d.total === 'number') {
    return { type: 'progress', solved: d.solved, total: d.total, complete: d.complete === true };
  }
  if (d.type === 'later' && typeof d.level === 'number') {
    return { type: 'later', level: d.level, title: String(d.title ?? ''), story: String(d.story ?? '') };
  }
  return null;
}

/** The requests that move the bulbs from `sent` to `target` (one group command when they match). */
export function planLabRequests(sent: Partial<LabLights>, target: LabLights): LightRequest[] {
  const changed = (['left', 'right'] as const).filter((s) => sent[s] !== target[s]);
  if (changed.length === 0) return [];
  if (changed.length === 2 && target.left === target.right) return [labRequest(target.left)];
  return changed.map((s) => labRequest(target[s], s));
}

/**
 * The requests that put the room back the way it was before the lab took it over: each bulb on
 * its own when both are known, else the room summary. An OFF light gets its look back first, then
 * power off, so its next "on" is what it had. (Mirrors functions/src/services/roomLights.ts
 * `restoreInputs`.)
 */
export function restoreRequests(saved: RoomLights): LightRequest[] {
  const one = (st: LightState, bulb?: Side): LightRequest[] => {
    const brightness = Math.max(1, st.brightness || 50);
    const look: LightRequest =
      st.mode === 'color'
        ? withBulb({ kind: 'color' as const, rgb: st.rgb, brightness }, bulb)
        : withBulb({ kind: 'white' as const, temp: st.temp, brightness }, bulb);
    return st.on ? [look] : [look, withBulb({ kind: 'power' as const, on: false }, bulb)];
  };
  const { left, right } = saved.bulbs;
  if (left && right) return [...one(left, 'left'), ...one(right, 'right')];
  return one(saved);
}
