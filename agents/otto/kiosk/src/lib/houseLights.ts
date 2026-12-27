/**
 * The room's lights through the house's own system: what its helper on this computer says (pi/house-lights.py), what a tap
 * asks for, and what the page says about it. The house decides which lights, colours and scenes there are.
 */
export interface HouseRoom {
  /** Newer pictures have another number. */
  version: number;
  connected: boolean;
  /** Both bulbs as one light. `level` and `tone` are null when nobody can name one for both. */
  room: { available: boolean; on: boolean; level: number | null; mixed: boolean; tone: string | null; tones: string[] } | null;
  bulbs: { id: string; label: string; available: boolean; on: boolean | null }[];
  scenes: { id: string; available: boolean; active: boolean; canSave: boolean; canUndo: boolean }[];
}

export type HouseRequest =
  | { do: 'power'; on: boolean; bulb?: string }
  | { do: 'level'; level: number }
  | { do: 'tone'; tone: string }
  | { do: 'scene' | 'save' | 'undo'; scene: string };

/** `unknown`: it was sent, and nobody can say whether the lights followed. */
export type HouseResult = 'done' | 'not-sent' | 'refused' | 'failed' | 'unknown' | 'busy' | 'offline' | 'invalid';

export const NOT_CONNECTED: HouseRoom = { version: -1, connected: false, room: null, bulbs: [], scenes: [] };

/** The house's tones, as they look on a screen. */
const TONES: Record<string, string> = {
  candle: 'rgb(255, 150, 60)',
  warm: 'rgb(255, 190, 120)',
  neutral: 'rgb(255, 232, 205)',
  daylight: 'rgb(214, 230, 255)',
  red: 'rgb(255, 40, 40)',
  green: 'rgb(60, 235, 80)',
  blue: 'rgb(50, 90, 255)',
  purple: 'rgb(165, 60, 255)',
};
export const toneColor = (tone: string | null): string => (tone && TONES[tone]) || 'rgb(255, 214, 160)';

/** "all_off" as a person writes it. */
export function nameOf(id: string): string {
  const words = id.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The room as it will look once this is done, for the instant glow. A scene is not guessed: the house knows what is in it. */
export function preview(now: HouseRoom, asked: HouseRequest): HouseRoom {
  if (!now.room) return now;
  const scenes = now.scenes.map((s) => ({ ...s, active: false }));
  switch (asked.do) {
    case 'power': {
      const bulbs = now.bulbs.map((b) => (b.available && (!asked.bulb || asked.bulb === b.id) ? { ...b, on: asked.on } : b));
      return { ...now, bulbs, scenes, room: { ...now.room, on: bulbs.some((b) => b.on === true) } };
    }
    case 'level':
      return { ...now, scenes, room: { ...now.room, level: asked.level, mixed: false } };
    case 'tone':
      return { ...now, scenes, room: { ...now.room, tone: asked.tone } };
    default:
      return now;
  }
}

/** Why the lights can't be used now, or null. */
export function trouble(now: HouseRoom | null): string | null {
  if (!now) return 'Finding the lights…';
  if (!now.connected || !now.room) return 'Can’t reach the house right now. This page keeps trying.';
  if (!now.room.available) return 'The lights aren’t answering. Is the wall switch off? They come back by themselves when it’s on.';
  return null;
}

/** What to say about how a request ended, or null when the lights say it themselves. */
export function outcome(asked: HouseRequest, result: HouseResult): string | null {
  const saving = asked.do === 'save' || asked.do === 'undo';
  switch (result) {
    case 'done':
      if (asked.do === 'save') return `${nameOf(asked.scene)} is saved.`;
      return asked.do === 'undo' ? `${nameOf(asked.scene)} is back how it was.` : null;
    case 'unknown':
      // Some bulbs change and never report it, so for a tap this is no news: whoever tapped can see the lights.
      return saving ? 'That may not have saved. Tap the scene to see.' : null;
    case 'not-sent':
      return 'No light was there to change.';
    case 'busy':
      return 'Still working on the last one. Tap again in a sec.';
    case 'offline':
      return 'Can’t reach the house right now, so nothing was sent.';
    default:
      return saving ? 'That didn’t save. Try again.' : 'The house didn’t take that one.';
  }
}

/**
 * One request at a time, and only the newest tap waits: ten taps on ten colours send the first and the last. Nothing is sent
 * twice, and a tap that was replaced ends without a word (null).
 */
export function oneAtATime(send: (r: HouseRequest) => Promise<HouseResult>): (r: HouseRequest) => Promise<HouseResult | null> {
  let going = false;
  let next: { asked: HouseRequest; end: (r: HouseResult | null) => void } | null = null;
  const run = async (asked: HouseRequest): Promise<HouseResult> => {
    going = true;
    try {
      return await send(asked);
    } catch {
      return 'unknown';
    } finally {
      going = false;
      const waiting = next;
      next = null;
      if (waiting) void run(waiting.asked).then(waiting.end);
    }
  };
  return (asked) => {
    if (!going) return run(asked);
    next?.end(null);
    return new Promise((end) => {
      next = { asked, end };
    });
  };
}
