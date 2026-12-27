/**
 * The kiosk's check-in. The functions side judges the kiosk by `deviceState/kiosk.lastHeartbeat`, which only
 * the `heartbeat` callable writes: past `STALE_HEARTBEAT_MS` (functions/src/services/schedules.ts) without a
 * check-in, `evaluateSchedules` marks the kiosk offline and Otto's 15-minute status report
 * (`ottoStatusHeartbeat`, functions/src/exchange/status.ts) shows it red; with none on record, yellow.
 *
 * One beat every third of that window, so two missed beats (a cold start, a Wi-Fi blip) still leave the kiosk
 * green. functions/test/otto-status.test.ts holds the two constants together.
 *
 * Pure (no Firebase, no Vite env) so the functions tests can import it; the wiring is `startKioskHeartbeat`
 * in ../firebase.ts.
 */
export const HEARTBEAT_INTERVAL_MS = 60_000;

/** What the `heartbeat` callable accepts (functions/src/lib/types.ts `HeartbeatInput`). */
export interface HeartbeatPayload {
  appVersion: string;
  uptime: number;
  chromiumVersion?: string;
}

/** The payload for one beat: the loaded bundle (so a deploy's pickup shows), seconds since load, Chromium's version. */
export function heartbeatPayload(x: { bundle: string | null; uptimeMs: number; userAgent: string }): HeartbeatPayload {
  const chromium = /(?:Chromium|Chrome)\/([\d.]+)/.exec(x.userAgent)?.[1];
  return {
    appVersion: x.bundle ?? 'dev',
    uptime: Math.max(0, Math.round(x.uptimeMs / 1000)),
    ...(chromium ? { chromiumVersion: chromium } : {}),
  };
}

/**
 * Beat now, then every `intervalMs`, while the page runs. A failed beat (offline, not signed in yet, a cold
 * function) is dropped and the next tick tries again; a beat still in flight is never doubled. Returns stop().
 */
export function startHeartbeat(beat: () => Promise<unknown>, intervalMs: number = HEARTBEAT_INTERVAL_MS): () => void {
  let inFlight = false;
  const tick = (): void => {
    if (inFlight) return;
    inFlight = true;
    beat()
      .catch(() => {
        /* dropped; the next tick retries */
      })
      .finally(() => {
        inFlight = false;
      });
  };
  tick();
  const handle = setInterval(tick, intervalMs);
  return () => clearInterval(handle);
}
