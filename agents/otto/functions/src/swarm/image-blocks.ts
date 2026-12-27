// ─── Image blocks in a vision request ───────────────────────────────────────────────────────────
// The skin composer sends a base64 image,
// and Otto records the messages as TEXT in two places: user_hash and judge sight. Everything that records
// or shows the messages as text goes through redactImages(): each base64 image becomes a reference that
// keeps its identity (sha256 of the decoded bytes) without the bytes. The ONLY consumers of the real image
// are the producer call and a judge that receives it as an image content block (collectImageBlocks).
import { createHash } from 'crypto';

export interface ImageRef { type: 'image_redacted'; sha256: string; bytes: number; media_type: string }

function isBase64Image(b: any): boolean {
  return !!b && b.type === 'image' && b.source?.type === 'base64' && typeof b.source.data === 'string';
}

function refOf(b: any): ImageRef {
  const buf = Buffer.from(String(b.source.data), 'base64');
  return { type: 'image_redacted', sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length, media_type: String(b.source.media_type ?? '') };
}

// Walk content arrays, including a tool_result's own content array.
function eachBase64Image(messages: unknown, fn: (b: any) => void): void {
  if (!Array.isArray(messages)) return;
  const walk = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (isBase64Image(b)) fn(b);
      else if (b?.type === 'tool_result') walk(b.content);
    }
  };
  for (const m of messages) walk((m as any)?.content);
}

export function hasBase64Images(messages: unknown): boolean {
  let found = false;
  eachBase64Image(messages, () => { found = true; });
  return found;
}

/** The messages with every base64 image replaced by its ImageRef. Same reference when none. */
export function redactImages<T>(messages: T): T {
  if (!hasBase64Images(messages)) return messages;
  const redactContent = (content: any): any => Array.isArray(content)
    ? content.map(b => isBase64Image(b) ? refOf(b)
        : b?.type === 'tool_result' && Array.isArray(b.content) ? { ...b, content: redactContent(b.content) } : b)
    : content;
  return (messages as any[]).map(m => ({ ...m, content: redactContent(m?.content) })) as T;
}

/** The original image blocks (up to `max`), for a judge that must SEE the image. */
export function collectImageBlocks(messages: unknown, max = 4): any[] {
  const out: any[] = [];
  eachBase64Image(messages, b => { if (out.length < max) out.push({ type: 'image', source: b.source }); });
  return out;
}

/** Substrate columns describing the images (identity only, never the bytes). {} when none. */
export function imageGroundingColumns(messages: unknown): Record<string, string> {
  const refs: ImageRef[] = [];
  eachBase64Image(messages, b => refs.push(refOf(b)));
  if (!refs.length) return {};
  return {
    'grounding.image_sha256':     refs.map(r => r.sha256).join(','),
    'grounding.image_bytes':      refs.map(r => String(r.bytes)).join(','),
    'grounding.image_media_type': refs.map(r => r.media_type).join(','),
    'grounding.image_count':      String(refs.length),
  };
}
