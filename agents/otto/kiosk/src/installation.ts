// What this installation told the page: the child's name, the times, the project. Packaging writes it into index.html
// (functions/src/profile/kiosk.ts), so one build serves everyone. Tests and `npm run dev` use the invented example.
import { kioskSettings, type KioskSettings } from '../../functions/src/profile/kiosk';
import example from '../../functions/src/profile/example.json';

/** The settings as written in a page's HTML, or null. Packaging leaves no `<` in them. */
export const settingsIn = (html: string): string | null => html.match(/<script id="installation"[^>]*>([^<]*)</)?.[1] ?? null;
/** The settings this page came with. */
export const ownSettings = (): string | null =>
  (typeof document === 'undefined' ? null : document.getElementById('installation')?.textContent ?? null);

function read(): KioskSettings {
  const told = JSON.parse(ownSettings() ?? 'null') as KioskSettings | null;
  if (told) return told;
  if (import.meta.env.PROD) throw new Error('This page has no settings. scripts/stage-iam.cjs writes them in.');
  return kioskSettings(example);
}

export const installation = read();

/** Whether there is a wake-up alarm, and how this page reaches the room's lights. */
export const hasAlarm = installation.alarm.on !== false;
export const lightsRoute = installation.roomLights ?? 'direct';
