/**
 * The wake-up alarm's sound: real, produced recordings under /alarm/tracks (licenses in
 * public/alarm/CREDITS.md), loudness-matched so the volume steps mean the same on every song.
 *
 *   - The SUNRISE BED is a calm ambient piece that rises with the lights for 10 minutes.
 *   - The WAKE SONG is the child's pick: gentle (bright, orchestral, modern-Nintendo feel) or
 *     intense (EDM / dubstep, Geometry Dash energy).
 *
 * A tiny WebAudio synth stays underneath as an invisible safety net: if a file can't play (cache
 * miss + no Wi-Fi), the alarm still makes music instead of failing silently.
 * Volumes ramp, never jump: the bed rises with the lights, and the wake song fades in over ~30 s.
 */

export type Mood = 'gentle' | 'intense';

export interface Track {
  id: string;
  title: string;
  mood: Mood;
  src: string;
}

type SongId = 'sunrise' | 'bubbles' | 'dash';

const T = (id: string, title: string, mood: Mood): Track => ({ id, title, mood, src: `/alarm/tracks/${id}.mp3` });

export const TRACKS: Track[] = [
  T('mouse-business', "It's Mouse Business", 'gentle'),
  T('hide-and-seek', 'Hide and Seek', 'gentle'),
  T('wonderful-day', 'Wonderful Day', 'gentle'),
  T('feather-duster', 'Feather Duster', 'gentle'),
  T('galactic-fandango', 'Galactic Fandango', 'gentle'),
  T('swing-has-swung', 'Swing Has Swung', 'gentle'),
  T('woah', 'WOAH', 'intense'),
  T('dubstep-damage', 'Dubstep Damage', 'intense'),
  T('smash-it', 'Smash It', 'intense'),
  T('pulsar', 'Pulsar', 'intense'),
  T('rush', 'Rush', 'intense'),
  T('back-to-zero', 'Back to Zero', 'intense'),
];

/** The bed under the sunrise (not pickable). */
export const SUNRISE_BED: Track = T('sunrise-bed', 'Sunrise', 'gentle');

export const DEFAULT_TRACK = TRACKS[0].id;

/** CC BY attribution (shown on the Alarm panel). */
export const CREDITS = 'Shane Ivers (silvermansound.com) · Of Far Different Nature & MedicineStorm · Kevin MacLeod (incompetech.com) — CC BY 4.0';

/* Preloaded files: the next ring's song is fetched ahead of time and played from memory, so a
   Wi-Fi drop just before can't silence it. (A failed preload just means streaming, then the synth.) */
const preloaded = new Map<string, string>();
export async function preload(track: Track): Promise<void> {
  if (preloaded.has(track.src)) return;
  try {
    const r = await fetch(track.src);
    if (r.ok) preloaded.set(track.src, URL.createObjectURL(await r.blob()));
  } catch {
    /* offline now — try again on the next render */
  }
}

/** Unknown ids (e.g. a song that was retired) fall back to the default. */
export const trackById = (id: string): Track => TRACKS.find((t) => t.id === id) ?? TRACKS[0];

/* ───────────────────────────── synth songs ───────────────────────────── */

interface Song {
  bpm: number;
  /** steps per beat (2 = eighths, 4 = sixteenths) */
  div: number;
  lead: (number | null)[];
  leadWave: OscillatorType;
  /** seconds of ring per lead note (a music-box pluck vs a held chip note) */
  leadDecay: number;
  bass?: (number | null)[];
  bassWave?: OscillatorType;
  /** k = kick, s = snare, h = hat, . = rest — one char per step */
  drums?: string;
  gain: number;
}

const _ = null;
const chord = (notes: number[], pattern: number[]) => pattern.map((i) => notes[i]);

