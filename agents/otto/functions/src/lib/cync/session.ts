import { createHash } from 'node:crypto';
import tls from 'node:tls';
import { z } from 'zod';
import {
  CYNC_HOST,
  CYNC_TLS_PINS,
  CYNC_TLS_PORT,
  FRAME,
  ackSeq,
  loginPacket,
  parseBulbStates,
  CyncFrameDecoder,
  CyncFrameError,
  stateRequestPacket,
  statusAckPacket,
  type BulbState,
  type Frame,
} from './protocol';

/**
 * The CYNC_CREDENTIALS secret: the Cync session (written once by scripts/cync/login.mjs, run by
 * a parent) PLUS the one group Otto may drive (written by scripts/cync/discover.mjs).
 *
 * The target lives here, next to the credentials, on purpose: no callable accepts a target, so
 * the only way to point Otto at another room is to write this secret, which takes Secret Manager
 * access. The Cync account itself reaches every room in the house.
 */
export const CyncSecretSchema = z.object({
  user_id: z.number().int().positive(),
  authorize: z.string().min(1),
  room: z.object({
    homeId: z.number().int(),
    groupId: z.number().int().min(0).max(0xffff),
    name: z.string(),
    bulbs: z
      .array(
        z.object({
          name: z.string(),
          meshIndex: z.number().int().min(0).max(255),
          /** What the kiosk calls this bulb; a bulb without a side can only be driven with the group. */
          side: z.enum(['left', 'right']).optional(),
        }),
      )
      .min(1),
    controllers: z.array(z.number().int().positive()).min(1),
  }),
  /** Replaces `CYNC_TLS_PINS` when set, so a parent can rotate the pin by writing the secret. */
  tlsPins: z.array(z.string().regex(/^(?:[0-9a-fA-F]{2}:?){31}[0-9a-fA-F]{2}$/)).min(1).optional(),
});
export type CyncSecret = z.infer<typeof CyncSecretSchema>;
export type CyncRoom = CyncSecret['room'];

export class CyncError extends Error {
  constructor(
    public readonly reason: 'connect' | 'login' | 'no-ack' | 'config' | 'transport' | 'protocol' | 'closed',
    message: string,
  ) {
    super(message);
    this.name = 'CyncError';
  }
}

export function parseCyncSecret(raw: string | undefined): CyncSecret {
  if (!raw) throw new CyncError('config', 'CYNC_CREDENTIALS is not set.');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new CyncError('config', 'CYNC_CREDENTIALS is not JSON.');
  }
  const parsed = CyncSecretSchema.safeParse(json);
  if (!parsed.success) throw new CyncError('config', 'CYNC_CREDENTIALS has no room target — run scripts/cync/discover.mjs.');
  return parsed.data;
}

/** The slice of a socket the session uses (a TLSSocket in production). */
export interface CyncSocket {
  readonly destroyed?: boolean;
  write(b: Buffer): unknown;
  on(ev: 'data', cb: (b: Buffer) => void): unknown;
  on(ev: 'error' | 'end' | 'close', cb: () => void): unknown;
  removeListener(ev: 'data', cb: (b: Buffer) => void): unknown;
  removeListener(ev: 'error' | 'end' | 'close', cb: () => void): unknown;
  destroy(): unknown;
}
export type Connector = (signal?: AbortSignal) => Promise<CyncSocket>;

const ignoreLateSocketError = () => {};

const normalizePin = (pin: string) => pin.replace(/:/g, '').toLowerCase();

/** Does the peer certificate match one of the pins (certificate or public-key SHA-256)? */
export function matchesPin(cert: { raw?: Buffer; pubkey?: Buffer } | undefined, pins: readonly string[]): boolean {
  if (!cert?.raw) return false;
  const seen = [createHash('sha256').update(cert.raw).digest('hex')];
  if (cert.pubkey) seen.push(createHash('sha256').update(cert.pubkey).digest('hex'));
  const wanted = new Set(pins.map(normalizePin));
  return seen.some((h) => wanted.has(h));
}

/**
 * Open TLS to the Cync endpoint and trust it only if its certificate matches a pin. The server's
 * certificate names another host and has expired (see `CYNC_TLS_PINS`), so the CA and hostname checks
 * are replaced by the pin, which is checked before the socket is handed back and so before any packet.
 */
