// Admit a bounded still image and send a size-capped copy to the vision surface.
// The copy keeps the unrotated image coordinates used by the hero and companion renderers.

import sharp, { type OutputInfo } from 'sharp';

export type VisionMedia = 'image/jpeg' | 'image/png' | 'image/webp';

const MAX_EDGE = 1568;
const MAX_INPUT_EDGE = 8192;
const MAX_INPUT_PIXELS = 16_000_000;
const NATIVE_TIMEOUT_SECONDS = 2;
export const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_B64 = 4 * Math.ceil(MAX_INPUT_BYTES / 3);
export const MAX_VISION_B64 = 900_000; // leaves space for the other fields in the lens request

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const FORMATS: Record<VisionMedia, 'jpeg' | 'png' | 'webp'> = {
  'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp',
};

export class VisionInputError extends Error {
  constructor(public readonly status: 400 | 413 | 415, message: string) {
    super(message);
    this.name = 'VisionInputError';
  }
}

function decodeBase64(encoded: string): Buffer {
  if (encoded.length > MAX_INPUT_B64) throw new VisionInputError(413, 'Image must be at most 5 MiB.');
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new VisionInputError(400, 'Image must use standard padded base64.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_INPUT_BYTES) throw new VisionInputError(413, 'Image must be at most 5 MiB.');
  if (bytes.toString('base64') !== encoded) throw new VisionInputError(400, 'Image must use standard padded base64.');
  return bytes;
}

function actualMedia(bytes: Buffer): VisionMedia | undefined {
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

function assertStillPng(bytes: Buffer): void {
  // libpng can expose only the default image of an APNG. Inspect its chunks
  // as well, using lengths from the bounded input instead of scanning pixel data.
  for (let offset = PNG_SIGNATURE.length; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > bytes.length) break;
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      throw new VisionInputError(415, 'Animated images are not supported.');
    }
    if (type === 'IEND' && length === 0 && next === bytes.length) return;
    offset = next;
  }
  throw new VisionInputError(400, 'The PNG is incomplete or malformed.');
}

function assertStillWebp(bytes: Buffer): void {
  if (bytes.readUInt32LE(4) !== bytes.length - 8) throw new VisionInputError(400, 'The WebP is incomplete or malformed.');
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('latin1', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const next = offset + 8 + length + (length % 2);
    if (next > bytes.length) break;
    if (type === 'ANIM' || type === 'ANMF' || (type === 'VP8X' && length > 0 && (bytes[offset + 8] & 0x02))) {
      throw new VisionInputError(415, 'Animated images are not supported.');
    }
    offset = next;
  }
  if (offset !== bytes.length) throw new VisionInputError(400, 'The WebP is incomplete or malformed.');
}

/** Translate asynchronous decoder failures without catching programming errors outside Sharp. */
async function readImage<T>(result: Promise<T>): Promise<T> {
  try {
    return await result;
  } catch (error) {
    // `limitInputPixels` makes Sharp refuse a too-large image while reading its header.
    if (error instanceof Error && /pixel limit/i.test(error.message)) {
      throw new VisionInputError(413, 'Image exceeds the source dimension or pixel limit.');
    }
    throw new VisionInputError(400, 'Image could not be decoded or prepared.');
  }
}

export async function fitForVision(
  imageB64: string,
  mediaType: VisionMedia,
): Promise<{ imageB64: string; mediaType: 'image/webp' }> {
  const bytes = decodeBase64(imageB64);
  if (!Object.hasOwn(FORMATS, mediaType) || actualMedia(bytes) !== mediaType) {
    throw new VisionInputError(415, 'Image data must match the declared JPEG, PNG, or WebP format.');
  }
  if (mediaType === 'image/png') assertStillPng(bytes);
  if (mediaType === 'image/webp') assertStillWebp(bytes);

  const source = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning', animated: false });
  const { format, width, height, pages } = await readImage(source.metadata());
  if (format !== FORMATS[mediaType]) throw new VisionInputError(415, 'Image data does not match the declared format.');
  if ((pages ?? 1) !== 1) throw new VisionInputError(415, 'Only single-frame images are supported.');
  if (!width || !height || width > MAX_INPUT_EDGE || height > MAX_INPUT_EDGE || width * height > MAX_INPUT_PIXELS) {
    throw new VisionInputError(413, 'Image exceeds the source dimension or pixel limit.');
  }

  // A raw output forces full decoding. Resizing the original directly can
  // otherwise use decoder subsampling and leave some compressed pixels unread.
  const decoded = await readImage(source.toColourspace('srgb').raw({ depth: 'uchar' })
    .timeout({ seconds: NATIVE_TIMEOUT_SECONDS }).toBuffer({ resolveWithObject: true }));
  const { channels } = decoded.info;
  if ((channels !== 3 && channels !== 4) || decoded.info.width !== width || decoded.info.height !== height) {
    throw new VisionInputError(400, 'Image pixel layout could not be validated.');
  }
  const pixels = sharp(decoded.data, { raw: { width, height, channels }, limitInputPixels: MAX_INPUT_PIXELS });
  // The pixels are already validated, so an encode that fails (a timeout on a busy instance) is ours:
  // try the next, smaller size, and answer 5xx only if every size failed.
  let failures = 0;
  const sizes = [[MAX_EDGE, 85], [1024, 70], [640, 50]] as const;
  for (const [edge, quality] of sizes) {
    let encoded: { data: Buffer; info: OutputInfo };
    try {
      encoded = await pixels.clone()
        .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
        .webp({ quality, effort: 4 }).timeout({ seconds: NATIVE_TIMEOUT_SECONDS })
        .toBuffer({ resolveWithObject: true });
    } catch {
      failures++;
      continue;
    }
    const { data, info } = encoded;
    if (data.length && info.width <= MAX_EDGE && info.height <= MAX_EDGE &&
        4 * Math.ceil(data.length / 3) <= MAX_VISION_B64) {
      return { imageB64: data.toString('base64'), mediaType: 'image/webp' };
    }
  }
  if (failures === sizes.length) throw new Error('The image could not be encoded for vision at any size.');
  throw new VisionInputError(413, 'Image could not fit the vision size limit.');
}
