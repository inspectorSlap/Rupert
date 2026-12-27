import { useEffect, useRef, useState } from 'react';
import {
  displayColor,
  refreshLights,
  sendLights,
  useRoomLights,
  type LightRequest,
  type LightState,
  type RoomLights,
  type Side,
} from '../store/roomLights';
import { kidName } from '../data/schedule';
import { hasAlarm, lightsRoute } from '../installation';
import type { AlarmView } from '../store/alarm';
import { AlarmPanel, type AlarmControls } from './AlarmPanel';
import { HouseLights } from './HouseLights';

/**
 * Room — the child's ceiling lights, without needing the Cync app on a phone. The settings say how: straight to the bulbs
 * (this file's Lights), through the house's own system (HouseLights.tsx), or no lights at all. TOGETHER (the
 * default) drives both bulbs as one; SEPARATE picks the left or right bulb (tap it in
 * the preview or use the chips) and sets it on its own.
 *
 * Taps are optimistic (the glow changes at once); the server's mirror of what the bulbs report
 * (roomLights/current) then takes over. Fixed-height panels: nothing resizes as state changes.
 */

const COLORS: { name: string; rgb: [number, number, number] }[] = [
  { name: 'Red', rgb: [255, 0, 0] },
  { name: 'Orange', rgb: [255, 90, 0] },
  { name: 'Gold', rgb: [255, 190, 0] },
  { name: 'Lime', rgb: [90, 255, 0] },
  { name: 'Aqua', rgb: [0, 230, 255] },
  { name: 'Blue', rgb: [0, 60, 255] },
  { name: 'Purple', rgb: [140, 0, 255] },
  { name: 'Pink', rgb: [255, 0, 150] },
];

const WHITES: { name: string; temp: number }[] = [
  { name: 'Cozy', temp: 0 },
  { name: 'Soft', temp: 35 },
  { name: 'Daylight', temp: 90 },
];

const LEVELS = [10, 25, 50, 75, 100];
const SIDES: Side[] = ['left', 'right'];

const BASE: LightState = { on: true, brightness: 100, mode: 'white', rgb: [255, 255, 255], temp: 30 };
const FALLBACK: RoomLights = { ...BASE, bulbs: {}, reachable: true, confirmed: false };

/** Apply a request to one light locally, for the instant (optimistic) glow. */
function apply(l: LightState, r: LightRequest): LightState {
  switch (r.kind) {
    case 'power':
      return { ...l, on: r.on };
    case 'color':
      return { ...l, on: true, mode: 'color', rgb: r.rgb };
    case 'white':
      return { ...l, on: true, mode: 'white', temp: r.temp };
    case 'brightness':
      return { ...l, on: true, brightness: r.brightness };
  }
}

/** Each bulb's look: its own mirrored state, else the room summary. */
function bulbOf(l: RoomLights, side: Side): LightState {
  return l.bulbs[side] ?? l;
}

/** Apply a request to the whole room view (one side, or both + the summary). */
function preview(l: RoomLights, r: LightRequest): RoomLights {
  if (r.bulb) {
    const bulbs = { left: bulbOf(l, 'left'), right: bulbOf(l, 'right'), [r.bulb]: apply(bulbOf(l, r.bulb), r) };
    const lit = bulbs.left.on ? bulbs.left : bulbs.right;
    return { ...l, ...lit, on: bulbs.left.on || bulbs.right.on, bulbs };
  }
  const next = apply(l, r);
  return { ...l, ...next, bulbs: { left: apply(bulbOf(l, 'left'), r), right: apply(bulbOf(l, 'right'), r) } };
}

const sameRgb = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function describe(l: LightState): string {
  if (!l.on) return 'off';
  return `${l.mode === 'color' ? 'color' : 'white'} · ${l.brightness}%`;
}

export function Room({ alarm, now, alarmControls }: { alarm: AlarmView | null; now: Date; alarmControls: AlarmControls }) {
  const [tab, setTab] = useState<'lights' | 'alarm'>(lightsRoute === 'none' ? 'alarm' : 'lights');
  return (
    <div className="room">
      <div className="learn-head room-head">
        <div>
          <h2>Room</h2>
          <div className="learn-sub">{tab === 'lights' ? `${kidName}’s ceiling lights` : 'Wake-up alarm · lights + music'}</div>
        </div>
        {hasAlarm && lightsRoute !== 'none' && <div className="segmented room-tabs">
          <button className={`seg${tab === 'lights' ? ' on' : ''}`} onClick={() => setTab('lights')}>
            Lights
          </button>
          <button className={`seg${tab === 'alarm' ? ' on' : ''}`} onClick={() => setTab('alarm')}>
            Alarm
          </button>
        </div>}
      </div>
      {tab === 'lights' ? (lightsRoute === 'house' ? <HouseLights /> : <Lights />) : <AlarmPanel view={alarm} now={now} controls={alarmControls} />}
    </div>
  );
}

