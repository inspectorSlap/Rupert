/**
 * GE Cync wire protocol — pure byte builders and parsers (no I/O).
 *
 * GE publishes no API. This is the reverse-engineered protocol the Home Assistant
 * integrations use (nikshriv/cync_lights, Kinachi249/pycync): commands go over a binary
 * TLS socket to cm-sec.gelighting.com:23779. Every builder here is pinned byte-for-byte
 * against packets produced by the Python reference (test/cync-protocol.test.ts).
 *
 * Frame: [type:1][length:4 BE][payload:length]. Types used:
 *   0x13 login → 0x18 login ok
 *   0x73 command / state request (to a Wi-Fi "controller" bulb that relays into the mesh)
 *   0x7b ack, carrying the command's sequence number
 *   0x43 / 0x73(…0x52) state reports
 */

export const CYNC_HOST = 'cm-sec.gelighting.com';
export const CYNC_TLS_PORT = 23779;

/**
 * The Cync server's identity, pinned. It does not pass Node's CA and hostname checks: it presents a
 * certificate for `*.xlink.cloud`, not `cm-sec.gelighting.com`, and that certificate expired on
 * 2025-08-14. So the session trusts exactly these SHA-256 fingerprints instead (session.ts `connectTls`)
 * and sends nothing until one matches.
 *
 * Each entry is the SHA-256 of the leaf certificate (DER) or of its public key (DER SubjectPublicKeyInfo),
 * hex, with or without colons. Read on 2026-11-27 with:
 *   openssl s_client -connect cm-sec.gelighting.com:23779 -servername cm-sec.gelighting.com </dev/null \
 *     | openssl x509 -noout -fingerprint -sha256                        # the certificate
 *   … | openssl x509 -noout -pubkey | openssl pkey -pubin -outform der | openssl dgst -sha256   # the key
 * Rotate without a deploy by adding `tlsPins` to the CYNC_CREDENTIALS secret (it replaces this list).
 */
export const CYNC_TLS_PINS: readonly string[] = [
  // leaf certificate, CN=*.xlink.cloud, notAfter 2025-08-14
  '86:B7:39:EF:2B:A4:02:9B:75:A9:33:56:0D:4F:86:97:06:3B:CD:0D:16:60:8E:AE:D0:2E:72:86:E3:EB:CF:78',
  // its public key (survives a reissue on the same key)
  '44f2f353b2375ea411f6fe07410d203dcca1076c3affd5f38e6df69c002b5ffa',
];

export const FRAME = {
  login: 0x13,
  loginOk: 0x18,
  command: 0x73,
  ack: 0x7b,
  status: 0x43,
} as const;

/** Cync's "tone" byte: 0-100 is white at a color temperature (0 = warm 2000K, 100 = cool 7000K); 254 = RGB. */
export const TONE_RGB = 254;

export type Rgb = readonly [number, number, number];

const u16be = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const u32be = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
/** Mesh/group ids travel little-endian inside the command payload. */
const meshLE = (id: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(id);
  return b;
};
const hex = (s: string): Buffer => Buffer.from(s, 'hex');

export function loginPacket(userId: number, authorize: string): Buffer {
  const authz = Buffer.from(authorize, 'ascii');
  return Buffer.concat([
    hex('13000000'),
    Buffer.from([10 + authz.length]),
    hex('03'),
    u32be(userId),
    u16be(authz.length),
    authz,
    hex('0000b4'),
  ]);
}

export interface ComboState {
  on: boolean;
  /** 0-100 */
  brightness: number;
  /** 0-100 white temperature, or TONE_RGB */
  tone: number;
  rgb: Rgb;
}

/** Power + brightness + (white temp | RGB) in one packet — the only "set" packet Otto needs. */
export function comboPacket(controller: number, seq: number, meshId: number, s: ComboState): Buffer {
  const mesh = meshLE(meshId);
  const on = s.on ? 1 : 0;
  const sum = 496 + mesh[0] + mesh[1] + on + s.brightness + s.tone + s.rgb[0] + s.rgb[1] + s.rgb[2];
  return Buffer.concat([
    hex('7300000022'),
    u32be(controller),
    u16be(seq),
    hex('007e00000000f8f010000000000000'),
    mesh,
    hex('f00000'),
    Buffer.from([on, s.brightness, s.tone, s.rgb[0], s.rgb[1], s.rgb[2], sum % 256]),
    hex('7e'),
  ]);
}

/** On/off without touching color — used for "off" so the color is remembered for next "on". */
export function powerPacket(controller: number, seq: number, meshId: number, on: boolean): Buffer {
  const mesh = meshLE(meshId);
  return Buffer.concat([
    hex('730000001f'),
    u32be(controller),
    u16be(seq),
    hex('007e00000000f8d00d000000000000'),
    mesh,
    hex(on ? 'd00000010000' : 'd00000000000'),
    Buffer.from([((on ? 430 : 429) + mesh[0] + mesh[1]) % 256]),
    hex('7e'),
  ]);
}

