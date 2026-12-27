import { useEffect, useState } from 'react';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, ensureSignedIn, functions, onAuthStateChanged } from '../firebase';

/**
 * The room's ceiling lights, as the server last saw them (`roomLights/current`, written only by the
 * setRoomLights / refreshRoomLights callables). The kiosk renders this and sends requests; it never
 * talks to the bulbs and holds no Cync credentials.
 */
export type Side = 'left' | 'right';

/** One light's look (the room summary, or a single bulb). */
export interface LightState {
  on: boolean;
  brightness: number;
  mode: 'color' | 'white';
  rgb: [number, number, number];
  /** 0 = warmest … 100 = coolest */
  temp: number;
}

export interface RoomLights extends LightState {
  /** Each bulb's own state (present once the server has mirrored per-bulb state). */
  bulbs: Partial<Record<Side, LightState>>;
  /** false when the last command or refresh got no answer from the bulbs */
  reachable: boolean;
  /** true when the bulbs reported this state themselves */
  confirmed: boolean;
}

/** `bulb` absent = both together (the default). */
export type LightRequest = (
  | { kind: 'color'; rgb: [number, number, number]; brightness?: number }
  | { kind: 'white'; temp: number; brightness?: number }
  | { kind: 'brightness'; brightness: number }
  | { kind: 'power'; on: boolean }
) & { bulb?: Side };

function readLight(d: Record<string, unknown> | undefined): LightState | undefined {
  if (!d || typeof d !== 'object') return undefined;
  return {
    on: d.on === true,
    brightness: typeof d.brightness === 'number' ? d.brightness : 100,
    mode: d.mode === 'color' ? 'color' : 'white',
    rgb: Array.isArray(d.rgb) && d.rgb.length === 3 ? (d.rgb as [number, number, number]) : [255, 255, 255],
    temp: typeof d.temp === 'number' ? d.temp : 30,
  };
}

/** Parse the `roomLights/current` mirror (null when absent or unreadable). */
export function parseRoomLights(d: Record<string, unknown> | undefined): RoomLights | null {
  const room = readLight(d);
  if (!d || !room) return null;
  const raw = (d.bulbs ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const bulbs: Partial<Record<Side, LightState>> = {};
  for (const side of ['left', 'right'] as const) {
    const b = readLight(raw[side]);
    if (b) bulbs[side] = b;
  }
  return { ...room, bulbs, reachable: d.reachable !== false, confirmed: d.confirmed === true };
}

/** One read of the mirror (no listener). */
export async function readRoomLights(): Promise<RoomLights | null> {
  await ensureSignedIn();
  const snap = await getDoc(doc(db, 'roomLights', 'current'));
  return parseRoomLights(snap.data());
}

export function useRoomLights(): RoomLights | null {
  const [lights, setLights] = useState<RoomLights | null>(null);
  useEffect(() => {
    let unsub: (() => void) | undefined;
    ensureSignedIn().catch(() => {});
    const off = onAuthStateChanged(auth, (user) => {
      if (!user || unsub) return;
      unsub = onSnapshot(
        doc(db, 'roomLights', 'current'),
        (snap) => setLights(parseRoomLights(snap.data())),
        () => setLights(null),
      );
    });
    return () => {
      off();
      unsub?.();
    };
  }, []);
  return lights;
}

export interface LightCommandResult extends LightRefresh {
  requested: Partial<Record<Side, {
    operationId: string;
    revision: number;
    controllerAcknowledged: boolean;
  }>>;
}

export async function sendLights(req: LightRequest): Promise<LightCommandResult> {
  const result = await httpsCallable<LightRequest, LightCommandResult>(functions, 'setRoomLights')(req);
  return result.data;
}

export interface LightRefresh {
  operationId: string;
  revision: number;
  configuredBulbs: Side[];
  fullyAddressable: boolean;
  observations: Partial<Record<Side, {
    state: LightState;
    operationId: string;
    revision: number;
    observedAtMs: number;
  }>>;
  coverage: Side[];
  reachable: boolean;
  confirmed: boolean;
}

export async function refreshLights(): Promise<LightRefresh> {
  const result = await httpsCallable<unknown, LightRefresh>(functions, 'refreshRoomLights')({});
  return result.data;
}

/** What a light actually looks like, for on-screen glows: RGB as-is, white as warm→cool. */
export function displayColor(l: Pick<LightState, 'mode' | 'rgb' | 'temp'>): string {
  if (l.mode === 'color') return `rgb(${l.rgb[0]}, ${l.rgb[1]}, ${l.rgb[2]})`;
  const t = Math.max(0, Math.min(100, l.temp)) / 100;
  const warm = [255, 176, 96];
  const cool = [214, 230, 255];
  const c = warm.map((w, i) => Math.round(w + (cool[i] - w) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}
