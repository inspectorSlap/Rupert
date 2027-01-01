// A key GitHub refuses leaves that account's work out while the poll still works, so nobody hears of it (it went unseen for
// eight weeks). Only a dead key may page: a hiccup, a rate limit and GitHub being down never do.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const store: Record<string, any> = {};
vi.mock('../src/firestore/admin', () => ({ admin: {}, db: { collection: (c: string) => ({
  doc: (id: string) => ({ set: async (v: any) => { store[`${c}/${id}`] = v; } }),
  get: async () => ({ docs: Object.entries(store).filter(([k]) => k.startsWith(`${c}/`)).map(([k, v]) => ({ id: k.split('/')[1], get: (f: string) => v[f] })) }),
}) } }));
vi.mock('../src/profile/settings', async (orig) => {
  const { settings } = await orig<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, githubAccounts: [{ user: 'account1', secret: 'KEY_ONE' }, { user: 'account2', secret: 'KEY_TWO' }], githubAuthors: { KEY_ONE: ['account1'], KEY_TWO: ['account2'] } } };
});
import { GitHubAdapter } from '../src/environment/adapters/github';
import { recordPoll } from '../src/ingest/environment-poll';
import { SignalReader } from '../src/signals/reader';
import { feedComponent } from '../src/swarm/health-components';

/** One poll, through what is kept of it, to the GitHub part of Life's health. `answer`: what GitHub says to a key. */
async function health(answer: (key: string, url: string) => number) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, o: any) => {
    const status = answer(o.headers.Authorization.replace('Bearer ', ''), url);
    return { ok: status === 200, status, json: async () => (url.includes('/search/') ? { items: [] } : []) };
  }));
  const adapter = new GitHubAdapter(), polled = adapter.fetch();
  await vi.runAllTimersAsync();
  await polled;
  await recordPoll('github', 'ok', 1, undefined, 60, adapter.refused);
  return feedComponent((await SignalReader.feedHealth())[0], Date.now());
}

describe('a key GitHub refuses', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubEnv('KEY_ONE', 'one'); vi.stubEnv('KEY_TWO', 'two'); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('turns the feed red and names the account, and only that one', async () => {
    const c = await health(key => (key === 'two' ? 401 : 200));
    expect(c).toMatchObject({ id: 'feed:github', status: 'red' });
    expect(c.detail).toContain('account2');
    expect(c.detail).not.toContain('account1');
  });
  it('is green again on the first poll with a working key', async () => {
    await health(() => 401);
    expect((await health(() => 200)).status).toBe('green');
  });
  it('is not one refusal among good answers', async () => {
    expect((await health((key, url) => (key === 'two' && url.includes('/user/repos') ? 401 : 200))).status).toBe('green');
  });
  it('is not a rate limit, or GitHub being down', async () => {
    expect((await health(() => 403)).status).not.toBe('red');
    expect((await health(() => 502)).status).not.toBe('red');
  });
});
