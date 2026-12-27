import { describe, expect, it, vi } from 'vitest';
import type { TopicEnvelope } from '../src/contracts/home-data-v1';
import { postCommand } from '../src/exchange/client';
import { rotateExchangeKey, type SecretStore } from '../src/exchange/key';
import { components, HOUSE_QUIET_MS, statusSummary } from '../src/exchange/status';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const opts = (fetchFn: unknown) => ({ fetchFn: fetchFn as typeof fetch, retryDelayMs: 1, apiKey: async () => 'key' });

describe('postCommand', () => {
  it('sends our key and run mode', async () => {
    const f = vi.fn(async (_u: string, _i: RequestInit) => json({ commandId: 'c1', status: 'accepted' }));
    expect(await postCommand('AGENT_STATUS_SUMMARY', 'k1', { a: 1 }, opts(f))).toMatchObject({ commandId: 'c1' });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toMatch(/exchange\.example\.invalid\/postCommand$/);
    expect(init.headers).toMatchObject({ 'x-swarm-api-key': 'key', 'x-rupert-run-mode': 'production' });
    expect(JSON.parse(init.body as string)).toEqual({ type: 'AGENT_STATUS_SUMMARY', idempotencyKey: 'k1', payload: { a: 1 } });
  });

  it('tries an unanswered or failing exchange once more, and a refusal never', async () => {
    const flaky = vi.fn().mockRejectedValueOnce(new Error('reset')).mockResolvedValue(json({ commandId: 'c', status: 'accepted' }));
    await postCommand('T', 'k', {}, opts(flaky));
    expect(flaky).toHaveBeenCalledTimes(2);
    const refused = vi.fn(async () => json({ error: 'no' }, 403));
    await expect(postCommand('T', 'k', {}, opts(refused))).rejects.toThrow('HTTP 403');
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('treats a dead command as a failure, though the exchange answers 200', async () => {
    await expect(postCommand('T', 'k', {}, opts(async () => json({ commandId: 'c', status: 'dead', error: 'HTTP 400' })))).rejects.toThrow(/not delivered \(HTTP 400\)/);
  });
});

describe('health', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const weather = { topic: 'weather', version: 1, publisher: 'rupert-home', revision: 3, fetchedAt: '2026-12-10T11:50:00Z', ttlSeconds: 3600, status: 'unavailable', reason: 'source-error', data: null } as TopicEnvelope;
  const good = { ...weather, status: 'ok', reason: undefined } as unknown as TopicEnvelope;
  const lens = { ok: true, detail: 'contract v1' };
  const colours = (r: Parameters<typeof components>[0]) => components(r, now).map((c) => `${c.id}:${c.status}`);

  it('is the worst of what it measured', () => {
    expect(colours({ weather: good, houseContactMs: now - 60_000, lens })).toEqual(['weather:green', 'house:green', 'lens:green']);
    expect(colours({ houseContactMs: null, lens })).toEqual(['weather:yellow', 'house:yellow', 'lens:green']);
    expect(colours({ weather, houseContactMs: now - HOUSE_QUIET_MS - 1, lens: { ok: false, detail: 'x' } })).toEqual(['weather:red', 'house:red', 'lens:red']);
    expect(colours({ weather: { ...good, ttlSeconds: 60 } as TopicEnvelope, houseContactMs: now, lens })[0]).toBe('weather:red');
    // Called directly there is no lens, and the row says so.
    expect(colours({ houseContactMs: null, lens: { ok: true, detail: 'x', direct: true } })[2]).toBe('claude:green');
    expect(colours({ houseContactMs: null, lens: { ok: false, detail: 'x', direct: true } })[2]).toBe('claude:red');
  });

  it('reports as rupert_home, with a reason whenever it is not green', () => {
    const s = statusSummary(components({ weather, houseContactMs: now, lens }, now), 7, now);
    expect(s).toMatchObject({ sourceAgent: 'rupert_home', sequenceNumber: 7, health: 'red', periodStart: '2026-12-10T11:45:00.000Z' });
    expect(s.healthReason).toContain('source-error');
    expect(statusSummary(components({ weather: good, houseContactMs: now, lens }, now), 8, now).healthReason).toBeUndefined();
  });
});

describe('key rotation', () => {
  const store = () => {
    const log: string[] = [];
    const s: SecretStore = {
      latest: async () => ['old'], add: async (secret, v) => { log.push(`add ${secret} ${v}`); return `${secret}/2`; },
      disable: async (v) => { log.push(`disable ${v}`); },
    };
    return { s, log };
  };
  const exchange = (confirm: number) => vi.fn(async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)['x-swarm-api-key'];
    if (url.endsWith('/rotateKey')) { expect(key).toBe('old'); return json({ agentId: 'rupert-home', apiKey: 'new', webhookSecret: null }); }
    expect(key).toBe('new');
    return json({ agentId: 'rupert-home' }, confirm);
  });

  it('stores the new key before confirming it, and disables nothing', async () => {
    const { s, log } = store();
    await rotateExchangeKey({ store: s, fetchFn: exchange(200) as never });
    expect(log).toEqual(['add SWARM_API_KEY new']);
  });

  it('puts the old key back on top when the exchange never confirms: a deploy binds the newest version, enabled or not', async () => {
    const { s, log } = store();
    await expect(rotateExchangeKey({ store: s, fetchFn: exchange(500) as never })).rejects.toThrow(/confirmKey failed/);
    expect(log).toEqual(['add SWARM_API_KEY new', 'add SWARM_API_KEY old', 'disable SWARM_API_KEY/2']);
  });
});
