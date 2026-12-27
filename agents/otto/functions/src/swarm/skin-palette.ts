// ─── skin-palette — expand a compose_skin palette into Otto's full day+night tokens ──
//
// A compose_skin plan hands back a sparse palette — one background hex, one iconic
// "primary", a few accents, and a single mood. Otto's theme needs the FULL token set
// (17 CSS custom properties) for BOTH a day and a night palette, because every skin
// still breathes day↔night like the base theme ("skins need a day and night
// mode"). This module does that expansion — all of it SERVER-SIDE (the Pi
// only renders; it receives finished {day,night} Vars and applies them verbatim).
//
// We derive a rich DARK palette and a soft LIGHT palette in the SAME hue family from the
// one source palette — exactly how the hand-authored skins are built (Meta Knight = gold
// on indigo at night, darkened gold on a lilac tint by day). `--lime`/`--amber` keep their
// functional green/amber roles (success / caution) rather than being forced off-palette.
//
// The key list MUST stay in lockstep with kiosk/src/lib/skins.ts `SKIN_VARS` — the client
// clears exactly those before applying a skin, so a token we emit but it doesn't clear (or
// vice-versa) would leak across skins. skin-palette.test.ts pins the list.

export type Vars = Record<string, string>;

/** The palette slice of a compose_skin plan (see SkinPlan.palette in compose-skin.ts). */
export interface PlanPalette {
  bgHex: string;
  primaryHex: string;
  accentHexes: string[];
  mood: 'dark' | 'light';
}

/** Every token both palettes define — mirrors kiosk `SKIN_VARS` (keep in sync). */
export const SKIN_VAR_KEYS = [
  '--bg', '--panel', '--panel-2', '--ink', '--ink-dim', '--line', '--line-2',
  '--cyan', '--blue', '--violet', '--magenta', '--lime', '--amber',
  '--glow', '--glow-1', '--glow-2', '--grid',
] as const;

/* ── color math (HSL-based; no deps) ─────────────────────────────────────────── */

interface RGB { r: number; g: number; b: number; }
interface HSL { h: number; s: number; l: number; } // h 0–360, s/l 0–1

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const clamp01 = (n: number): number => clamp(n, 0, 1);

/** Validate + canonicalize a hex string; fall back if it isn't a usable color. */
function normalizeHex(hex: string, fallback: string): string {
  let h = (hex || '').trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return /^[0-9a-fA-F]{6}$/.test(h) ? `#${h.toLowerCase()}` : fallback;
}

function parseHex(hex: string): RGB {
  const h = normalizeHex(hex, '#000000').slice(1);
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

function toHex({ r, g, b }: RGB): string {
  const h = (n: number): string => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function rgbToHsl({ r, g, b }: RGB): HSL {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    switch (max) {
      case R: h = ((G - B) / d) % 6; break;
      case G: h = (B - R) / d + 2; break;
      default: h = (R - G) / d + 4; break;
    }
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: clamp01(s), l: clamp01(l) };
}

function hslToRgb({ h, s, l }: HSL): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((((h % 360) + 360) % 360)) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; }
  else if (hp < 2) { r = x; g = c; }
  else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; }
  else if (hp < 5) { r = x; b = c; }
  else { r = c; b = x; }
  const m = l - c / 2;
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

const hsl = (h: number, s: number, l: number): string => toHex(hslToRgb({ h, s: clamp01(s), l: clamp01(l) }));
const hslOf = (hex: string): HSL => rgbToHsl(parseHex(hex));

