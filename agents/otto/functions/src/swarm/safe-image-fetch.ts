import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import type { IncomingMessage } from 'node:http';
import { get, type RequestOptions } from 'node:https';
import { BlockList, isIP, type TcpNetConnectOpts } from 'node:net';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const DOWNLOAD_TIMEOUT_MS = 15_000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

// Conservative public Internet policy based on the IANA special-purpose registries.
const specialIpv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) specialIpv4.addSubnet(address, prefix);

const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
const specialIpv6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) specialIpv6.addSubnet(address, prefix, 'ipv6');

export interface FetchedImage {
  buffer: Buffer;
  contentType: string;
}

/** Fail closed for invalid or non-public addresses, including IPv4-mapped IPv6. */
export function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return specialIpv4.check(ip);
  if (family !== 6 || ip.includes('%')) return true;
  return !globalIpv6.check(ip, 'ipv6') || specialIpv6.check(ip, 'ipv6');
}

function hostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

export function isAllowedImageUrl(raw: string): { ok: boolean; reason?: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid url' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'not https' };
  if (url.username || url.password || url.port) return { ok: false, reason: 'credentials or nonstandard port' };
  const host = hostname(url).replace(/\.$/, '');
  if (['localhost', 'local', 'internal'].some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return { ok: false, reason: 'local host' };
  }
  if (isIP(host) && isPrivateIp(host)) return { ok: false, reason: 'private ip literal' };
  return { ok: true };
}

async function lookupBeforeDeadline(host: string, signal: AbortSignal): Promise<LookupAddress[]> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function requestImage(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  const host = hostname(url);
  const literalFamily = isIP(host);
  const addresses = literalFamily
    ? [{ address: host, family: literalFamily }]
    : await lookupBeforeDeadline(host, signal);
  if (addresses.length === 0 || addresses.some(({ address, family }) => isIP(address) !== family || isPrivateIp(address))) {
    throw new Error('blocked url: resolution did not return exclusively public IPs');
  }
  signal.throwIfAborted();
  return await new Promise<IncomingMessage>((resolve, reject) => {
    // A new direct connection per hop keeps normal TLS name verification and Host/SNI, while the socket
    // may use only the vetted addresses, never another DNS resolution. All of them are offered, so
    // Happy Eyeballs (autoSelectFamily) can fall back from an unreachable address or family.
    const options: RequestOptions & Pick<TcpNetConnectOpts, 'autoSelectFamily'> = {
      agent: false,
      autoSelectFamily: true,
      lookup: ((_host: string, opts: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        if (opts?.all) callback(null, addresses.map(({ address, family }) => ({ address, family })));
        else callback(null, addresses[0].address, addresses[0].family);
      }) as RequestOptions['lookup'],
      rejectUnauthorized: true,
      signal,
      headers: { 'Accept-Encoding': 'gzip, deflate, br' },
    };
    get(url, options, resolve).once('error', reject);
  });
}

function decodeBody(encoding: string): Transform | undefined {
  switch (encoding.trim().toLowerCase()) {
    case '':
    case 'identity': return undefined;
    case 'gzip': return createGunzip();
    case 'deflate': return createInflate();
    case 'br': return createBrotliDecompress();
    default: throw new Error('unsupported image content encoding');
  }
}

async function readImage(response: IncomingMessage, signal: AbortSignal): Promise<FetchedImage> {
  const contentType = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) throw new Error('response is not an image');
  if (Number(response.headers['content-length']) > MAX_BYTES) throw new Error('image too large');

  const decoder = decodeBody(response.headers['content-encoding'] ?? '');
  let buffer = Buffer.allocUnsafe(0);
  let bytes = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      const end = bytes + chunk.length;
      if (end > MAX_BYTES) return callback(new Error('image too large'));
      if (end > buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(MAX_BYTES, Math.max(end, buffer.length * 2)));
        buffer.copy(grown, 0, 0, bytes);
        buffer = grown;
      }
      chunk.copy(buffer, bytes);
      bytes = end;
      callback();
    },
  });
  if (decoder) {
    let transferred = 0;
    const transferLimit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        transferred += chunk.length;
        if (transferred > MAX_BYTES) return callback(new Error('image too large'));
        callback(null, chunk);
      },
    });
    await pipeline(response, transferLimit, decoder, sink, { signal });
  } else {
    await pipeline(response, sink, { signal });
  }
  return { buffer: buffer.subarray(0, bytes), contentType };
}

export async function fetchImageSafely(raw: string): Promise<FetchedImage> {
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let next = raw;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const gate = isAllowedImageUrl(next);
    if (!gate.ok) throw new Error(`blocked url: ${gate.reason}`);
    const url = new URL(next);
    const response = await requestImage(url, signal);
    try {
      const status = response.statusCode ?? 0;
      if (REDIRECT_STATUS.has(status)) {
        if (redirects === MAX_REDIRECTS) throw new Error('too many image redirects');
        if (!response.headers.location) throw new Error('image redirect lacks a location');
        next = new URL(response.headers.location, url).href;
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`fetch ${status}`);
      return await readImage(response, signal);
    } finally {
      response.destroy();
    }
  }
  throw new Error('too many image redirects');
}