function Lights() {
  const server = useRoomLights();
  const [pending, setPending] = useState<RoomLights | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Together is the default every time the screen opens.
  const [separate, setSeparate] = useState(false);
  const [side, setSide] = useState<Side>('left');
  const seq = useRef(0);

  // Ask the bulbs for their real state whenever the screen opens (someone may have used the Cync app).
  useEffect(() => {
    refreshLights().catch(() => {});
  }, []);

  const shown = pending ?? server ?? FALLBACK;
  const offline = !pending && server !== null && !server.reachable;
  const target = separate ? side : undefined;
  // What the controls highlight: the selected bulb in Separate, the room in Together.
  const current: LightState = target ? bulbOf(shown, target) : shown;

  async function send(r: LightRequest) {
    const req: LightRequest = target ? { ...r, bulb: target } : r;
    const mine = ++seq.current;
    setError(null);
    setPending(preview(shown, req));
    try {
      await sendLights(req);
    } catch {
      if (mine === seq.current) setError('Lights didn’t answer — try again in a sec.');
    } finally {
      // The newest tap wins; older replies don't clear a newer optimistic state.
      if (mine === seq.current) setPending(null);
    }
  }

  const glowOf = (l: LightState) => ({
    ['--glow-c' as string]: displayColor(l),
    ['--glow-a' as string]: String(l.on ? 0.25 + 0.75 * (l.brightness / 100) : 0),
  });

  return (
      <div className="room-body">
        <section className="room-stage" style={glowOf(shown)}>
          <div className="room-ceiling">
            {SIDES.map((s) => {
              const b = bulbOf(shown, s);
              const picked = separate && side === s;
              return (
                <button
                  key={s}
                  className={`room-bulb${b.on ? ' lit' : ''}${picked ? ' picked' : ''}`}
                  style={glowOf(b)}
                  onClick={() => {
                    setSeparate(true);
                    setSide(s);
                  }}
                  aria-label={`${s} light`}
                />
              );
            })}
          </div>

          <div className="room-mode segmented">
            <button className={`seg${!separate ? ' on' : ''}`} onClick={() => setSeparate(false)}>
              Together
            </button>
            <button className={`seg${separate ? ' on' : ''}`} onClick={() => setSeparate(true)}>
              Separate
            </button>
          </div>

          <div className="room-sides">
            {SIDES.map((s) => (
              <button
                key={s}
                className={`room-side${separate && side === s ? ' on' : ''}`}
                disabled={!separate}
                onClick={() => setSide(s)}
              >
                <i style={{ background: bulbOf(shown, s).on ? displayColor(bulbOf(shown, s)) : 'transparent' }} />
                {s === 'left' ? 'Left' : 'Right'}
              </button>
            ))}
          </div>

          <div className="room-readout">
            <span className={`room-dot${offline ? ' off' : ''}`} />
            {offline ? 'offline' : `${target ? `${target} · ` : ''}${describe(current)}`}
            {pending && <span className="room-sending">sending…</span>}
          </div>

          <button
            className={`room-power${current.on ? ' on' : ''}`}
            style={glowOf(current)}
            onClick={() => send({ kind: 'power', on: !current.on })}
            aria-pressed={current.on}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M12 3v8 M6.3 7.2a8 8 0 1011.4 0" />
            </svg>
            {current.on ? 'ON' : 'OFF'}
          </button>

          <div className="room-error" role="status">
            {error ?? ''}
          </div>
        </section>

        <section className="room-controls">
          <div className="room-label">COLOR{target ? ` · ${target.toUpperCase()} LIGHT` : ''}</div>
          <div className="room-swatches">
            {COLORS.map((c) => {
              const active = current.on && current.mode === 'color' && sameRgb(current.rgb, c.rgb);
              return (
                <button
                  key={c.name}
                  className={`room-swatch${active ? ' active' : ''}`}
                  style={{ ['--sw' as string]: `rgb(${c.rgb.join(',')})` }}
                  onClick={() => send({ kind: 'color', rgb: c.rgb })}
                >
                  <i />
                  {c.name}
                </button>
              );
            })}
          </div>

          <div className="room-label">WHITE</div>
          <div className="room-whites">
            {WHITES.map((w) => {
              const active = current.on && current.mode === 'white' && current.temp === w.temp;
              return (
                <button
                  key={w.name}
                  className={`room-swatch${active ? ' active' : ''}`}
                  style={{ ['--sw' as string]: displayColor({ mode: 'white', rgb: [0, 0, 0], temp: w.temp }) }}
                  onClick={() => send({ kind: 'white', temp: w.temp })}
                >
                  <i />
                  {w.name}
                </button>
              );
            })}
          </div>

          <div className="room-label">BRIGHTNESS</div>
          <div className="room-levels">
            {LEVELS.map((v) => (
              <button
                key={v}
                className={`room-level${current.on && current.brightness === v ? ' active' : ''}`}
                onClick={() => send({ kind: 'brightness', brightness: v })}
              >
                <span className="room-level-bar" style={{ height: `${20 + v * 0.6}%` }} />
                {v}%
              </button>
            ))}
          </div>
        </section>
      </div>
  );
}
