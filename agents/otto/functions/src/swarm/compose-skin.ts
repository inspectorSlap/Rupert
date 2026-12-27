// ─── compose-skin — ask sonnet-5-5 (vision) to plan an Otto skin from an image ──
//
// Sends the uploaded artwork through the Holonograph lens (surface
// otto.skin-compose-v1) and gets back a structured composition plan via the forced
// `compose_skin` tool. Otto then does the mechanical part (crop to bbox, flip,
// build the day/night palette, place in the slot). All LLM traffic goes through
// lensCall — the single sanctioned egress.
//
// Through a lens, the contract's routing names the model and the key. Forced tool_choice
// stays here; the lens adapts it for 5.5 (0.45.1).

import { randomUUID } from 'node:crypto';
import { childOfAge } from '../profile/settings';
import { lensCall, toolResult, type LensTool, type RunMode } from './lens-call';
import { fitForVision } from './vision-image';
import { strictTool } from './strict-tools';

/** The structured plan sonnet-5-5 returns (shape = the compose_skin tool). */
export interface SkinPlan {
  safe: boolean; // false → don't apply (inappropriate for the child)
  name: string;
  subject: {
    label: string;
    franchise: string | null; // recognized franchise → enables a companion
    facing: 'left' | 'right' | 'front';
    bbox: { x: number; y: number; w: number; h: number }; // 0–1, top-left origin
  };
  palette: { bgHex: string; primaryHex: string; accentHexes: string[]; mood: 'dark' | 'light' };
  placement: { slot: 'hero' | 'corner' | 'band'; flip: boolean; intensity: number };
  companion: { character: string; note: string } | null;
}

/** The judge's rubric reads this schema too. Strict: the vendor holds the call to it, a refusal included. */
export const COMPOSE_SKIN_TOOL: LensTool = strictTool({
  name: 'compose_skin',
  description: 'Return ONE Otto skin built from the image.',
  input_schema: {
    type: 'object',
    required: ['safe', 'name', 'subject', 'palette', 'placement', 'companion'],
    properties: {
      safe: { type: 'boolean' },
      name: { type: 'string' },
      subject: {
        type: 'object',
        required: ['label', 'franchise', 'facing', 'bbox'],
        properties: {
          label: { type: 'string' },
          franchise: { type: ['string', 'null'] },
          facing: { enum: ['left', 'right', 'front'] },
          bbox: {
            type: 'object',
            required: ['x', 'y', 'w', 'h'],
            properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          },
        },
      },
      palette: {
        type: 'object',
        required: ['bgHex', 'primaryHex', 'accentHexes', 'mood'],
        properties: {
          bgHex: { type: 'string' },
          primaryHex: { type: 'string' },
          accentHexes: { type: 'array', items: { type: 'string' } },
          mood: { enum: ['dark', 'light'] },
        },
      },
      placement: {
        type: 'object',
        required: ['slot', 'flip', 'intensity'],
        properties: { slot: { enum: ['hero', 'corner', 'band'] }, flip: { type: 'boolean' }, intensity: { type: 'number' } },
      },
      companion: { type: ['object', 'null'], properties: { character: { type: 'string' }, note: { type: 'string' } } },
    },
  },
});

export const COMPOSE_SKIN_SYSTEM = `You compose "skins" for Otto, ${childOfAge}'s room dashboard. A skin is a BACKGROUND
graphic plus a color palette — never foreground. The user uploads artwork (usually a video-game
or cartoon character). Study the image and return exactly one compose_skin tool call.

Guidelines:
- subject: the single main character. bbox is a TIGHT box around it, as fractions 0–1 (x,y =
  top-left). facing = which way it looks in the image.
- palette: derive from the image. bgHex = a deep, rich background (dark mood) or a soft light
  tint (light mood). primaryHex = the single most iconic bright color (e.g. a gold sword, a red
  cap). accentHexes = 2–4 more distinct colors from the art. Pick mood from the art's feel.
- placement.slot: a main hero character → "hero" (the big lower-left zone). A small emblem or
  secondary subject → "corner" (top-right) or "band" (bottom strip).
- placement.flip: the subject must face INTO the screen. The hero zone is lower-LEFT, so the
  subject should face RIGHT — set flip=true when it currently faces left (and vice-versa).
- placement.intensity: 0.4–0.7. It is a recessive backdrop; Otto's UI always stays readable.
- companion: if the franchise has one iconic, kid-friendly sidekick that would delight (e.g.
  Meta Knight → Kirby), name it with a one-line note. Otherwise null. Never invent a non-canon one.
- safe: false if the image is not appropriate for a young child (violence, gore, suggestive,
  scary). When false, the skin will not be applied.`;

/** Plan a skin from a base64 image. Throws if the model returns no compose_skin call. */
export async function composeSkin(
  imageB64: string,
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp',
  opts?: { runMode?: RunMode },
): Promise<SkinPlan> {
  // The model sees a size-capped copy; Otto still crops/renders from the original (same aspect).
  const img = await fitForVision(imageB64, mediaType);
  const resp = await lensCall('otto.skin-compose-v1', {
    intent: 'otto-skin',
    model: 'claude-sonnet-5-5',
    maxTokens: 1024, // lensCall raises to >=4096 for 5.5
    system: COMPOSE_SKIN_SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.imageB64 } },
          { type: 'text', text: 'Build an Otto skin from this image.' },
        ],
      },
    ],
    tools: [COMPOSE_SKIN_TOOL],
    toolChoice: { type: 'tool', name: 'compose_skin' },
    substrate: { 'cohort.agent': 'otto' },
    correlationId: `otto-skin-${randomUUID()}`,
    runMode: opts?.runMode,
    timeoutMs: 50_000, // inside the 60 s admin functions that call this
  });
  const plan = toolResult<SkinPlan>(resp, 'compose_skin');
  if (!plan) throw new Error('the model returned no compose_skin tool call');
  return plan;
}
