import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { nameOf, oneAtATime, outcome, preview, toneColor, trouble, type HouseRequest, type HouseRoom } from '../lib/houseLights';
import { askHouse, useHouseLights } from '../store/houseLights';

const HOLD_MS = 700;

/**
 * The room's lights through the house's system, the same as every other room's screen: both bulbs as one light, the house's
 * colours, and scenes. Holding a scene saves the lights as they are now into it, after asking.
 */
export function HouseLights() {
  const house = useHouseLights();
  const send = useMemo(() => oneAtATime(askHouse), []);
  // The tap under way, or just done and waiting for the house's picture of it.
  const [asked, setAsked] = useState<{ request: HouseRequest; done?: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [sliding, setSliding] = useState<number | null>(null);
  const seq = useRef(0);

  const why = trouble(house);
  // A tap shows at once, and until the house has said how the lights are now: its next picture, or the one there is.
  const shown: HouseRoom | null = asked && house ? preview(house, asked.request) : house;
  useEffect(() => setAsked((a) => (a?.done ? null : a)), [house]);
  useEffect(() => {
    if (!asked?.done) return;
    const late = setTimeout(() => setAsked(null), 1500);
    return () => clearTimeout(late);
  }, [asked]);

  async function ask(request: HouseRequest) {
    const mine = ++seq.current;
    setNote(null);
    setAsked({ request });
    const result = await send(request);
    if (mine !== seq.current || result === null) return;
    setNote(outcome(request, result));
    if (request.do === 'save' && result === 'done') setSaved(request.scene);
    if (request.do === 'undo') setSaved(null);
    setAsked(result === 'done' ? { request, done: true } : null);
  }

  const room = shown?.room;
  const on = !why && room?.on === true;
  const level = sliding ?? room?.level ?? null;
  const glow = (lit: boolean): CSSProperties => ({
    ['--glow-c' as string]: toneColor(room?.tone ?? null),
    ['--glow-a' as string]: String(lit ? 0.25 + 0.75 * ((level ?? 60) / 100) : 0),
  });
  const missing = why ? [] : (shown?.bulbs ?? []).filter((b) => !b.available);
  const setLevel = () => {
    if (sliding === null) return;
    void ask({ do: 'level', level: sliding });
    setSliding(null);
  };

  return (
    <div className="room-body">
      <section className="room-stage" style={glow(on)}>
        <div className="room-ceiling">
          {(shown?.bulbs ?? []).map((b) => (
            <button
              key={b.id}
              className={`room-bulb${!why && b.on ? ' lit' : ''}`}
              style={glow(!why && b.on === true)}
              disabled={!!why || !b.available}
              onClick={() => ask({ do: 'power', on: !b.on, bulb: b.id })}
              aria-label={`${b.label} light`}
              aria-pressed={b.on === true}
            />
          ))}
        </div>
        <div className="room-hint">{why ? '' : missing.length ? `The ${missing[0].label.toLowerCase()} light isn’t answering.` : 'Tap one light to turn just that one on or off.'}</div>
        <div className="room-readout">
          <span className={`room-dot${why ? ' off' : ''}`} />
          {why ? 'offline' : !on ? 'off' : `${room?.tone ? nameOf(room.tone) : 'on'} · ${level === null ? 'mixed' : `${level}%`}`}
          {asked && !asked.done && <span className="room-sending">sending…</span>}
        </div>
        <button className={`room-power${on ? ' on' : ''}`} style={glow(on)} disabled={!!why} onClick={() => ask({ do: 'power', on: !on })} aria-pressed={on}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M12 3v8 M6.3 7.2a8 8 0 1011.4 0" />
          </svg>
          {why ? '–' : on ? 'ON' : 'OFF'}
        </button>
        <div className="room-note" role="status">
          {why ?? note ?? ''}
          {!why && saved && note && shown?.scenes.some((s) => s.id === saved && s.canUndo) && (
            <button className="room-undo" onClick={() => ask({ do: 'undo', scene: saved })}>
              Undo
            </button>
          )}
        </div>
      </section>

      <section className="room-controls">
        <div className="room-label">SCENES · HOLD ONE TO SAVE THE LIGHTS AS THEY ARE</div>
        <div className="room-scenes">
          {(shown?.scenes ?? []).map((s) => (
            <Scene key={s.id} scene={s} asking={asked?.request.do === 'scene' && asked.request.scene === s.id} disabled={!!why || !s.available} onTap={() => ask({ do: 'scene', scene: s.id })} onHold={() => setSaving(s.id)} />
          ))}
        </div>

        <div className="room-label">COLOR{!why && !on ? ' · TURN THE LIGHTS ON FIRST' : ''}</div>
        <div className="room-swatches">
          {(room?.tones ?? []).map((t) => (
            <button
              key={t}
              className={`room-swatch${on && room?.tone === t ? ' active' : ''}`}
              style={{ ['--sw' as string]: toneColor(t) }}
              disabled={!on}
              onClick={() => ask({ do: 'tone', tone: t })}
            >
              <i />
              {nameOf(t)}
            </button>
          ))}
        </div>

        <div className="room-label">BRIGHTNESS</div>
        <div className="room-slide">
          <input
            type="range"
            min={1}
            max={100}
            value={level ?? 50}
            disabled={!on}
            aria-label="Brightness"
            style={{ ['--at' as string]: `${level ?? 50}%` }}
            onChange={(e) => setSliding(Number(e.target.value))}
            onPointerUp={setLevel}
            onKeyUp={setLevel}
            onBlur={setLevel}
          />
          <span>{on && level !== null ? `${level}%` : '–'}</span>
        </div>
      </section>

      {saving && (
        <div className="room-ask" role="dialog" aria-modal="true">
          <div className="room-ask-card">
            <h3>{nameOf(saving)}</h3>
            <p>Do you want to save this as the new setting?</p>
            <div>
              <button className="room-power" onClick={() => setSaving(null)}>
                NO
              </button>
              <button
                className="room-power on"
                style={glow(true)}
                onClick={() => {
                  void ask({ do: 'save', scene: saving });
                  setSaving(null);
                }}
              >
                SAVE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** A scene: a tap turns it on, a hold asks to save. One that can't be saved (All off) only takes taps. */
function Scene({ scene, asking, disabled, onTap, onHold }: { scene: HouseRoom['scenes'][number]; asking: boolean; disabled: boolean; onTap: () => void; onHold: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  return (
    <button
      className={`room-scene${scene.active && !disabled ? ' active' : ''}${asking ? ' asking' : ''}`}
      disabled={disabled}
      aria-pressed={scene.active}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={() => {
        held.current = false;
        stop();
        if (scene.canSave) timer.current = setTimeout(() => {
          held.current = true;
          onHold();
        }, HOLD_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={() => {
        if (!held.current) onTap();
        held.current = false;
      }}
    >
      {nameOf(scene.id)}
    </button>
  );
}