export function connectTls(pins: readonly string[] = CYNC_TLS_PINS, signal?: AbortSignal): Promise<CyncSocket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const socket = tls.connect({
      host: CYNC_HOST, port: CYNC_TLS_PORT, servername: CYNC_HOST,
      // The pin is the identity check; Node's chain and hostname checks would reject the real server.
      rejectUnauthorized: false, minVersion: 'TLSv1.2',
    });
    let finished = false;

    function finish(error?: Error) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      socket.on('error', ignoreLateSocketError);
      socket.removeListener('error', finish);
      socket.removeListener('close', onClose);
      socket.removeListener('secureConnect', onSecure);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve(socket);
      }
    }

    const deadline = setTimeout(() => finish(new Error('TLS handshake timed out')), 8_000);
    const onClose = () => finish(new Error('Socket closed during the TLS handshake'));
    const onAbort = () => finish(new Error('Cync connection cancelled'));
    signal?.addEventListener('abort', onAbort, { once: true });
    const onSecure = () => {
      if (!matchesPin(socket.getPeerCertificate(), pins)) finish(new Error('The Cync server certificate does not match a pinned fingerprint.'));
      else finish();
    };
    socket.on('error', finish);
    socket.once('close', onClose);
    socket.once('secureConnect', onSecure);
  });
}

export interface CyncSession {
  /** Send a command through the first controller that acknowledges it. */
  command(build: (controller: number, seq: number) => Buffer, beforeSend?: () => Promise<void>): Promise<number | null>;
  /** Ask for a state report and collect it for `ms`. Only the room's bulbs are returned. */
  readStates(ms: number): Promise<BulbState[]>;
  close(): void;
}

type Cancel = () => void;
type Schedule = (task: () => void, ms: number) => Cancel;
const realSchedule: Schedule = (task, ms) => {
  const timer = setTimeout(task, ms);
  return () => clearTimeout(timer);
};

export interface SessionOptions {
  connect?: Connector;
  ackTimeoutMs?: number;
  loginTimeoutMs?: number;
  partialFrameTimeoutMs?: number;
  schedule?: Schedule;
  signal?: AbortSignal;
}

interface Waiter<T> {
  succeed(value: T): void;
  fail(error: CyncError): void;
}

