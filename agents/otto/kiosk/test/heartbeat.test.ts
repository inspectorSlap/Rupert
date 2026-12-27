import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_INTERVAL_MS, heartbeatPayload, startHeartbeat } from '../src/lib/heartbeat';

describe('startHeartbeat (the kiosk check-in loop)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('beats at once, then every interval, until stopped', async () => {
    const beat = vi.fn().mockResolvedValue(undefined);
    const stop = startHeartbeat(beat);
    expect(beat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(beat).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(beat).toHaveBeenCalledTimes(5);
    stop();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(beat).toHaveBeenCalledTimes(5);
  });

  it('a failed beat is dropped and the next tick tries again', async () => {
    const beat = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined);
    const stop = startHeartbeat(beat, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(beat).toHaveBeenCalledTimes(2);
    stop();
  });

  it('never doubles a beat still in flight', async () => {
    let release: () => void = () => {};
    const beat = vi.fn(() => new Promise<void>((r) => { release = r; }));
    const stop = startHeartbeat(beat, 1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(beat).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(beat).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('heartbeatPayload (what the heartbeat callable records)', () => {
  const PI_UA = 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.58 Safari/537.36';

  it('names the loaded bundle, whole seconds since load, and the Chromium version', () => {
    expect(heartbeatPayload({ bundle: 'assets/index-abc123.js', uptimeMs: 90_400, userAgent: PI_UA })).toEqual({
      appVersion: 'assets/index-abc123.js',
      uptime: 90,
      chromiumVersion: '130.0.6723.58',
    });
  });

  it('dev build and a non-Chromium browser: no bundle hash, no Chromium version', () => {
    expect(heartbeatPayload({ bundle: null, uptimeMs: 0, userAgent: 'Mozilla/5.0 Firefox/131.0' })).toEqual({
      appVersion: 'dev',
      uptime: 0,
    });
  });
});
