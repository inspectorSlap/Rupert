/** Otto without a lens: his two kinds of call go straight to Anthropic on the installation's own key. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const enqueued = vi.hoisted(() => vi.fn());
vi.mock('../src/judges/queue', async (load) => ({ ...(await load<object>()), enqueueJudgeJob: enqueued }));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('RUPERT_OTTO_MODEL', 'direct');
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-key');
  vi.stubEnv('HOLONOGRAPH_AGENT_TOKEN', '');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const answer = (name: string, input: unknown) => Response.json({
  model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 },
  content: [{ type: 'tool_use', id: 't', name, input }],
});

it('names the Anthropic key as the one credential to bind', async () => {
  expect((await import('../src/lib/runtime')).SECRETS.lens).toBe('ANTHROPIC_API_KEY');
});

it('checks a riddle guess without a lens', async () => {
  fetchMock.mockResolvedValueOnce(answer('check_riddle_answer', { verdict: 'correct', reason: 'the same thing' }));
  const { checkRiddleAnswer } = await import('../src/swarm/riddle-check');
  const r = await checkRiddleAnswer({ text: 'What has ribs?', answers: ['umbrella'] }, 'a brolly');
  expect(r).toMatchObject({ verdict: 'correct' });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('https://api.anthropic.com/v1/messages');
  expect(init.headers).toMatchObject({ 'x-api-key': 'fixture-key' });
});

it('sends the picture itself, returns no event, and owes no judge', async () => {
  fetchMock.mockResolvedValueOnce(answer('compose_skin', { safe: true }));
  const { lensCall } = await import('../src/swarm/lens-call');
  const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/webp', data: 'AAAA' } };
  const r = await lensCall('otto.skin-compose-v1', {
    intent: 'otto-skin', model: 'claude-sonnet-5-5', maxTokens: 512, system: 'SYS', messages: [{ role: 'user', content: [image, { type: 'text', text: 'go' }] }],
    tools: [{ name: 'compose_skin', input_schema: { type: 'object', properties: { safe: { type: 'boolean' } }, required: ['safe'] } }],
    toolChoice: { type: 'tool', name: 'compose_skin' },
  });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content[0]).toEqual(image);
  expect(r.eventId).toBeUndefined();
  expect(enqueued).not.toHaveBeenCalled();
});

it('reports its own health from Anthropic', async () => {
  fetchMock.mockResolvedValue(Response.json({ data: [] }));
  const { probeLens } = await import('../src/swarm/lens-call');
  expect(await probeLens()).toEqual({ ok: true, detail: 'called directly, and answers', direct: true });
  fetchMock.mockResolvedValue(new Response('{}', { status: 401 }));
  expect((await probeLens()).ok).toBe(false);
});
