import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
const invoker = 'exchange@demo-exchange.iam.gserviceaccount.com';

beforeEach(() => vi.resetModules());
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('client reports have no entry until the Exchange identity is named, and then only that identity may call it', async () => {
  vi.stubEnv('PM_EXCHANGE_INVOKER', '');
  expect((await import('../src/index')).pmAnalytics).toBeUndefined();
  vi.resetModules();
  vi.stubEnv('PM_EXCHANGE_INVOKER', invoker);
  const { pmAnalytics } = await import('../src/index');
  expect((pmAnalytics as any).__endpoint.httpsTrigger.invoker).toEqual([invoker]);
});

it('the work reader binds no model credentials', async () => {
  vi.stubEnv('PM_EXCHANGE_INVOKER', invoker);
  const { pmAnalytics } = await import('../src/index');
  expect((pmAnalytics as any).__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
});

it('Python requests are off until an Exchange address is set', async () => {
  vi.stubEnv('PM_PYTHON_EXCHANGE_URL', ' ');
  vi.stubGlobal('fetch', vi.fn());
  const { requestPython } = await import('../src/exchange/python');
  await expect(requestPython('report', {})).rejects.toThrow('Python requests are off');
  expect(fetch).not.toHaveBeenCalled();
});

it('a Python request carries PM\'s own key and only the script name and inputs', async () => {
  vi.stubEnv('PM_PYTHON_EXCHANGE_URL', 'https://exchange.example.test');
  vi.stubEnv('SWARM_API_KEY', 'pm-key');
  const requestId = '11111111-1111-4111-8111-111111111111';
  const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ status: 'done', reply: { requestId, result: { total: 2 } } }));
  vi.stubGlobal('fetch', post);
  const { requestPython } = await import('../src/exchange/python');
  await expect(requestPython('report', { items: [1, 1] }, requestId)).resolves.toEqual({ total: 2 });
  const [url, init] = post.mock.calls[0];
  expect(url).toBe('https://exchange.example.test/postCommand');
  expect(init.headers).toMatchObject({ 'x-swarm-agent': 'rupert-pm', 'x-swarm-api-key': 'pm-key' });
  expect(JSON.parse(String(init.body)).payload).toEqual({ requestId, scriptId: 'report', inputs: { items: [1, 1] } });
});