const SONGS: Record<SongId, Song> = {
  // Slow, sparse, warm: the sunrise bed. Long bell tones over a soft root.
  sunrise: {
    bpm: 66,
    div: 2,
    lead: [72, _, 79, _, 76, _, _, _, 74, _, 79, _, 72, _, _, _, 69, _, 76, _, 74, _, _, _, 72, _, 76, _, 79, _, _, _],
    leadWave: 'sine',
    leadDecay: 2.2,
    bass: [48, _, _, _, _, _, _, _, 43, _, _, _, _, _, _, _, 45, _, _, _, _, _, _, _, 41, _, _, _, _, _, _, _],
    bassWave: 'sine',
    gain: 0.5,
  },
  // Bouncy, happy, cozy-platformer: a pentatonic tune over a skipping bass.
  bubbles: {
    bpm: 112,
    div: 2,
    lead: [
      72, 76, 79, 76, 81, 79, 76, 74, 72, 74, 76, 79, 76, 74, 72, _,
      77, 81, 84, 81, 79, 76, 74, 72, 74, 76, 79, 76, 74, 72, _, _,
    ],
    leadWave: 'triangle',
    leadDecay: 0.45,
    bass: [48, _, 55, _, 48, _, 55, _, 45, _, 52, _, 45, _, 52, _, 41, _, 48, _, 41, _, 48, _, 43, _, 50, _, 43, _, 50, _],
    bassWave: 'triangle',
    drums: 'k...h...k...h...k...h...k...h.h.',
    gain: 0.55,
  },
  // Fast arpeggios, driving bass, four-on-the-floor: rhythm-game energy.
  dash: {
    bpm: 150,
    div: 4,
    lead: [
      ...chord([69, 72, 76, 81], [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 2, 3, 2]),
      ...chord([65, 69, 72, 77], [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 2, 3, 2]),
      ...chord([72, 76, 79, 84], [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 2, 3, 2]),
      ...chord([67, 71, 74, 79], [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 3, 2, 3, 2, 3, 3]),
    ],
    leadWave: 'square',
    leadDecay: 0.09,
    bass: [
      45, _, 45, _, 45, _, 45, _, 45, _, 45, _, 57, _, 45, _, 41, _, 41, _, 41, _, 41, _, 41, _, 41, _, 53, _, 41, _,
      48, _, 48, _, 48, _, 48, _, 48, _, 48, _, 60, _, 48, _, 43, _, 43, _, 43, _, 43, _, 43, _, 43, _, 55, _, 47, _,
    ],
    bassWave: 'sawtooth',
    drums: 'k.h.s.h.k.h.s.hhk.h.s.h.k.h.s.hhk.h.s.h.k.h.s.hhk.h.s.h.k.hks.ss',
    gain: 0.32,
  },
};

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

let shared: AudioContext | null = null;
function ctx(): AudioContext {
  if (!shared || shared.state === 'closed') {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    shared = new Ctor();
  }
  if (shared.state === 'suspended') void shared.resume();
  return shared;
}

