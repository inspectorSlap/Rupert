import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CYNC_HOST, CYNC_TLS_PORT, FRAME, powerPacket } from '../src/lib/cync/protocol';
import { openCyncSession } from '../src/lib/cync/session';
import { auth, openSession } from '../../scripts/cync/cync.mjs';

const credential = 'synthetic-otto-tls-credential';
const baseSecret = {
  user_id: 17, authorize: credential,
  room: { homeId: 1, groupId: 2, name: 'Fixture', bulbs: [{ name: 'Fixture bulb', meshIndex: 5 }], controllers: [3] },
};
const pinOf = (cert: Buffer) => new X509Certificate(cert).fingerprint256;
const withPins = (tlsPins: string[]) => ({ ...baseSecret, tlsPins });
const realConnect = tls.connect;
let directory: string;
let trusted: { key: Buffer; cert: Buffer };
let wrongHost: { key: Buffer; cert: Buffer };

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'otto-cync-tls-'));
  const certificate = (domain: string) => {
    const key = join(directory, domain + '.key');
    const cert = join(directory, domain + '.crt');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', `/CN=${domain}`, '-addext', `subjectAltName=DNS:${domain}`,
      '-keyout', key, '-out', cert,
    ], { stdio: 'ignore' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  };
  trusted = certificate(CYNC_HOST);
  // Like the real server: a certificate for another host, which no CA check would accept here.
  wrongHost = certificate('wrong-cync-host.example.test');
});
afterAll(() => { if (directory) rmSync(directory, { force: true, recursive: true }); });

async function localServer(certificate: { key: Buffer; cert: Buffer }, reset = false) {
  const bytes: Buffer[] = [];
  const received = new Set<tls.TLSSocket>();
  const server = tls.createServer(certificate, socket => {
    received.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => received.delete(socket));
    socket.on('data', chunk => {
      bytes.push(chunk);
      if (chunk[0] === FRAME.login) socket.write(Buffer.from('1800000000', 'hex'));
      else socket.destroy();
    });
  });
  server.on('tlsClientError', () => {});
  if (reset) server.on('connection', socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const connect = vi.spyOn(tls, 'connect').mockImplementation((options: tls.ConnectionOptions) => {
    if (options.host !== CYNC_HOST || options.port !== CYNC_TLS_PORT) throw new Error('Unexpected Cync endpoint');
    return realConnect({ ...options, host: '127.0.0.1', port });
  });
  return {
    bytes,
    connect,
    close: async () => {
      connect.mockRestore();
      for (const socket of received) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

it.each([
  { name: 'a certificate matching no pin', client: openCyncSession, pinned: false },
  { name: 'a certificate matching no pin in the operator tool', client: openSession, pinned: false },
  { name: 'a pre-handshake connection reset', client: openCyncSession, pinned: true, reset: true },
])('rejects $name without transmitting the login', async ({ client, pinned, reset }) => {
  const fixture = await localServer(trusted, reset);
  try {
    const pins = pinned ? [pinOf(trusted.cert)] : [pinOf(wrongHost.cert)];
    await expect(client(withPins(pins))).rejects.toMatchObject({ reason: 'connect' });
    expect(fixture.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      servername: CYNC_HOST, minVersion: 'TLSv1.2',
    }));
    expect(Buffer.concat(fixture.bytes)).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

it('rejects the default pins for a server that is not GE, without transmitting the login', async () => {
  const fixture = await localServer(trusted);
  try {
    await expect(openCyncSession(baseSecret)).rejects.toMatchObject({ reason: 'connect' });
    expect(Buffer.concat(fixture.bytes)).toHaveLength(0);
  } finally {
    await fixture.close();
  }
});

it.each([
  { name: 'runtime', client: openCyncSession, cert: () => trusted, pin: (c: Buffer) => pinOf(c) },
  { name: 'operator', client: openSession, cert: () => trusted, pin: (c: Buffer) => pinOf(c) },
  // The real server's certificate names another host (and has expired): the pin alone decides.
  { name: 'runtime, for a certificate naming another host', client: openCyncSession, cert: () => wrongHost,
    pin: (c: Buffer) => pinOf(c).replace(/:/g, '').toLowerCase() },
  { name: 'runtime, pinned by public key', client: openCyncSession, cert: () => wrongHost,
    pin: (c: Buffer) => createHash('sha256')
      .update(new X509Certificate(c).publicKey.export({ type: 'spki', format: 'der' })).digest('hex') },
])('authenticates a pinned certificate and terminates on real socket close in the $name client',
  async ({ client, cert, pin }) => {
    const certificate = cert();
    const fixture = await localServer(certificate);
    try {
      const session = await client(withPins([pin(certificate.cert)]));
      expect(Buffer.concat(fixture.bytes).includes(credential)).toBe(true);
      await expect(session.command((controller: number, seq: number) => powerPacket(controller, seq, 2, false)))
        .rejects.toMatchObject({ reason: 'transport' });
      expect(fixture.connect).toHaveBeenCalledOnce();
      session.close();
    } finally {
      await fixture.close();
    }
  },
);

it('keeps operator credential posts on the configured HTTPS origin', async () => {
  const fetch = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  try {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    await expect(auth.password('fixture@example.test', 'synthetic-password')).rejects.toThrow(/certificate verification/);
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '1');
    await auth.password('fixture@example.test', 'synthetic-password');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://api.gelighting.com/v2/user_auth',
      expect.objectContaining({ redirect: 'error' }));
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
