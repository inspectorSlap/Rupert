import { EventEmitter } from 'node:events';
import type { IncomingHttpHeaders } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Readable, PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { fetchImageSafely, isAllowedImageUrl, isPrivateIp } from '../src/swarm/safe-image-fetch';

describe('isAllowedImageUrl', () => {
  it('allows a normal https host', () => {
    expect(isAllowedImageUrl('https://cdn.example.com/k.png').ok).toBe(true);
  });
  it('blocks non-https', () => {
    expect(isAllowedImageUrl('http://example.com/k.png')).toMatchObject({ ok: false });
  });
  it('blocks localhost / .local / .internal', () => {
    expect(isAllowedImageUrl('https://localhost/k.png').ok).toBe(false);
    expect(isAllowedImageUrl('https://printer.local/k.png').ok).toBe(false);
    expect(isAllowedImageUrl('https://svc.internal/k.png').ok).toBe(false);
  });
  it('blocks private IPv4 + IPv6 literals', () => {
    for (const url of [
      'https://127.0.0.1/k.png',
      'https://10.0.0.5/k.png',
      'https://192.168.1.9/k.png',
      'https://169.254.1.1/k.png',
      'https://[::1]/k.png',
    ]) {
      expect(isAllowedImageUrl(url).ok, url).toBe(false);
    }
  });
  it('rejects junk', () => {
    expect(isAllowedImageUrl('not a url').ok).toBe(false);
  });
});

describe('isPrivateIp', () => {
  it('flags private / loopback / link-local', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '192.168.0.1', '172.16.0.1', '172.31.9.9', '169.254.1.1', '::1', 'fc00::1', 'fe80::1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
  it('passes public addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '2606:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
});

const transport = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: transport.lookup }));
vi.mock('node:https', () => ({ get: transport.get }));

const MAX = 5 * 1024 * 1024;
const IMAGE_URL = 'https://cdn.example.com/start';
const PUBLIC = { address: '1.1.1.1', family: 4 };
const PNG = { 'content-type': 'image/png; charset=binary' };
const image = (body: Readable, headers: IncomingHttpHeaders = PNG, statusCode = 200) =>
  Object.assign(body, { headers, statusCode });

function respond(body: ReturnType<typeof image>): void {
  transport.get.mockImplementationOnce((_url, _options, callback) => {
    queueMicrotask(() => callback(body));
    return new EventEmitter();
  });
}

