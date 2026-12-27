/**
 * Skins — Otto's personalization layer. A skin is a palette that overrides the design-token
 * CSS variables on :root, so picking one instantly re-themes the WHOLE kiosk (nav, timeline,
 * cards, flash cards, Otto's face — everything reads these tokens).
 *
 * Each skin has a DAY and a NIGHT palette, so a chosen skin still breathes with the time of
 * day exactly like the base theme. The active skin
 * + the current mood pick the palette; App re-applies on either change. "Classic" overrides
 * nothing (both palettes empty) and falls back to the built-in day/night mood CSS.
 *
 * A hand-authored set plus the installation's own (`kiosk.skins` in the settings), applied as
 * inline CSS variables on document.documentElement (inline wins over the stylesheet's mood
 * rules). The choice persists in localStorage.
 */
import { installation } from '../installation';

export type Mood = 'day' | 'night';
export type Vars = Record<string, string>;

/** The three almost-never-used dead-space regions a skin graphic can occupy. */
export type SlotId = 'hero' | 'corner' | 'band';

/**
 * One graphic composed into a slot as a BACKGROUND layer. The UI always wins —
 * graphics sit behind the tiles and recede (opacity + a legibility scrim), with the
 * subject's focal point in the clear dead space. The composer (Vision → crop/flip → place) emits
 * the same manifest.
 */
export interface SkinGraphic {
  slot: SlotId;
  src: string; // bundled asset now; a server (Storage) URL once the composer lands
  flip?: boolean; // mirror horizontally — face the subject INTO the screen
  scale?: number; // size within the slot (1 = default)
  offsetX?: number; // fine nudge, px
  offsetY?: number;
  intensity?: number; // 0..1 — how present it is (opacity); a truly-dead slot can go bolder
}

export interface Skin {
  id: string;
  name: string;
  blurb: string;
  day: Vars; // CSS custom properties for day mode (empty = follow the base mood theme)
  night: Vars; // …and for night mode
  graphics?: SkinGraphic[]; // full-graphic composition in the dead-space slots
  composedAt?: number; // epoch ms, server-composed skins only — bumps when a new one is made
}

/** Every token a skin may override — cleared before a new skin is applied so none linger. */
export const SKIN_VARS: readonly string[] = [
  '--bg',
  '--panel',
  '--panel-2',
  '--ink',
  '--ink-dim',
  '--line',
  '--line-2',
  '--cyan',
  '--blue',
  '--violet',
  '--magenta',
  '--lime',
  '--amber',
  '--glow',
  '--glow-1',
  '--glow-2',
  '--grid',
];

