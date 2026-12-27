/**
 * DEV-only clock override — the debugging harness's time machine. The kiosk derives
 * EVERYTHING (theme, screensaver, phases, alarms, guidance) from a single `now`, so
 * overriding `now` at the source lets you see any moment: "what does bedtime look like?",
 * "jump to Wednesday's practice", "step into the shower alarm".
 *
 * In a production build (`import.meta.env.DEV === false`) `useClock` returns the real
 * clock and a null api — zero override surface ships. The DevBar drives the api.
 *
 * Initial override can come from the URL: `?t=19:30`, `?t=2026-09-23T19:30`,
 * `?t=2026-09-23` (defaults to 9am), optionally `&run=1` to advance instead of freeze.
 */
import { useEffect, useMemo, useState } from 'react';

const DEV = import.meta.env.DEV;

interface DevClock {
  running: boolean; // advancing at real speed (now = real + offsetMs) vs frozen (now = frozenMs)
  offsetMs: number;
  frozenMs: number;
}

export interface ClockApi {
  active: boolean; // an override is in effect (vs the real clock)
  running: boolean;
  setAt: (d: Date) => void; // freeze at a specific instant
  play: () => void; // resume advancing from the shown time
  pause: () => void; // freeze at the shown time
  step: (deltaMin: number) => void; // nudge ± minutes (works frozen or running)
  live: () => void; // clear the override → the real clock
}

const shownMs = (c: DevClock, realMs: number): number => (c.running ? realMs + c.offsetMs : c.frozenMs);

function parseTimeParam(raw: string): Date | null {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const d = new Date(s);
    return isNaN(+d) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, mo, da] = s.split('-').map(Number);
    return new Date(y, mo - 1, da, 9, 0, 0, 0);
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const d = new Date();
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    return d;
  }
  return null;
}

function initFromUrl(): DevClock | null {
  if (!DEV || typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const raw = q.get('t') ?? q.get('time');
  if (!raw) return null;
  const d = parseTimeParam(raw);
  if (!d) return null;
  const running = q.get('run') === '1' || q.get('run') === 'true';
  return { running, offsetMs: d.getTime() - Date.now(), frozenMs: d.getTime() };
}

/**
 * The kiosk clock. Ticks every 10s (matches the phase logic's resolution; the corner
 * Clock renders its own smooth seconds). In DEV, `clock` lets the DevBar freeze / step /
 * fast-forward time; in prod it's null and `now` is just the wall clock.
 */
export function useClock(): { now: Date; clock: ClockApi | null } {
  const [realNow, setRealNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setRealNow(Date.now()), 10000);
    return () => window.clearInterval(t);
  }, []);

  const [dev, setDev] = useState<DevClock | null>(() => initFromUrl());

  // While frozen, nowMs is constant → `now` keeps a stable identity across ticks (the
  // tile doesn't thrash). While running/live it advances with realNow.
  const nowMs = dev == null ? realNow : dev.running ? realNow + dev.offsetMs : dev.frozenMs;
  const now = useMemo(() => new Date(nowMs), [nowMs]);

  const clock = useMemo<ClockApi | null>(() => {
    if (!DEV) return null;
    const shown = () => (dev ? shownMs(dev, Date.now()) : Date.now());
    return {
      active: dev != null,
      running: dev?.running ?? false,
      setAt: (d) => setDev({ running: false, frozenMs: d.getTime(), offsetMs: d.getTime() - Date.now() }),
      play: () => {
        const s = shown();
        setDev({ running: true, offsetMs: s - Date.now(), frozenMs: s });
      },
      pause: () => {
        const s = shown();
        setDev({ running: false, frozenMs: s, offsetMs: s - Date.now() });
      },
      step: (min) =>
        setDev((c) => {
          const base = c ?? { running: false, frozenMs: Date.now(), offsetMs: 0 };
          const delta = min * 60_000;
          return base.running ? { ...base, offsetMs: base.offsetMs + delta } : { ...base, frozenMs: base.frozenMs + delta };
        }),
      live: () => setDev(null),
    };
  }, [dev]);

  return { now, clock };
}
