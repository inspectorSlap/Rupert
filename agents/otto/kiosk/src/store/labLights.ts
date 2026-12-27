import { LabLightsController } from '../lib/labLights';
import { ensureSignedIn } from '../firebase';
import { refreshLights, sendLights, type Side } from './roomLights';

/**
 * The kiosk's single lab-lights controller (see lib/labLights.ts). One instance for the whole app,
 * so every visit to a puzzle lab shares one queue and one persisted "room before the lab".
 */
const KEY = 'otto.labLights.before';

export const labLights = new LabLightsController({
  // At startup (recover) the device may not be signed in yet.
  send: async (r) => {
    await ensureSignedIn();
    const result = await sendLights(r);
    const sides: Side[] = r.bulb ? [r.bulb] : ['left', 'right'];
    if (result.confirmed && sides.every((side) => result.coverage?.includes(side))) return;
    const acknowledged = sides.every((side) => {
      const request = result.requested?.[side];
      return request?.controllerAcknowledged && request.operationId === result.operationId &&
        request.revision === result.revision;
    });
    if (!acknowledged) throw new Error('No controller receipt for every requested light');
  },
  refresh: async () => {
    await ensureSignedIn();
    return refreshLights();
  },
  store: {
    get: () => localStorage.getItem(KEY),
    set: (v) => localStorage.setItem(KEY, v),
    clear: () => localStorage.removeItem(KEY),
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

window.addEventListener('online', () => labLights.recover());
