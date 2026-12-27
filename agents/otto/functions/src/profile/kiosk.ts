// The part of the settings the kiosk's page gets. Anyone who opens the page can read it, so it is picked by name:
// no riddle, no schedule and no address. scripts/stage-iam.cjs writes it into index.html; kiosk/src/installation.ts reads it.
import type { ParentProfile } from './parents';

export interface KioskSettings {
  childName: string;
  /** The grown-ups' ids, names and colours. Left out: Dad and Mom. */
  parents?: ParentProfile[];
  timezone: string;
  alarm: { on?: boolean; schoolTime: string; latestSchoolTime: string };
  /** How the kiosk reaches the room's lights (settings.ts). Left out: straight to the bulbs. */
  roomLights?: string;
  dayWindows: { wake: string; bedtime: string; schoolStart: string; schoolEnd: string };
  sunset: { latitude: number; longitude: number };
  /** The Firebase web app. These identify the project; they are not keys to it. */
  web: Record<string, unknown> & { apiKey: string; authDomain: string; projectId: string; appId: string };
  /** The family's own themes, in the shape of kiosk/src/lib/skins.ts, after the ones that ship. */
  skins: unknown[];
  /** Local databases to use instead of the project's. Only `npm run local` sets this. */
  emulators?: { firestore: number; auth: number; functions: number };
}

type Profile = Pick<KioskSettings, 'childName' | 'parents' | 'timezone' | 'alarm' | 'roomLights' | 'dayWindows'> & { kiosk: Pick<KioskSettings, 'sunset' | 'web' | 'skins'> };

export const kioskSettings = ({ childName, parents, timezone, alarm, roomLights, dayWindows, kiosk: { sunset, web, skins } }: Profile): KioskSettings =>
  ({ childName, ...(parents && { parents }), timezone, alarm, ...(roomLights && { roomLights }), dayWindows, sunset, web, skins });

const PLACE = '<script id="installation" type="application/json">null</script>';

/** The built page with its settings in it. */
export function fillPage(html: string, told: KioskSettings): string {
  if (html.split(PLACE).length !== 2) throw new Error("The kiosk's page has no single place for its settings");
  return html.replace(PLACE, () => PLACE.replace('null', () => JSON.stringify(told).replace(/</g, '\\u003c')));
}
