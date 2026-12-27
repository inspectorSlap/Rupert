import { useEffect, useRef, useState } from 'react';
import { installation } from '../installation';
import { setAlarm, type AlarmConfig, type AlarmView, type SetAlarmInput } from '../store/alarm';
import { CREDITS, DEFAULT_TRACK, TRACKS, play, trackById, type Voice } from '../lib/alarmAudio';

/**
 * The alarm settings (Room → Alarm). The rules are the SERVER's (setAlarm rejects a school
 * day past the cap); the steppers just stop there too, so nobody hits the wall.
 *   - School days: the settings' time by default; any earlier, no later than the cap. "Is there school?" comes
 *     from the schedule — no school or a delayed opening means no alarm.
 *   - Weekend: a one-off for the coming Saturday / Sunday at any time.
 *   - Wake song (gentle or intense) + volume, with a preview.
 */

const EARLIEST = '05:00';
const LATEST = '23:55';
const VOLUMES = [30, 50, 70, 85, 100];

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const step = (t: string, delta: number, lo: string, hi: string) =>
  fromMin(Math.min(toMin(hi), Math.max(toMin(lo), toMin(t) + delta)));

function pretty(t: string): { time: string; ampm: string } {
  const h = Number(t.slice(0, 2));
  return { time: `${h % 12 || 12}:${t.slice(3, 5)}`, ampm: h < 12 ? 'AM' : 'PM' };
}

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The coming Saturday and Sunday (today counts if it is one). */
function weekend(now: Date): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  for (let i = 0; i < 7 && out.length < 2; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    if (d.getDay() === 6 || d.getDay() === 0) {
      out.push({ key: dayKey(d), label: d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

function nextLine(view: AlarmView | null, now: Date): { big: string; ampm: string; when: string } {
  const plan = view?.plan;
  if (!plan) return { big: '—', ampm: '', when: 'No alarm coming up' };
  const p = pretty(plan.time);
  const d = new Date(plan.ringAt);
  const today = dayKey(now);
  const tmw = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const day = plan.date === today ? 'Today' : plan.date === tmw ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long' });
  return { big: p.time, ampm: p.ampm, when: `${day}${plan.reason === 'one-off' ? ' · one-time alarm' : ' · school day'}` };
}

function tomorrowNote(view: AlarmView | null): string {
  if (!view) return '';
  const { tomorrow, config } = view;
  if (config.oneOffs[tomorrow.date]) return '';
  if (tomorrow.school === 'delayed') return 'Delayed opening tomorrow — no alarm.';
  if (tomorrow.school === 'no-school') return 'No school tomorrow — no alarm.';
  return '';
}

export interface AlarmControls {
  startTest: () => void;
  endTest: () => void;
  canEndTest: boolean;
  testStatus: string;
  testError: string;
  tapStatus: string;
}

export function AlarmPanel({ view, now, controls }: { view: AlarmView | null; now: Date; controls: AlarmControls }) {
  const [pending, setPending] = useState<AlarmConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const preview = useRef<{ voice: Voice; timer: number } | null>(null);

  const config: AlarmConfig = pending ?? view?.config ?? { schoolTime: installation.alarm.schoolTime, oneOffs: {}, wakeTrack: DEFAULT_TRACK, volume: 70 };
  const cap = view?.cap ?? installation.alarm.latestSchoolTime;
  const next = nextLine(view, now);
  const note = tomorrowNote(view);

  async function send(input: SetAlarmInput, optimistic: AlarmConfig) {
    const mine = ++seq.current;
    setError(null);
    setPending(optimistic);
    try {
      await setAlarm(input);
    } catch (err) {
      if (mine === seq.current) setError(err instanceof Error ? err.message.replace(/^.*?:\s*/, '') : 'Couldn’t save that.');
    } finally {
      if (mine === seq.current) setPending(null);
    }
  }

  const setSchool = (t: string) => send({ schoolTime: t }, { ...config, schoolTime: t });
  const setOneOff = (date: string, time: string | null) => {
    const oneOffs = { ...config.oneOffs };
    if (time) oneOffs[date] = time;
    else delete oneOffs[date];
    return send({ oneOff: { date, time } }, { ...config, oneOffs });
  };

  function stopPreview() {
    if (!preview.current) return;
    window.clearTimeout(preview.current.timer);
    preview.current.voice.stop(0.6);
    preview.current = null;
  }
  function playPreview(trackId: string, volume: number) {
    stopPreview();
    const voice = play(trackById(trackId), volume / 100);
    preview.current = { voice, timer: window.setTimeout(stopPreview, 8000) };
  }
  useEffect(() => stopPreview, []);

  const school = pretty(config.schoolTime);

  return (
    <div className="alarm-panel">
      <section className="ap-next">
        <div className="room-label">NEXT ALARM</div>
        <div className="ap-big">
          {next.big}
          <span>{next.ampm}</span>
        </div>
        <div className="ap-when">{next.when}</div>
        <div className="ap-note">{note}</div>

        <div className="room-label">SCHOOL DAYS</div>
        <div className="ap-stepper">
          <button onClick={() => setSchool(step(config.schoolTime, -5, EARLIEST, cap))} disabled={config.schoolTime <= EARLIEST}>
            −
          </button>
          <div className="ap-time">
            {school.time}
            <span>{school.ampm}</span>
          </div>
          <button onClick={() => setSchool(step(config.schoolTime, 5, EARLIEST, cap))} disabled={config.schoolTime >= cap}>
            +
          </button>
        </div>
        <div className="ap-hint">Latest {pretty(cap).time} · lights start 10 min early</div>
        <button
          className="ap-try"
          disabled={!!controls.testStatus && !controls.canEndTest}
          onClick={() => {
            stopPreview();
            if (controls.canEndTest) controls.endTest();
            else controls.startTest();
          }}
        >
          {controls.canEndTest ? 'END ALARM TEST' : '☀ TEST ALARM'}
          {!controls.testStatus && <span>30-sec sunrise, then lights go back</span>}
        </button>
        <div className="room-error" role="status">
          {error ?? ''}
          {controls.testError && <div>{controls.testError}</div>}
          {controls.testStatus && <div>{controls.testStatus}</div>}
          {controls.tapStatus && <div>{controls.tapStatus}</div>}
        </div>
      </section>

      <section className="ap-side">
        <div className="room-label">WEEKEND</div>
        <div className="ap-weekend">
          {weekend(now).map(({ key, label }) => {
            const t = config.oneOffs[key];
            return (
              <div key={key} className={`ap-day${t ? ' on' : ''}`}>
                <div className="ap-day-label">{label}</div>
                {t ? (
                  <>
                    <button className="ap-mini" onClick={() => setOneOff(key, step(t, -15, EARLIEST, LATEST))}>
                      −
                    </button>
                    <div className="ap-day-time">
                      {pretty(t).time} <span>{pretty(t).ampm}</span>
                    </div>
                    <button className="ap-mini" onClick={() => setOneOff(key, step(t, 15, EARLIEST, LATEST))}>
                      +
                    </button>
                    <button className="ap-off" onClick={() => setOneOff(key, null)}>
                      OFF
                    </button>
                  </>
                ) : (
                  <button className="ap-add" onClick={() => setOneOff(key, '09:00')}>
                    + SET ALARM
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="room-label">WAKE SONG</div>
        {(['gentle', 'intense'] as const).map((mood) => (
          <div key={mood} className="ap-tracks">
            <span className={`ap-mood ${mood}`}>{mood === 'gentle' ? 'Gentle' : 'Intense'}</span>
            {TRACKS.filter((t) => t.mood === mood).map((t) => (
              <button
                key={t.id}
                className={`ap-track ${mood}${config.wakeTrack === t.id ? ' active' : ''}`}
                onClick={() => {
                  playPreview(t.id, config.volume);
                  if (config.wakeTrack !== t.id) void send({ wakeTrack: t.id }, { ...config, wakeTrack: t.id });
                }}
              >
                {t.title}
              </button>
            ))}
          </div>
        ))}

        <div className="room-label">VOLUME</div>
        <div className="ap-volumes">
          {VOLUMES.map((v) => (
            <button
              key={v}
              className={`room-level${config.volume === v ? ' active' : ''}`}
              onClick={() => {
                playPreview(config.wakeTrack, v);
                if (config.volume !== v) void send({ volume: v }, { ...config, volume: v });
              }}
            >
              <span className="room-level-bar" style={{ height: `${20 + v * 0.6}%` }} />
              {v}%
            </button>
          ))}
          <button className="ap-test" onClick={() => (preview.current ? stopPreview() : playPreview(config.wakeTrack, config.volume))}>
            ♪ TEST
          </button>
        </div>
        <div className="ap-credits">Music: {CREDITS}</div>
      </section>
    </div>
  );
}
