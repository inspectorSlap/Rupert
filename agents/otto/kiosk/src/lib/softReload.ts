/**
 * Pick up new deploys without a manual refresh. The kiosk runs for days; when we
 * ship a new build, Hosting serves a freshly-hashed bundle, but a long-running
 * Chromium can sit on the old one — and its disk cache can even serve a stale
 * index.html despite the no-cache header (as we kept hitting on the Pi). So we
 * poll our own index.html (bypassing cache) and hard-navigate when the bundle
 * hash or the settings in it change. A stale boot self-heals within ~30s; later deploys within a few
 * minutes. Offline/transient failures are ignored and retried next tick.
 */
import { ownSettings, settingsIn } from '../installation';

const blockers = new Set<symbol>();

export function holdSoftReload(): () => void {
  const token = Symbol();
  blockers.add(token);
  return () => { blockers.delete(token); };
}

export function canSoftReload(): boolean {
  return blockers.size === 0;
}

const BUNDLE = /assets\/index-[A-Za-z0-9_-]+\.js/;

/** Whether the page on the server is another build than the one running, or has other settings. */
export function isNewer(html: string, current: string, settings: string | null): boolean {
  const next = html.match(BUNDLE)?.[0];
  if (!next) return false; // not our page: a Wi-Fi sign-in page, say
  return next !== current || settingsIn(html) !== settings;
}

/** The hashed bundle this page loaded (`assets/index-<hash>.js`), or null in dev. */
export function loadedBundle(): string | null {
  for (const s of Array.from(document.querySelectorAll('script[src]'))) {
    const m = (s as HTMLScriptElement).src.match(BUNDLE);
    if (m) return m[0];
  }
  return null;
}

export function startSoftReload(intervalMs = 3 * 60 * 1000): void {
  if (import.meta.env.DEV) return; // dev uses Vite HMR
  const current = loadedBundle();
  if (!current) return;
  const check = async () => {
    try {
      const html = await fetch('index.html', { cache: 'no-store' }).then((r) => r.text());
      if (isNewer(html, current, ownSettings()) && canSoftReload()) {
        // Hard-navigate to a cache-busted URL so a stale cached index.html can't win.
        window.location.replace(`${window.location.pathname}?v=${Date.now()}`);
      }
    } catch {
      /* offline or transient — retry next tick */
    }
  };
  window.setTimeout(check, 30_000);
  window.setInterval(check, intervalMs);
}