/** Ask the mesh (via a controller) to report every bulb's state. */
export function stateRequestPacket(controller: number, seq: number): Buffer {
  return Buffer.concat([hex('7300000018'), u32be(controller), u16be(seq), hex('007e00000000f85206000000ffff0000567e')]);
}

/** Reply the server expects when it pushes a 0x73 status frame to us. */
export function statusAckPacket(payload: Buffer): Buffer {
  return Buffer.concat([hex('7300000007'), payload.subarray(0, 4), payload.subarray(4, 6), hex('00')]);
}

export interface Frame {
  type: number;
  payload: Buffer;
}

const HEADER_BYTES = 5;
/** Headroom above a full 256-entry mesh dump (24 bytes per state record). */
export const MAX_CYNC_PAYLOAD_BYTES = 64 * 1024;

export class CyncFrameError extends Error {}

function payloadLength(header: Buffer): number {
  const size = header.readUInt32BE(1);
  if (size > MAX_CYNC_PAYLOAD_BYTES) throw new CyncFrameError('Cync frame exceeds the supported size.');
  return size;
}

/** Split complete frames and preserve an incomplete tail for byte-level callers. */
export function splitFrames(buf: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let rest = buf;
  while (rest.length >= HEADER_BYTES) {
    const size = HEADER_BYTES + payloadLength(rest);
    if (rest.length < size) break;
    frames.push({ type: rest[0], payload: rest.subarray(HEADER_BYTES, size) });
    rest = rest.subarray(size);
  }
  return { frames, rest };
}

/** A stream retains only one bounded frame and copies each payload byte once. */
export class CyncFrameDecoder {
  private readonly header = Buffer.alloc(HEADER_BYTES);
  private headerUsed = 0;
  private payload: Buffer | undefined;
  private payloadUsed = 0;

  get partial(): boolean { return this.headerUsed > 0; }

  reset(): void {
    this.headerUsed = 0;
    this.payload = undefined;
    this.payloadUsed = 0;
  }

  push(chunk: Buffer, receive: (frame: Frame) => boolean): void {
    for (let offset = 0; offset < chunk.length;) {
      if (this.headerUsed < HEADER_BYTES) {
        const count = Math.min(HEADER_BYTES - this.headerUsed, chunk.length - offset);
        chunk.copy(this.header, this.headerUsed, offset, offset + count);
        this.headerUsed += count;
        offset += count;
        if (this.headerUsed < HEADER_BYTES) return;
        this.payload = Buffer.allocUnsafe(payloadLength(this.header));
      }

      const payload = this.payload!;
      const count = Math.min(payload.length - this.payloadUsed, chunk.length - offset);
      chunk.copy(payload, this.payloadUsed, offset, offset + count);
      this.payloadUsed += count;
      offset += count;
      if (this.payloadUsed < payload.length) return;

      const type = this.header[0];
      this.reset();
      if (!receive({ type, payload })) return;
    }
  }
}

/** Sequence number an 0x7b ack is acknowledging. */
export function ackSeq(f: Frame): number | null {
  return f.type === FRAME.ack && f.payload.length >= 6 ? f.payload.readUInt16BE(4) : null;
}

export interface BulbState {
  meshIndex: number;
  on: boolean;
  brightness: number;
  /** 0-100 white temperature, or TONE_RGB when in color mode */
  tone: number;
  rgb: Rgb;
}

/** Bulb states carried by a frame (both report shapes the mesh sends), else []. */
export function parseBulbStates(f: Frame): BulbState[] {
  const out: BulbState[] = [];
  const p = f.payload;
  if (f.type === FRAME.command && p.length > 51 && p[13] === 0x52) {
    // Full state dump: 24-byte records after a 22-byte header.
    for (let r = p.subarray(22); r.length > 24; r = r.subarray(24)) {
      const on = r[8] > 0;
      out.push({ meshIndex: r[0], on, brightness: on ? r[12] : 0, tone: r[16], rgb: [r[20], r[21], r[22]] });
    }
  } else if (f.type === FRAME.status && p.length >= 26 && p[4] === 1 && p[5] === 1 && p[6] === 6) {
    // Status push: 19-byte records after a 7-byte header.
    for (let r = p.subarray(7); r.length >= 19; r = r.subarray(19)) {
      const on = r[4] > 0;
      out.push({ meshIndex: r[3], on, brightness: on ? r[5] : 0, tone: r[6], rgb: [r[7], r[8], r[9]] });
    }
  }
  return out;
}
