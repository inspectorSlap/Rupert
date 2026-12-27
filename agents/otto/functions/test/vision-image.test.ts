import { crc32 } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { fitForVision, MAX_INPUT_BYTES, MAX_VISION_B64, type VisionMedia } from '../src/swarm/vision-image';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: '#33557799' } });

function pngChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

describe('fitForVision', () => {
  it.each([
    ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp'],
  ] as const)('admits real %s and emits a single bounded WebP', async (format, media) => {
    const original = await image(32, 16).toFormat(format).toBuffer();
    const out = await fitForVision(original.toString('base64'), media);
    expect(out.mediaType).toBe('image/webp');
    expect(out.imageB64.length).toBeLessThanOrEqual(MAX_VISION_B64);
    const meta = await sharp(Buffer.from(out.imageB64, 'base64')).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 32, height: 16, hasAlpha: format !== 'jpeg' });
    expect(meta.pages ?? 1).toBe(1);
  });

  it('shrinks a low-byte 4000-pixel PNG while preserving the aspect ratio', async () => {
    const original = (await image(4000, 100).png().toBuffer()).toString('base64');
    expect(original.length).toBeLessThan(MAX_VISION_B64);
    const out = await fitForVision(original, 'image/png');
    expect(out.imageB64.length).toBeLessThanOrEqual(MAX_VISION_B64);
    const meta = await sharp(Buffer.from(out.imageB64, 'base64')).metadata();
    expect(meta).toMatchObject({ width: 1568, height: 39 });
  });

  it('steps down in size until incompressible pixels fit the byte budget', async () => {
    const width = 1200, height = 1000;
    const original = (await sharp(randomBytes(width * height * 4), { raw: { width, height, channels: 4 } })
      .png().toBuffer()).toString('base64');
    expect(original.length).toBeGreaterThan(MAX_VISION_B64);
    const out = await fitForVision(original, 'image/png');
    expect(out.imageB64.length).toBeLessThanOrEqual(MAX_VISION_B64);
    const meta = await sharp(Buffer.from(out.imageB64, 'base64')).metadata();
    expect(meta.width! / meta.height!).toBeCloseTo(1.2, 2);
  });

  it.each(['AAAA=', 'AA A=', '____', 'AB==', 'AAB=', 'data:image/png;base64,AAAA', 'AAAA\n'])(
    'rejects noncanonical base64 (%s)',
    async encoded => { await expect(fitForVision(encoded, 'image/png')).rejects.toMatchObject({ status: 400 }); },
  );

  it('rejects a decoded size over the cap even when it shares the allowed encoded length', async () => {
    const oversized = Buffer.alloc(MAX_INPUT_BYTES + 1).toString('base64');
    expect(oversized.length).toBe(4 * Math.ceil(MAX_INPUT_BYTES / 3));
    await expect(fitForVision(oversized, 'image/png')).rejects.toMatchObject({ status: 413 });
    await expect(fitForVision(oversized + 'AAAA', 'image/png')).rejects.toMatchObject({ status: 413 });
  });

  it.each([
    ['image/png', Buffer.from('unrecognizable bytes')],
    ['image/webp', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
  ] as [VisionMedia, Buffer][])('rejects unsupported bytes declared as %s', async (media, bytes) => {
    await expect(fitForVision(bytes.toString('base64'), media)).rejects.toMatchObject({ status: 415 });
  });

  it('rejects image type mismatch even for real images', async () => {
    const encoded = (await image(20, 20).png().toBuffer()).toString('base64');
    await expect(fitForVision(encoded, 'image/jpeg')).rejects.toMatchObject({ status: 415 });
  });

  it('rejects a JPEG whose header is readable but whose pixel stream is incomplete', async () => {
    const jpeg = await image(120, 120).jpeg().toBuffer();
    const truncated = jpeg.subarray(0, -30);
    await expect(sharp(truncated).metadata()).resolves.toMatchObject({ width: 120, height: 120 });
    await expect(fitForVision(truncated.toString('base64'), 'image/jpeg')).rejects.toMatchObject({ status: 400 });
  });

  it.each([[8200, 10], [4100, 4100]])('bounds source dimensions (%i×%i) with 413', async (w, h) => {
    const encoded = (await image(w, h).png().toBuffer()).toString('base64');
    await expect(fitForVision(encoded, 'image/png')).rejects.toMatchObject({ name: 'VisionInputError', status: 413 });
  });

  it('rejects APNG control chunks even when PNG metadata can read the default image', async () => {
    const original = await image(32, 16).png().toBuffer();
    const animated = Buffer.concat([original.subarray(0, 33), pngChunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
      original.subarray(33)]);
    await expect(fitForVision(animated.toString('base64'), 'image/png')).rejects.toMatchObject({ status: 415 });
  });

  it('rejects a real multi-frame WebP', async () => {
    const data = Buffer.concat([Buffer.alloc(16 * 16 * 3, 100), Buffer.alloc(16 * 16 * 3, 200)]);
    const animation = await sharp(data, { raw: { width: 16, height: 32, pageHeight: 16, channels: 3 } })
      .webp({ delay: [100, 100] }).toBuffer();
    await expect(sharp(animation).metadata()).resolves.toMatchObject({ pages: 2 });
    await expect(fitForVision(animation.toString('base64'), 'image/webp')).rejects.toMatchObject({ status: 415 });
  });

  it('tries the next size when an encode fails, and answers 5xx only when every size fails', async () => {
    const encoded = (await image(32, 16).png().toBuffer()).toString('base64');
    const original = sharp.prototype.toBuffer;
    // Call 1 decodes the source; calls 2+ are the WebP encodes, largest first.
    const failEncodes = (count: number) => {
      let calls = 0;
      return vi.spyOn(sharp.prototype, 'toBuffer').mockImplementation(function (this: sharp.Sharp, ...args: unknown[]) {
        calls++;
        if (calls > 1 && calls <= 1 + count) return Promise.reject(new Error('timeout: 2s'));
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as never);
    };
    let spy = failEncodes(1);
    try {
      await expect(fitForVision(encoded, 'image/png')).resolves.toMatchObject({ mediaType: 'image/webp' });
      expect(spy).toHaveBeenCalledTimes(3);
    } finally { spy.mockRestore(); }
    spy = failEncodes(3);
    try {
      const failure = await fitForVision(encoded, 'image/png').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toHaveProperty('status');
    } finally { spy.mockRestore(); }
  });
});
