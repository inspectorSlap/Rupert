import { useEffect, useState } from 'react';
import { NOT_CONNECTED, type HouseRequest, type HouseResult, type HouseRoom } from '../lib/houseLights';

/**
 * The helper on the kiosk's own computer (pi/house-lights.py). It holds the key to the house's lights; the page has none.
 * Chromium lets the page ask it only with the rule pi/house-lights.sh writes.
 */
const HELPER = 'http://127.0.0.1:4917/lights';
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The room as the house tells it, kept up to date. Null until the first answer. */
export function useHouseLights(): HouseRoom | null {
  const [room, setRoom] = useState<HouseRoom | null>(null);
  useEffect(() => {
    const leaving = new AbortController();
    void (async () => {
      let version = -1;
      while (!leaving.signal.aborted) {
        try {
          const answer = await fetch(version < 0 ? HELPER : `${HELPER}?after=${version}`, { signal: leaving.signal, cache: 'no-store' });
          if (!answer.ok) throw new Error(`the helper answered ${answer.status}`);
          const told = (await answer.json()) as HouseRoom;
          version = told.version;
          setRoom(told);
        } catch {
          if (leaving.signal.aborted) return;
          version = -1;
          setRoom(NOT_CONNECTED);
          await pause(3000);
        }
      }
    })();
    return () => leaving.abort();
  }, []);
  return room;
}

/** Ask once. An answer that never came says nothing about the lights: `unknown`, and never asked again by itself. */
export async function askHouse(asked: HouseRequest): Promise<HouseResult> {
  try {
    const answer = await fetch(HELPER, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(asked) });
    return answer.ok ? ((await answer.json()) as { result: HouseResult }).result : 'invalid';
  } catch {
    return 'unknown';
  }
}