let noiseBuf: AudioBuffer | null = null;
function noise(ac: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 0.3, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

/* ───────────────────────────── voices ───────────────────────────── */

export interface Voice {
  /** 0..1, ramped over `seconds` */
  setVolume(v: number, seconds?: number): void;
  stop(fadeSeconds?: number): void;
}

/** Perceived loudness: a linear slider feels wrong; square it. */
const curve = (v: number) => Math.max(0, Math.min(1, v)) ** 2;

class SynthVoice implements Voice {
  private ac = ctx();
  private out = this.ac.createGain();
  private timer: number;
  private step = 0;
  private nextAt: number;
  private stopped = false;

  constructor(private song: Song, volume: number) {
    this.out.gain.value = curve(volume);
    this.out.connect(this.ac.destination);
    this.nextAt = this.ac.currentTime + 0.05;
    this.timer = window.setInterval(() => this.schedule(), 40);
    this.schedule();
  }

  private schedule() {
    const stepDur = 60 / this.song.bpm / this.song.div;
    while (!this.stopped && this.nextAt < this.ac.currentTime + 0.2) {
      const s = this.song;
      const lead = s.lead[this.step % s.lead.length];
      if (lead != null) this.note(lead, this.nextAt, s.leadWave, s.leadDecay, s.gain);
      const bass = s.bass?.[this.step % s.bass.length];
      if (bass != null) this.note(bass, this.nextAt, s.bassWave ?? 'triangle', stepDur * 1.8, s.gain * 0.7);
      const drum = s.drums?.[this.step % s.drums.length];
      if (drum && drum !== '.') this.hit(drum, this.nextAt, s.gain);
      this.nextAt += stepDur;
      this.step++;
    }
  }

  private note(midi: number, t: number, wave: OscillatorType, decay: number, level: number) {
    const o = this.ac.createOscillator();
    const g = this.ac.createGain();
    o.type = wave;
    o.frequency.value = hz(midi);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level * (wave === 'square' || wave === 'sawtooth' ? 0.35 : 0.8), t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(g);
    g.connect(this.out);
    o.start(t);
    o.stop(t + decay + 0.05);
  }

  private hit(kind: string, t: number, level: number) {
    if (kind === 'k') {
      const o = this.ac.createOscillator();
      const g = this.ac.createGain();
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(level * 0.9, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + 0.18);
      return;
    }
    const src = this.ac.createBufferSource();
    src.buffer = noise(this.ac);
    const f = this.ac.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = kind === 'h' ? 7000 : 1800;
    const g = this.ac.createGain();
    const len = kind === 'h' ? 0.04 : 0.14;
    g.gain.setValueAtTime(level * (kind === 'h' ? 0.25 : 0.5), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(f);
    f.connect(g);
    g.connect(this.out);
    src.start(t);
    src.stop(t + len + 0.02);
  }

  setVolume(v: number, seconds = 0.3) {
    const now = this.ac.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(this.out.gain.value, now);
    this.out.gain.linearRampToValueAtTime(curve(v), now + Math.max(0.02, seconds));
  }

  stop(fadeSeconds = 0.5) {
    this.setVolume(0, fadeSeconds);
    window.setTimeout(() => {
      this.stopped = true;
      window.clearInterval(this.timer);
      this.out.disconnect();
    }, fadeSeconds * 1000 + 100);
  }
}

class FileVoice implements Voice {
  private el = new Audio();
  private target = 0;
  private ramp: number | null = null;
  private fallback: Voice | null = null;

  constructor(src: string, volume: number, onFail: () => Voice) {
    this.el.src = src;
    this.el.loop = true;
    this.el.volume = curve(volume);
    this.target = volume;
    this.el.addEventListener('error', () => {
      if (!this.fallback) this.fallback = onFail();
      this.fallback.setVolume(this.target, 0.5);
    });
    this.el.play().catch(() => {
      if (!this.fallback) this.fallback = onFail();
    });
  }

  setVolume(v: number, seconds = 0.3) {
    this.target = v;
    if (this.fallback) return this.fallback.setVolume(v, seconds);
    if (this.ramp) window.clearInterval(this.ramp);
    const from = this.el.volume;
    const to = curve(v);
    const steps = Math.max(1, Math.round((seconds * 1000) / 50));
    let i = 0;
    this.ramp = window.setInterval(() => {
      i++;
      this.el.volume = from + ((to - from) * i) / steps;
      if (i >= steps && this.ramp) {
        window.clearInterval(this.ramp);
        this.ramp = null;
      }
    }, 50);
  }

  stop(fadeSeconds = 0.5) {
    this.fallback?.stop(fadeSeconds);
    this.setVolume(0, fadeSeconds);
    window.setTimeout(() => {
      this.el.pause();
      this.el.removeAttribute('src');
    }, fadeSeconds * 1000 + 100);
  }
}

const silent: Voice = { setVolume() {}, stop() {} };

function fileOrSynth(track: Track, song: SongId, volume: number): Voice {
  try {
    return new FileVoice(preloaded.get(track.src) ?? track.src, volume, () => new SynthVoice(SONGS[song], volume));
  } catch {
    return silent;
  }
}

/** Start a song at `volume` (0..1). A file that can't play falls back to a synth of the same mood. */
export function play(track: Track, volume: number): Voice {
  return fileOrSynth(track, track.mood === 'intense' ? 'dash' : 'bubbles', volume);
}

/** The sunrise bed (falls back to the synth sunrise tune). */
export function playSunrise(volume: number): Voice {
  return fileOrSynth(SUNRISE_BED, 'sunrise', volume);
}