/** `rgba(r, g, b, a)` from a hex + alpha — for lines/glows/grid overlays. */
function withAlpha(hex: string, a: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${clamp01(a)})`;
}

/** Keep hue, make it POP on a dark bg: lift lightness into a bright band, stay saturated. */
const forDark = (hex: string): string => { const c = hslOf(hex); return hsl(c.h, Math.max(c.s, 0.5), clamp(c.l, 0.56, 0.72)); };
/** Keep hue, make it READ on a white bg: push lightness down, stay vivid. */
const forLight = (hex: string): string => { const c = hslOf(hex); return hsl(c.h, Math.max(c.s, 0.5), clamp(c.l, 0.3, 0.44)); };

/* ── the expansion ───────────────────────────────────────────────────────────── */

/**
 * Expand a compose_skin palette into Otto's full day + night token sets. Deterministic and
 * pure — safe to unit-test and to run on any uploaded image's derived palette. Invalid hexes
 * fall back gracefully (never throws), so a sloppy model response can't break theming.
 */
export function buildPalette(p: PlanPalette): { day: Vars; night: Vars } {
  const primary = normalizeHex(p.primaryHex, '#7c6cff');
  const bg = normalizeHex(p.bgHex, p.mood === 'light' ? '#eeeaf8' : '#0b0820');
  const accents = (p.accentHexes ?? [])
    .map((h) => normalizeHex(h, ''))
    .filter((h): h is string => h.length > 0);
  const pick = (i: number): string => (accents.length ? accents[i % accents.length] : primary);

  // Hue family: the background's hue if it carries real color, else the primary's.
  const bgHSL = hslOf(bg);
  const baseHue = bgHSL.s > 0.08 ? bgHSL.h : hslOf(primary).h;
  const baseSat = clamp(bgHSL.s || 0.5, 0.35, 0.75);

  // The six accent SLOTS. cyan/blue/violet/magenta track the palette; lime/amber stay
  // functional (go/success is green, caution/reward is amber) so UI semantics survive.
  const green = hsl(130, 0.6, 0.55);
  const amber = hsl(40, 0.85, 0.58);
  const slots = [primary, pick(0), pick(1), pick(2), green, amber];

  // ── NIGHT (rich, dark) ──
  const lightAccent = hsl(baseHue, Math.min(baseSat + 0.1, 0.85), 0.8); // lines / grid on dark
  const nAcc = slots.map(forDark);
  const night: Vars = {
    '--bg': hsl(baseHue, baseSat, 0.07),
    '--panel': hsl(baseHue, clamp(baseSat - 0.03, 0.3, 0.6), 0.15),
    '--panel-2': hsl(baseHue, clamp(baseSat - 0.04, 0.3, 0.6), 0.2),
    '--ink': hsl(baseHue, 0.6, 0.95),
    '--ink-dim': hsl(baseHue, 0.38, 0.76),
    '--line': withAlpha(lightAccent, 0.16),
    '--line-2': withAlpha(lightAccent, 0.3),
    '--cyan': nAcc[0],
    '--blue': nAcc[1],
    '--violet': nAcc[2],
    '--magenta': nAcc[3],
    '--lime': nAcc[4],
    '--amber': nAcc[5],
    '--glow': `0 0 24px ${withAlpha(nAcc[0], 0.32)}`,
    '--glow-1': withAlpha(nAcc[0], 0.15),
    '--glow-2': withAlpha(nAcc[2], 0.14),
    '--grid': withAlpha(lightAccent, 0.05),
  };

  // ── DAY (soft light tint of the same family) ──
  const darkAccent = hsl(baseHue, clamp(baseSat, 0.4, 0.7), 0.45); // lines / grid on white
  const dAcc = slots.map(forLight);
  const day: Vars = {
    '--bg': hsl(baseHue, clamp(baseSat, 0.35, 0.6), 0.95),
    '--panel': '#ffffff',
    '--panel-2': hsl(baseHue, clamp(baseSat, 0.35, 0.6), 0.97),
    '--ink': hsl(baseHue, 0.4, 0.18),
    '--ink-dim': hsl(baseHue, 0.22, 0.45),
    '--line': withAlpha(darkAccent, 0.14),
    '--line-2': withAlpha(darkAccent, 0.26),
    '--cyan': dAcc[0],
    '--blue': dAcc[1],
    '--violet': dAcc[2],
    '--magenta': dAcc[3],
    '--lime': dAcc[4],
    '--amber': dAcc[5],
    '--glow': `0 0 20px ${withAlpha(dAcc[0], 0.2)}`,
    '--glow-1': withAlpha(dAcc[0], 0.1),
    '--glow-2': withAlpha(dAcc[2], 0.08),
    '--grid': withAlpha(darkAccent, 0.05),
  };

  return { day, night };
}
