import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readPublishedLensContract } from '../src/swarm/lens-call';

const origin = 'https://lens.example.invalid';
const path = '/aperture/contract?agentId=rupert-swarm';
const versionId = 'lens:fixture-v1';
const contract = { agentId: 'rupert-swarm', surfaces: [], routings: [] };
const active = { agentId: 'rupert-swarm', versionId };
const fetchMock = vi.fn();
const json = (value: unknown) => new Response(JSON.stringify(value));
const snapshot = (registered: Record<string, unknown> = contract, version = versionId) =>
  json({ snapshot: { versionId: version, surfaceContract: registered } });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', 'fixture-otto-token');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('reads the active version, its encoded immutable snapshot and the active version again under Otto’s token', async () => {
  fetchMock.mockResolvedValueOnce(json(active)).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(json(active));
  await expect(readPublishedLensContract()).resolves.toEqual({ versionId, contract });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    origin + path, origin + '/lens/snapshots/lens%3Afixture-v1', origin + path,
  ]);
  const options = { headers: {
    Authorization: 'Bearer fixture-otto-token', 'x-holonograph-run-mode': 'production', 'Cache-Control': 'no-cache, no-store',
  }, cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) };
  for (const [, request] of fetchMock.mock.calls) expect(request).toEqual(options);
  expect(new Set(fetchMock.mock.calls.map(([, request]) => request.signal)).size).toBe(1);
});

it('does not connect if the token is missing', async () => {
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', ' ');
  await expect(readPublishedLensContract()).rejects.toThrow('not bound');
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([null, {}, { ...active, agentId: 'wrong-agent' }, { ...active, versionId: '../other' }])(
  'does not request a snapshot when the active version is invalid (%j)',
  async value => {
    fetchMock.mockResolvedValueOnce(json(value));
    await expect(readPublishedLensContract()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledOnce();
  },
);

it('rejects non-success status, malformed JSON, and an over-limit declared body', async () => {
  for (const response of [
    new Response('unavailable', { status: 503 }),
    new Response('broken JSON'),
    new Response('small body', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }),
  ]) {
    fetchMock.mockResolvedValueOnce(response);
    await expect(readPublishedLensContract()).rejects.toThrow();
  }
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('aborts an oversized streamed body despite missing Content-Length', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(8 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
    },
    cancel,
  });
  fetchMock.mockResolvedValueOnce(new Response(body));
  await expect(readPublishedLensContract()).rejects.toThrow('byte limit');
  expect(cancel).toHaveBeenCalledOnce();
});

it('shares one deadline across requests and fails closed on an aborted snapshot read', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  fetchMock.mockResolvedValueOnce(json(active)).mockImplementationOnce(async (_url, { signal }) => {
    expect(signal).toBe(controller.signal);
    controller.abort(new Error('test deadline'));
    signal.throwIfAborted();
  });
  await expect(readPublishedLensContract()).rejects.toThrow('test deadline');
  expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('rejects a mismatched snapshot or missing routing information', async () => {
  for (const response of [
    snapshot(contract, 'unexpected'), snapshot({ ...contract, routings: null }),
    json({ snapshot: { versionId, composition: { surfaceContract: contract } } }),
  ]) {
    fetchMock.mockResolvedValueOnce(json(active)).mockResolvedValueOnce(response);
    await expect(readPublishedLensContract()).rejects.toThrow('snapshot differs');
  }
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

it('rejects if the registered version changes during verification', async () => {
  fetchMock.mockResolvedValueOnce(json(active)).mockResolvedValueOnce(snapshot())
    .mockResolvedValueOnce(json({ ...active, versionId: 'different' }));
  await expect(readPublishedLensContract()).rejects.toThrow('changed during verification');
});
