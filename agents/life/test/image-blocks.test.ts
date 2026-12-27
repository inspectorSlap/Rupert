/** Image redaction every lens client relies on. */
import { describe, it, expect } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { redactImages, hasBase64Images } from '../src/aperture/image-blocks';

// A real JPEG header + random payload, ~60 KB: a realistic photo-size base64 string.
const IMAGE_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(60_000)]);
const IMAGE_B64 = IMAGE_BYTES.toString('base64');
const IMAGE_SHA = createHash('sha256').update(IMAGE_BYTES).digest('hex');
const B64_PROBE = IMAGE_B64.slice(100, 180);
const ottoBody = () => ({ messages: [{ role: 'user', content: [
  { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: IMAGE_B64 } },
  { type: 'text', text: 'Build an Otto skin from this image.' },
] }] }) as any;


describe('image-blocks', () => {
  const msgs = ottoBody().messages;
  it('redacts every base64 image (incl. inside a tool_result) to its identity', () => {
    const nested = [...msgs, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [msgs[0].content[0]] }] }];
    const out = JSON.stringify(redactImages(nested));
    expect(out).not.toContain(B64_PROBE);
    expect(out.split(IMAGE_SHA)).toHaveLength(3);
    expect(redactImages(msgs)[0].content[0]).toEqual({ type: 'image_redacted', sha256: IMAGE_SHA, bytes: IMAGE_BYTES.length, media_type: 'image/jpeg' });
    expect(msgs[0].content[0]).toHaveProperty('source.data', IMAGE_B64);   // input not mutated
  });
  it('is the identity (same reference) without images — other surfaces unchanged', () => {
    const text = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }];
    expect(redactImages(text)).toBe(text);
    expect(hasBase64Images(text)).toBe(false);
  });
});