export async function openCyncSession(secret: CyncSecret, opts: SessionOptions = {}): Promise<CyncSession> {
  const { room } = secret;
  const schedule = opts.schedule ?? realSchedule;
  const roomMesh = new Set(room.bulbs.map(b => b.meshIndex));
  let socket: CyncSocket;
  try {
    socket = await (opts.connect ?? ((signal?: AbortSignal) => connectTls(secret.tlsPins ?? CYNC_TLS_PINS, signal)))(opts.signal);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new CyncError('connect', `Could not establish verified Cync TLS to ${CYNC_HOST}: ${cause}`);
  }

  const decoder = new CyncFrameDecoder();
  const waiters = new Set<(error: CyncError) => void>();
  const acks = new Map<number, Waiter<boolean>>();
  const reads = new Set<Map<number, BulbState>>();
  let login: Waiter<void> | undefined;
  let cancelPartial: Cancel | undefined;
  let terminal: CyncError | undefined;

  function stopPartialDeadline() {
    cancelPartial?.();
    cancelPartial = undefined;
  }

  function terminate(error: CyncError) {
    if (terminal) return;
    terminal = error;
    opts.signal?.removeEventListener('abort', onAbort);
    stopPartialDeadline();
    decoder.reset();
    socket.removeListener('data', onData);
    socket.removeListener('end', onDisconnect);
    socket.removeListener('error', ignoreLateSocketError);
    socket.on('error', ignoreLateSocketError);
    socket.removeListener('error', onDisconnect);
    socket.removeListener('close', onDisconnect);
    for (const fail of waiters) fail(error);
    socket.destroy();
  }

  function onDisconnect() {
    terminate(new CyncError('transport', 'The Cync connection closed.'));
  }

  function onAbort() {
    terminate(new CyncError('closed', 'The Cync session is cancelled.'));
  }

  function requireOpen() {
    if (terminal) throw terminal;
  }

  function write(packet: Buffer) {
    requireOpen();
    try {
      socket.write(packet);
    } catch {
      terminate(new CyncError('transport', 'Could not write to the Cync connection.'));
    }
  }

  function receive(frame: Frame): boolean {
    stopPartialDeadline();
    if (login) {
      if (frame.type === FRAME.loginOk) login.succeed();
      else terminate(new CyncError('login', 'Cync rejected the session — a parent needs to rerun scripts/cync/login.mjs.'));
      return !terminal;
    }

    const seq = ackSeq(frame);
    if (seq !== null) acks.get(seq)?.succeed(true);
    for (const state of parseBulbStates(frame)) {
      if (roomMesh.has(state.meshIndex)) for (const read of reads) read.set(state.meshIndex, state);
    }
    if (frame.type === FRAME.command && frame.payload.length >= 6) write(statusAckPacket(frame.payload));
    return !terminal;
  }

  function onData(chunk: Buffer) {
    if (terminal) return;
    try {
      decoder.push(chunk, receive);
      if (!terminal && decoder.partial && !cancelPartial) {
        cancelPartial = schedule(() =>
          terminate(new CyncError('protocol', 'Cync did not finish sending a frame before the deadline.')),
        opts.partialFrameTimeoutMs ?? 3_000);
      }
    } catch (error) {
      const reason = error instanceof CyncFrameError ? error.message : 'Could not decode a Cync frame.';
      terminate(new CyncError('protocol', reason));
    }
  }

  function wait<T>(
    timeoutMs: number,
    timeout: () => void,
    register: (waiter: Waiter<T>) => Cancel,
    send: () => void,
  ): Promise<T> {
    requireOpen();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        if (!waiters.delete(fail)) return false;
        cancelTimer();
        unregister();
        return true;
      };
      const fail = (error: CyncError) => { if (cleanup()) reject(error); };
      const succeed = (value: T) => { if (cleanup()) resolve(value); };
      const unregister = register({ succeed, fail });
      const cancelTimer = schedule(timeout, timeoutMs);
      waiters.add(fail);
      try {
        send();
      } catch {
        terminate(new CyncError('transport', 'Could not write to the Cync connection.'));
      }
    });
  }

  socket.on('error', onDisconnect);
  socket.on('end', onDisconnect);
  socket.on('close', onDisconnect);
  socket.on('data', onData);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  if (opts.signal?.aborted) onAbort();
  if (socket.destroyed) onDisconnect();
  requireOpen();

  await wait<void>(
    opts.loginTimeoutMs ?? 8_000,
    () => terminate(new CyncError('login', 'Cync did not acknowledge login before the deadline.')),
    waiter => {
      login = waiter;
      return () => { login = undefined; };
    },
    () => write(loginPacket(secret.user_id, secret.authorize)),
  );

  let seq = 1 + Math.floor(Math.random() * 1000);
  const nextSeq = () => {
    do { seq = seq >= 0xffff ? 1 : seq + 1; } while (acks.has(seq));
    return seq;
  };

  return {
    async command(build, beforeSend) {
      requireOpen();
      for (const controller of room.controllers) {
        requireOpen();
        if (beforeSend) {
          await beforeSend();
          requireOpen();
        }
        const s = nextSeq();
        const packet = build(controller, s);
        let waiting: Waiter<boolean>;
        if (await wait<boolean>(
          opts.ackTimeoutMs ?? 1500,
          () => waiting.succeed(false),
          waiter => {
            waiting = waiter;
            acks.set(s, waiter);
            return () => { acks.delete(s); };
          },
          () => write(packet),
        )) return controller;
      }
      return null;
    },
    async readStates(ms) {
      const states = new Map<number, BulbState>();
      let waiting: Waiter<BulbState[]>;
      try {
        return await wait<BulbState[]>(
          ms,
          () => waiting.succeed([...states.values()]),
          waiter => {
            waiting = waiter;
            reads.add(states);
            return () => { reads.delete(states); };
          },
          () => write(stateRequestPacket(room.controllers[0], nextSeq())),
        );
      } catch (error) {
        // GE often closes the socket right after acknowledging a command. The command already landed,
        // so a closed transport ends the read with whatever the bulbs reported (none = unconfirmed).
        if (error instanceof CyncError && error.reason === 'transport') return [...states.values()];
        throw error;
      }
    },
    close() {
      terminate(new CyncError('closed', 'The Cync session is closed.'));
    },
  };
}