describe('fetchImageSafely', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    transport.lookup.mockResolvedValue([PUBLIC]);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    'https://localhost./a', 'https://printer.local./a', 'https://foo.localhost/a',
    'https://user:secret@cdn.example.com/a', 'https://cdn.example.com:8443/a',
    'https://0x7f000001/a', 'https://[::ffff:7f00:1]/a', 'https://[::ffff:8.8.8.8]/a',
  ])('rejects %s before DNS or connection', async (url) => {
    await expect(fetchImageSafely(url)).rejects.toThrow('blocked url');
    expect(transport.lookup).not.toHaveBeenCalled();
    expect(transport.get).not.toHaveBeenCalled();
  });

  it.each([
    '100.64.0.1', '198.19.0.1', '203.0.113.8', '224.0.0.1', '240.1.0.1',
    '::ffff:127.0.0.1', '64:ff9b::a00:1', 'febf::1', '::127.0.0.1', '2001:db8::1',
    '2002:a00:1::', 'ff02::1',
  ])('denies a mixed DNS answer containing %s', async (address) => {
    transport.lookup.mockResolvedValue([PUBLIC, { address, family: address.includes(':') ? 6 : 4 }]);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('exclusively public');
    expect(transport.get).not.toHaveBeenCalled();
  });

  it.each(['http://cdn.example.com/a', 'https://169.254.169.254/a', '//[::ffff:7f00:1]/a'])(
    'cancels the redirect before requesting %s', async (location) => {
      const redirect = image(new PassThrough(), { location }, 302);
      respond(redirect);
      await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('blocked url');
      expect(redirect.destroyed).toBe(true);
      expect(transport.get).toHaveBeenCalledTimes(1);
    },
  );

  it('resolves each hop afresh and pins the vetted IP while keeping the HTTPS name', async () => {
    const redirect = image(new PassThrough(), { location: '//static.example.com/photo' }, 301);
    respond(redirect);
    respond(image(Readable.from([Buffer.from('image bytes')])));
    const secondAddress = { address: '2606:4700::1111', family: 6 };
    transport.lookup.mockResolvedValueOnce([PUBLIC]).mockResolvedValueOnce([secondAddress]);

    await expect(fetchImageSafely(IMAGE_URL)).resolves.toEqual({
      buffer: Buffer.from('image bytes'), contentType: 'image/png',
    });
    expect(redirect.destroyed).toBe(true);
    expect(transport.lookup.mock.calls.map(([name]) => name)).toEqual(['cdn.example.com', 'static.example.com']);
    const calls = transport.get.mock.calls;
    for (const [i, expected] of [PUBLIC, secondAddress].entries()) {
      const [url, options] = calls[i] as [URL, RequestOptions];
      const pinned = vi.fn();
      options.lookup?.(url.hostname, {}, pinned);
      expect(pinned).toHaveBeenCalledWith(null, expected.address, expected.family);
      expect(options).toMatchObject({ agent: false, rejectUnauthorized: true, autoSelectFamily: true });
      expect(url.hostname).toBe(i ? 'static.example.com' : 'cdn.example.com');
    }
    expect(calls[0][1].signal).toBe(calls[1][1].signal);
    expect(transport.lookup).toHaveBeenCalledTimes(2);
  });

  it('offers every vetted address to the connection, so one unreachable address is not the end', async () => {
    respond(image(Readable.from([Buffer.from('image bytes')])));
    const v6 = { address: '2606:4700::1111', family: 6 };
    transport.lookup.mockResolvedValueOnce([PUBLIC, v6]);
    await fetchImageSafely(IMAGE_URL);
    const [url, options] = transport.get.mock.calls[0] as [URL, RequestOptions];
    const all = vi.fn();
    (options.lookup as unknown as (h: string, o: object, cb: unknown) => void)(url.hostname, { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [PUBLIC, v6]);
  });

  it('fails a same-host relative redirect if its new DNS answers change to private', async () => {
    const redirect = image(new PassThrough(), { location: '/other' }, 307);
    respond(redirect);
    transport.lookup.mockResolvedValueOnce([PUBLIC]).mockResolvedValueOnce([{ address: '10.2.3.4', family: 4 }]);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('exclusively public');
    expect(redirect.destroyed).toBe(true);
    expect(transport.get).toHaveBeenCalledTimes(1);
  });

  it('bounds redirect loops and closes every response', async () => {
    const bodies = Array.from({ length: 4 }, () => image(new PassThrough(), { location: '/start' }, 308));
    bodies.forEach(respond);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('too many image redirects');
    expect(transport.get).toHaveBeenCalledTimes(4);
    expect(bodies.every((body) => body.destroyed)).toBe(true);
  });

  it.each([
    [PNG, 500], [{}, 200], [{ ...PNG, 'content-length': String(MAX + 1) }, 200],
    [{ ...PNG, 'content-encoding': 'unsupported' }, 200], [{}, 302],
  ] as const)('destroys an unacceptable response without reading its body (%j, %i)', async (headers, status) => {
    const read = vi.fn();
    const body = image(new Readable({ read }), headers, status);
    respond(body);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(body.destroyed).toBe(true);
  });

  it.each([undefined, '1'])('stops streaming at the first over-cap chunk for a length of %s', async (length) => {
    let produced = 0;
    const body = image(new Readable({
      read() {
        produced++;
        setImmediate(() => { if (!this.destroyed) this.push(Buffer.alloc(1024 * 1024)); });
      },
    }), { ...PNG, 'content-length': length });
    respond(body);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('image too large');
    expect(body.destroyed).toBe(true);
    expect(produced).toBeLessThanOrEqual(7);
  });

  it('rejects an oversized decoded stream even with a small compressed Content-Length', async () => {
    const wire = gzipSync(Buffer.alloc(MAX + 1));
    const body = image(Readable.from([wire]), { ...PNG, 'content-length': String(wire.length), 'content-encoding': 'gzip' });
    respond(body);
    await expect(fetchImageSafely(IMAGE_URL)).rejects.toThrow('image too large');
    expect(body.destroyed).toBe(true);
  });

  it('accepts an image exactly at the decoded byte ceiling', async () => {
    const contents = Buffer.alloc(MAX, 1);
    const wire = gzipSync(contents);
    respond(image(Readable.from([wire]), { ...PNG, 'content-encoding': 'gzip' }));
    const result = await fetchImageSafely(IMAGE_URL);
    expect(result.contentType).toBe('image/png');
    expect(result.buffer.equals(contents)).toBe(true);
  });

  it('ends a stuck DNS lookup without opening a connection', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    transport.lookup.mockReturnValue(new Promise(() => {}));
    const result = fetchImageSafely(IMAGE_URL);
    controller.abort(new Error('deadline passed'));
    await expect(result).rejects.toThrow('deadline passed');
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(transport.get).not.toHaveBeenCalled();
  });

  it('destroys a stalled response when the shared download deadline expires', async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const body = image(new PassThrough());
    respond(body);
    const result = fetchImageSafely(IMAGE_URL);
    const rejection = expect(result).rejects.toThrow(/abort/i);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await rejection;
    expect(body.destroyed).toBe(true);
  });
});
