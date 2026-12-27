import type { LightRefresh, LightRequest, LightState, RoomLights, Side } from '../store/roomLights';
import { planLabRequests, restoreRequests, type LabLights } from './labBridge';

/**
 * The one owner of the ceiling lights while a puzzle lab is in play — and the backstop that puts
 * them back.
 *
 * Every lab command and every restore goes through ONE serialized queue, so toggling in and out of
 * the lab can't interleave a restore with board commands. The targets are simple: while the lab is
 * open the bulbs follow the board; once it closes they go back to the snapshot.
 *
 * The snapshot ("the room before the lab") is taken once, when the lab first takes the lights, and
 * is persisted. It is cleared only after a restore the bulbs have confirmed (refresh + compare,
 * retried), so:
 *  - re-entering the lab mid-restore never snapshots the lab's own colours as "before";
 *  - a reload, deploy or crash while the lab owns the lights is restored at startup (`recover`).
 */

export interface LabLightsDeps {
  send: (req: LightRequest) => Promise<void>;
  /** Return the observations made by this refresh request. */
  refresh: () => Promise<LightRefresh>;
  store: { get: () => string | null; set: (v: string) => void; clear: () => void };
  sleep: (ms: number) => Promise<void>;
  debounceMs?: number;
  /** How long after a restore before checking the bulbs. */
  verifyDelayMs?: number;
  maxRestoreTries?: number;
}

interface Saved {
  room: RoomLights;
  /** true once the lab has sent anything — an untouched room needs no restore. */
  dirty: boolean;
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

function sameLook(now: LightState, want: LightState): boolean {
  if (now.on !== want.on) return false;
  if (!want.on) return true; // an off bulb's colour isn't visible (its next "on" is best-effort)
  if (now.mode !== want.mode) return false;
  if (!near(now.brightness, want.brightness, 6)) return false;
  return want.mode === 'color' ? now.rgb.every((c, i) => near(c, want.rgb[i], 10)) : near(now.temp, want.temp, 6);
}

const SIDES: Side[] = ['left', 'right'];

/** Require complete per-side readback from the returned refresh, never mirror expectations. */
function observedRoom(result: LightRefresh): RoomLights | null {
  if (!result.reachable || !result.confirmed || !result.fullyAddressable || !result.operationId ||
      !Number.isSafeInteger(result.revision)) return null;
  if (result.configuredBulbs?.length !== SIDES.length || result.coverage?.length !== SIDES.length) return null;
  const bulbs: RoomLights['bulbs'] = {};
  for (const side of SIDES) {
    if (!result.configuredBulbs.includes(side) || !result.coverage.includes(side)) return null;
    const observation = result.observations?.[side];
    if (!observation?.state || observation.operationId !== result.operationId ||
        observation.revision !== result.revision || !Number.isFinite(observation.observedAtMs)) return null;
    bulbs[side] = observation.state;
  }
  return { ...bulbs.left!, bulbs, reachable: true, confirmed: true };
}

export function roomMatches(now: RoomLights | null, want: RoomLights): boolean {
  return SIDES.every((side) => {
    const actual = now?.bulbs[side];
    const expected = want.bulbs[side];
    return !!actual && !!expected && sameLook(actual, expected);
  });
}

export class LabLightsController {
  private owner = false;
  private saved: Saved | null;
  private target: LabLights | null = null;
  private sent: Partial<LabLights> = {};
  private running: Promise<void> | null = null;
  private wakeDuringRun = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: LabLightsDeps) {
    this.saved = this.load();
  }

  /** The lab opened: it owns the lights. Snapshot the room unless a snapshot is still pending. */
  enter(): void {
    this.owner = true;
    this.target = null;
  }

  /** The board changed. Ignored unless the lab is open. */
  push(lights: LabLights): void {
    if (!this.owner) return;
    this.target = lights;
    this.wake();
  }

  /** The lab closed (Back, another tab): put the room back. */
  leave(): void {
    this.owner = false;
    this.target = null;
    this.wake();
  }

  /** At startup: if the last session left the lab owning the lights, restore them now. */
  recover(): void {
    if (this.saved || (this.owner && this.target)) this.wake();
  }

  /** Resolves when nothing is queued or in flight (tests; diagnostics). */
  async idle(): Promise<void> {
    while (this.timer !== null || this.running) {
      if (this.running) await this.running;
      else await this.deps.sleep(this.deps.debounceMs ?? 100);
    }
  }

  get hasSnapshot(): boolean {
    return this.saved !== null;
  }

  private wake(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) this.wakeDuringRun = true;
      else {
        this.running = this.run().finally(() => {
          this.running = null;
          if (this.wakeDuringRun) {
            this.wakeDuringRun = false;
            this.wake();
          }
        });
      }
    }, this.deps.debounceMs ?? 100);
  }

  private async sendAll(reqs: LightRequest[]): Promise<boolean> {
    try {
      for (const request of reqs) await this.deps.send(request);
      return true;
    } catch {
      return false;
    }
  }

  /** The single queue: loop until the bulbs match whatever the current target is. */
  private async run(): Promise<void> {
    for (;;) {
      if (this.owner) {
        if (!this.target) return;
        if (!this.saved) {
          try {
            const room = observedRoom(await this.deps.refresh());
            if (!this.owner) continue;
            if (!room || !this.persist({ room, dirty: false })) return;
          } catch {
            return;
          }
        }
        const target = this.target;
        if (!target) return;
        const reqs = planLabRequests(this.sent, target);
        if (reqs.length === 0) return;
        if (!this.saved || (!this.saved.dirty && !this.persist({ ...this.saved, dirty: true }))) return;
        if (!await this.sendAll(reqs)) {
          this.sent = {};
          if (this.target !== target) continue;
          return;
        }
        this.sent = { ...target };
        continue;
      }
      // Not in the lab: the room goes back to the snapshot.
      const saved = this.saved;
      if (!saved) return;
      if (!saved.dirty) {
        this.drop();
        return;
      }
      // A legacy summary cannot establish each bulb's original state.
      if (!saved.room.bulbs?.left || !saved.room.bulbs?.right) return;
      const tries = this.deps.maxRestoreTries ?? 3;
      let ok = false;
      for (let i = 0; i < tries && !this.owner; i++) {
        this.sent = {}; // the bulbs are moving away from any board state
        const sent = await this.sendAll(restoreRequests(saved.room));
        await this.deps.sleep(this.deps.verifyDelayMs ?? 1500);
        if (this.owner) break;
        try {
          ok = sent && roomMatches(observedRoom(await this.deps.refresh()), saved.room);
        } catch {
          ok = false;
        }
        if (ok) break;
      }
      if (this.owner) continue; // reopened mid-restore: keep the snapshot, follow the board
      // Confirmed — or out of tries (lights offline): either way stop retrying now. An unconfirmed
      // snapshot is kept so the next startup tries again.
      if (ok) this.drop();
      return;
    }
  }

  private persist(s: Saved): boolean {
    try {
      this.deps.store.set(JSON.stringify(s));
      this.saved = s;
      return true;
    } catch {
      return false;
    }
  }

  private drop(): void {
    try {
      this.deps.store.clear();
      this.saved = null;
      this.sent = {};
    } catch {
      /* Keep the recovery copy until storage can clear it. */
    }
  }

  private load(): Saved | null {
    try {
      const raw = this.deps.store.get();
      if (!raw) return null;
      const s = JSON.parse(raw) as Saved;
      return s && typeof s === 'object' && s.room && typeof s.room.on === 'boolean' ? s : null;
    } catch {
      return null;
    }
  }
}