export const SKINS: Skin[] = [
  {
    id: 'classic',
    name: 'Otto Classic',
    blurb: 'The original — follows the day',
    day: {},
    night: {},
  },
  {
    id: 'synthwave',
    name: 'Synthwave',
    blurb: 'Neon 80s outrun',
    night: {
      '--bg': '#150a2e', '--panel': '#221046', '--panel-2': '#2b1457',
      '--ink': '#f4ecff', '--ink-dim': '#b9a0e0',
      '--line': 'rgba(197,148,255,0.16)', '--line-2': 'rgba(197,148,255,0.30)',
      '--cyan': '#22e0e6', '--blue': '#5b8cff', '--violet': '#c187ff',
      '--magenta': '#ff5bd1', '--lime': '#b4ff5c', '--amber': '#ffd04d',
      '--glow': '0 0 24px rgba(255,91,209,0.30)', '--glow-1': 'rgba(255,91,209,0.16)',
      '--glow-2': 'rgba(34,224,230,0.12)', '--grid': 'rgba(197,148,255,0.06)',
    },
    day: {
      '--bg': '#f3eefc', '--panel': '#ffffff', '--panel-2': '#f7f1ff',
      '--ink': '#2a1a4a', '--ink-dim': '#6b5a8f',
      '--line': 'rgba(120,60,180,0.14)', '--line-2': 'rgba(120,60,180,0.26)',
      '--cyan': '#0ca3a8', '--blue': '#4257d6', '--violet': '#7c3aed',
      '--magenta': '#d6189f', '--lime': '#5a9e12', '--amber': '#c27a0a',
      '--glow': '0 0 20px rgba(214,24,159,0.18)', '--glow-1': 'rgba(214,24,159,0.10)',
      '--glow-2': 'rgba(12,163,168,0.08)', '--grid': 'rgba(120,60,180,0.05)',
    },
  },
  {
    id: 'inferno',
    name: 'Inferno',
    blurb: 'Molten lava',
    night: {
      '--bg': '#180605', '--panel': '#2a0e09', '--panel-2': '#36140d',
      '--ink': '#ffe9df', '--ink-dim': '#e3a98f',
      '--line': 'rgba(255,138,80,0.16)', '--line-2': 'rgba(255,138,80,0.32)',
      '--cyan': '#ff7a33', '--blue': '#ff5533', '--violet': '#ff9a5c',
      '--magenta': '#ff4d5e', '--lime': '#ffd24d', '--amber': '#ffae3d',
      '--glow': '0 0 24px rgba(255,122,51,0.32)', '--glow-1': 'rgba(255,80,40,0.16)',
      '--glow-2': 'rgba(255,180,60,0.12)', '--grid': 'rgba(255,138,80,0.055)',
    },
    day: {
      '--bg': '#fdeee6', '--panel': '#fffaf7', '--panel-2': '#fff2ea',
      '--ink': '#4a1c0e', '--ink-dim': '#9c5a3c',
      '--line': 'rgba(200,90,40,0.14)', '--line-2': 'rgba(200,90,40,0.28)',
      '--cyan': '#d4560f', '--blue': '#d13a1a', '--violet': '#c2621f',
      '--magenta': '#d12d4d', '--lime': '#c2920a', '--amber': '#c2740a',
      '--glow': '0 0 20px rgba(212,86,15,0.18)', '--glow-1': 'rgba(209,58,26,0.10)',
      '--glow-2': 'rgba(230,150,40,0.08)', '--grid': 'rgba(200,90,40,0.05)',
    },
  },
  {
    id: 'toxic',
    name: 'Toxic',
    blurb: 'Glowing slime',
    night: {
      '--bg': '#04140b', '--panel': '#0a2015', '--panel-2': '#0d291b',
      '--ink': '#e6ffe9', '--ink-dim': '#8fd0a6',
      '--line': 'rgba(100,255,160,0.15)', '--line-2': 'rgba(100,255,160,0.30)',
      '--cyan': '#39ffb0', '--blue': '#37d0ff', '--violet': '#a0ff7a',
      '--magenta': '#5bffd1', '--lime': '#b6ff4d', '--amber': '#eaff4d',
      '--glow': '0 0 24px rgba(57,255,176,0.30)', '--glow-1': 'rgba(57,255,176,0.14)',
      '--glow-2': 'rgba(55,208,255,0.10)', '--grid': 'rgba(100,255,160,0.055)',
    },
    day: {
      '--bg': '#eafaf0', '--panel': '#ffffff', '--panel-2': '#f2fdf6',
      '--ink': '#0d3320', '--ink-dim': '#4a8a63',
      '--line': 'rgba(20,150,80,0.14)', '--line-2': 'rgba(20,150,80,0.28)',
      '--cyan': '#0a9d6a', '--blue': '#0a93c2', '--violet': '#4a9e12',
      '--magenta': '#0aa37a', '--lime': '#4d9a0f', '--amber': '#7a9e0a',
      '--glow': '0 0 20px rgba(10,157,106,0.16)', '--glow-1': 'rgba(10,157,106,0.09)',
      '--glow-2': 'rgba(10,147,194,0.07)', '--grid': 'rgba(20,150,80,0.05)',
    },
  },
  {
    id: 'arctic',
    name: 'Arctic',
    blurb: 'Frozen cyan',
    night: {
      '--bg': '#061423', '--panel': '#0c2033', '--panel-2': '#102a42',
      '--ink': '#eaf6ff', '--ink-dim': '#9fc0dc',
      '--line': 'rgba(150,210,255,0.16)', '--line-2': 'rgba(150,210,255,0.30)',
      '--cyan': '#6fe8ff', '--blue': '#5aa6ff', '--violet': '#9cc0ff',
      '--magenta': '#7fe0ff', '--lime': '#8ff0d0', '--amber': '#ffe08a',
      '--glow': '0 0 24px rgba(111,232,255,0.28)', '--glow-1': 'rgba(90,166,255,0.14)',
      '--glow-2': 'rgba(150,210,255,0.10)', '--grid': 'rgba(150,210,255,0.05)',
    },
    day: {
      '--bg': '#eaf3fb', '--panel': '#ffffff', '--panel-2': '#f3f9ff',
      '--ink': '#0e2a44', '--ink-dim': '#51708e',
      '--line': 'rgba(40,110,180,0.13)', '--line-2': 'rgba(40,110,180,0.26)',
      '--cyan': '#0e8fbf', '--blue': '#2563eb', '--violet': '#4a7fd6',
      '--magenta': '#0e9dbf', '--lime': '#0f9a7a', '--amber': '#c2900a',
      '--glow': '0 0 20px rgba(14,143,191,0.16)', '--glow-1': 'rgba(37,99,235,0.08)',
      '--glow-2': 'rgba(40,110,180,0.07)', '--grid': 'rgba(40,110,180,0.05)',
    },
  },
  {
    id: 'galaxy',
    name: 'Galaxy',
    blurb: 'Deep-space nebula',
    night: {
      '--bg': '#05030f', '--panel': '#110a26', '--panel-2': '#170e30',
      '--ink': '#f0ecff', '--ink-dim': '#b0a4d6',
      '--line': 'rgba(170,150,255,0.16)', '--line-2': 'rgba(170,150,255,0.30)',
      '--cyan': '#8a7bff', '--blue': '#5b7cff', '--violet': '#b58cff',
      '--magenta': '#ff6bd6', '--lime': '#7affd1', '--amber': '#ffcf6b',
      '--glow': '0 0 26px rgba(138,123,255,0.32)', '--glow-1': 'rgba(255,107,214,0.14)',
      '--glow-2': 'rgba(91,124,255,0.14)', '--grid': 'rgba(170,150,255,0.05)',
    },
    day: {
      '--bg': '#efeafb', '--panel': '#ffffff', '--panel-2': '#f6f2ff',
      '--ink': '#231a40', '--ink-dim': '#675a8c',
      '--line': 'rgba(110,90,200,0.14)', '--line-2': 'rgba(110,90,200,0.26)',
      '--cyan': '#6a3aed', '--blue': '#4257d6', '--violet': '#7c3aed',
      '--magenta': '#d6189f', '--lime': '#0f9a7a', '--amber': '#c2740a',
      '--glow': '0 0 22px rgba(106,58,237,0.16)', '--glow-1': 'rgba(214,24,159,0.08)',
      '--glow-2': 'rgba(66,87,214,0.08)', '--grid': 'rgba(110,90,200,0.05)',
    },
  },
  {
    id: 'sunset',
    name: 'Sunset',
    blurb: 'Warm dusk coral',
    night: {
      '--bg': '#1a0d16', '--panel': '#2a1322', '--panel-2': '#35182b',
      '--ink': '#ffeef0', '--ink-dim': '#dca7b4',
      '--line': 'rgba(255,150,170,0.16)', '--line-2': 'rgba(255,150,170,0.30)',
      '--cyan': '#ff8a5c', '--blue': '#ff6b9d', '--violet': '#c97bff',
      '--magenta': '#ff5c8a', '--lime': '#ffd06b', '--amber': '#ffb15c',
      '--glow': '0 0 24px rgba(255,138,92,0.30)', '--glow-1': 'rgba(255,107,157,0.14)',
      '--glow-2': 'rgba(201,123,255,0.12)', '--grid': 'rgba(255,150,170,0.05)',
    },
    day: {
      '--bg': '#fdeef0', '--panel': '#fffafa', '--panel-2': '#fff2f3',
      '--ink': '#45141f', '--ink-dim': '#9c5a68',
      '--line': 'rgba(210,80,110,0.14)', '--line-2': 'rgba(210,80,110,0.26)',
      '--cyan': '#d4560f', '--blue': '#d6187a', '--violet': '#9c3aed',
      '--magenta': '#d12d5a', '--lime': '#c2900a', '--amber': '#c2740a',
      '--glow': '0 0 20px rgba(212,86,15,0.16)', '--glow-1': 'rgba(214,24,122,0.08)',
      '--glow-2': 'rgba(156,58,237,0.08)', '--grid': 'rgba(210,80,110,0.05)',
    },
  },
  ...(installation.skins as Skin[]),
];

