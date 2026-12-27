import { describe, it, expect, beforeEach } from 'vitest';
import { acceptedWebhookSecrets, exchangeApiKey, forgetCachedSecrets, KEY_SECRET, rotateExchangeKey, WEBHOOK_SECRET, type SecretStore } from '../src/exchange/key';

/** An in-memory Secret Manager: versions per secret, newest last; disabled ones are skipped. */
function fakeStore(init: Record<string, string[]>) {
  const v: Record<string, { name: string; value: string; on: boolean }[]> = {};
  for (const [s, vals] of Object.entries(init)) v[s] = vals.map((value, i) => ({ name: `${s}/versions/${i + 1}`, value, on: true }));
  const store: SecretStore = {
    latest: async (s, n) => (v[s] ?? []).filter((x) => x.on).reverse().slice(0, n).map((x) => x.value),
    add: async (s, value) => { const list = (v[s] ??= []); const name = `${s}/versions/${list.length + 1}`; list.push({ name, value, on: true }); return name; },
    disable: async (name) => { for (const list of Object.values(v)) for (const x of list) if (x.name === name) x.on = false; },
  };
  return { store, v };
}

/** The exchange's rotate/confirm, as Otto sees them. */
function fakeExchange(opts: { confirmFails?: number } = {}) {
  const calls: { url: string; key: string }[] = [];
  let confirmFails = opts.confirmFails ?? 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)['x-swarm-api-key']!;
    calls.push({ url, key });
    if (url.endsWith('/rotateKey')) return new Response(JSON.stringify({ ok: true, agentId: 'rupert-otto', apiKey: 'NEW-KEY', webhookSecret: 'NEW-HOOK' }));
    if (confirmFails-- > 0) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ ok: true, agentId: 'rupert-otto', previousValidUntil: '2026-11-16T00:00:00Z' }));
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

beforeEach(() => forgetCachedSecrets());

describe("Otto's exchange key rotation", () => {
  it('rotates with the current key, stores the new key and webhook secret, confirms with the new key', async () => {
    const { store, v } = fakeStore({ [KEY_SECRET]: ['k0', 'OLD-KEY'], [WEBHOOK_SECRET]: ['h0', 'OLD-HOOK'] });
    const ex = fakeExchange();
    await rotateExchangeKey({ store, fetchFn: ex.fetchFn });
    expect(ex.calls.map((c) => `${c.url.split('/').pop()}:${c.key}`)).toEqual(['rotateKey:OLD-KEY', 'confirmKey:NEW-KEY']);
    expect(await exchangeApiKey(store)).toBe('NEW-KEY');
    expect(v[KEY_SECRET]!.filter((x) => x.on).map((x) => x.value)).toEqual(['k0', 'OLD-KEY', 'NEW-KEY']);   // a function deployed long ago is still bound to k0
    expect(v[WEBHOOK_SECRET]!.filter((x) => x.on).map((x) => x.value)).toEqual(['h0', 'OLD-HOOK', 'NEW-HOOK']);
  });

  it('a confirm that keeps failing puts the old values back on top: Otto never runs on an unconfirmed key, and can still deploy', async () => {
    const { store, v } = fakeStore({ [KEY_SECRET]: ['OLD-KEY'], [WEBHOOK_SECRET]: ['OLD-HOOK'] });
    const ex = fakeExchange({ confirmFails: 99 });
    await expect(rotateExchangeKey({ store, fetchFn: ex.fetchFn })).rejects.toThrow(/old values were put back/);
    expect(await exchangeApiKey(store)).toBe('OLD-KEY');
    expect(await acceptedWebhookSecrets('OLD-HOOK', store)).toEqual(['OLD-HOOK', 'OLD-HOOK']);
    // A deploy binds the newest version, enabled or not, so that one has to be the old value, enabled.
    expect(v[KEY_SECRET]!.at(-1)).toMatchObject({ value: 'OLD-KEY', on: true });
    expect(v[WEBHOOK_SECRET]!.at(-1)).toMatchObject({ value: 'OLD-HOOK', on: true });
  });

  it('a confirm that fails once is retried, and succeeds', async () => {
    const { store } = fakeStore({ [KEY_SECRET]: ['OLD-KEY'], [WEBHOOK_SECRET]: ['OLD-HOOK'] });
    await rotateExchangeKey({ store, fetchFn: fakeExchange({ confirmFails: 1 }).fetchFn });
    expect(await exchangeApiKey(store)).toBe('NEW-KEY');
  });

  it("during a rotation Otto's webhook accepts the newest and the previous secret, nothing older", async () => {
    const { store } = fakeStore({ [WEBHOOK_SECRET]: ['ANCIENT', 'OLD-HOOK', 'NEW-HOOK'] });
    const accepted = await acceptedWebhookSecrets('NEW-HOOK', store);
    expect(accepted).toEqual(['NEW-HOOK', 'OLD-HOOK']);
    expect(accepted).not.toContain('ANCIENT');
  });

  it('an unknown webhook header gets one fresh read, then is refused (rate-limited)', async () => {
    const { store } = fakeStore({ [WEBHOOK_SECRET]: ['OLD-HOOK'] });
    expect(await acceptedWebhookSecrets('OLD-HOOK', store)).toEqual(['OLD-HOOK']); // cached
    await store.add(WEBHOOK_SECRET, 'NEW-HOOK');
    expect(await acceptedWebhookSecrets('NEW-HOOK', store)).toContain('NEW-HOOK'); // the mismatch forced a fresh read
    await store.add(WEBHOOK_SECRET, 'NEWER');
    expect(await acceptedWebhookSecrets('NEWER', store)).not.toContain('NEWER'); // within the refresh window: no second read
  });

  it('outside a deployed function the bound value is used (tests and scripts never call Secret Manager)', async () => {
    process.env[KEY_SECRET] = 'BOUND';
    try { expect(await exchangeApiKey()).toBe('BOUND'); } finally { delete process.env[KEY_SECRET]; }
  });
});