/** Base-theme values for previewing Classic (which overrides nothing), per mood. */
const DEFAULTS: Record<Mood, Vars> = {
  night: { '--bg': '#04060d', '--panel': '#090e1a', '--ink': '#cdd6f0', '--cyan': '#38e1ff', '--violet': '#a78bfa', '--magenta': '#ff5cd6' },
  day: { '--bg': '#e9eff9', '--panel': '#ffffff', '--ink': '#17233d', '--cyan': '#0e9dbf', '--violet': '#7c3aed', '--magenta': '#db2777' },
};

/** The handful of colors a gallery tile needs to paint itself in a skin's palette for a mood. */
export function swatchOf(skin: Skin, mood: Mood): { bg: string; panel: string; ink: string; a1: string; a2: string; a3: string } {
  const vars = skin[mood];
  const g = (k: string): string => vars[k] ?? DEFAULTS[mood][k];
  return { bg: g('--bg'), panel: g('--panel'), ink: g('--ink'), a1: g('--cyan'), a2: g('--violet'), a3: g('--magenta') };
}

/**
 * Server-composed skins (an emailed photo → appConfig/skin → a Vision-built skin) layer over
 * the static set as a runtime registry, so getSkin / applySkin / the gallery treat a composed
 * skin exactly like a built-in one. App re-populates this from the live Firestore doc.
 */
const customRegistry = new Map<string, Skin>();

export function registerCustomSkins(list: Skin[]): void {
  customRegistry.clear();
  for (const s of list) customRegistry.set(s.id, s);
}

/** The built-in skins plus any server-composed ones (for the gallery). */
export function allSkins(): Skin[] {
  return customRegistry.size ? [...SKINS, ...customRegistry.values()] : SKINS;
}

export function getSkin(id: string): Skin {
  return customRegistry.get(id) ?? SKINS.find((s) => s.id === id) ?? SKINS[0];
}

/** Apply a skin for a mood: clear prior overrides, then set this skin's vars for that mood. */
export function applySkin(id: string, mood: Mood): void {
  const root = document.documentElement;
  for (const k of SKIN_VARS) root.style.removeProperty(k);
  const skin = getSkin(id);
  for (const [k, v] of Object.entries(skin[mood])) root.style.setProperty(k, v);
  root.setAttribute('data-skin', skin.id);
}

const STORE_KEY = 'otto:skin';

export function loadSkinId(): string {
  try {
    return localStorage.getItem(STORE_KEY) ?? 'classic';
  } catch {
    return 'classic';
  }
}

export function saveSkinId(id: string): void {
  try {
    localStorage.setItem(STORE_KEY, id);
  } catch {
    /* locked-down storage — the choice just won't persist this session */
  }
}

// A newly composed skin takes over the wall ONCE (so emailing Otto a photo visibly lands);
// we remember the last composedAt we auto-applied so a reload — or a manual pick afterwards —
// never gets re-hijacked by the same skin.
const AUTO_KEY = 'otto:skin:autoAt';

export function loadAutoAt(): number {
  try {
    return Number(localStorage.getItem(AUTO_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function saveAutoAt(at: number): void {
  try {
    localStorage.setItem(AUTO_KEY, String(at));
  } catch {
    /* non-persisting storage — auto-apply will just re-trigger next load, harmless */
  }
}

/** A rough mood for the very first paint (before App's clock resolves the real one). */
export function initialMood(): Mood {
  const h = new Date().getHours();
  return h >= 7 && h < 18 ? 'day' : 'night';
}

/** Apply the saved skin at startup (before first paint) to avoid a flash of the default theme. */
export function applySavedSkin(): void {
  applySkin(loadSkinId(), initialMood());
}
