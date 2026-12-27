import { expect, test, vi } from 'vitest';
import { lifeProvider, noThinkingFor } from '../src/platform/providers';
import { DIRECT_TIMEOUT_MS, probeAnthropic } from '../src/platform/model-policy';

test('thinking is opt-in per model', () => {
  for (const m of ['sonnet-5-6', 'opus-5-6', 'opus-5-5', 'sonnet-5-7', 'haiku-5-6'])
    expect(noThinkingFor('claude-' + m)).toEqual({});
  expect(noThinkingFor('claude-sonnet-5-5').thinking?.type).toBe('between_tools');
  expect(noThinkingFor('claude-haiku-5-5').thinking?.type).toBe('disabled');
});
for (const type of ['tool', 'any'] as const)
  for (const model of [
    'claude-sonnet-5-5',
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-opus-5-5',
    'claude-sonnet-5-7',
  ]) {
    test(model + ' direct ' + type + ' preserves the required tool and repairs once', async () => {
      const calls: any[] = [];
      const run = lifeProvider({ kind: 'direct', key: 'fixture' }, async (_, init) => {
        const body = JSON.parse(String(init?.body));
        if (model.endsWith('5-7') && !calls.length && body.tool_choice.type !== 'auto')
          return new Response('tool_choice not supported', { status: 400 });
        calls.push(body);
        return Response.json({
          model,
          usage: {},
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', name: 'answer', input: calls.length === 1 ? {} : { ok: true } }],
        });
      });
      await run('brain.fast-v1', {
        model,
        system: 'test',
        user: 'test',
        intent: 'test',
        correlationId: 'test',
        maxTokens: 256,
        tools: [{ name: 'answer', input_schema: { type: 'object', required: ['ok'] } }],
        toolChoice: type === 'any' ? { type } : { type, name: 'answer' },
      });
      expect(calls).toHaveLength(2);
      expect(calls[0].tool_choice.type).toBe('auto');
      expect(calls[0].system).toContain('answer');
      expect(calls.map((call) => call.max_tokens)).toEqual([256, 256]);
      expect(calls[1].messages).toHaveLength(3);
    });
  }

for (const maxTokens of [undefined, 512, 768, 1024, 2048, 3000, 8000]) {
  test('ordinary direct call preserves the configured output budget ' + maxTokens, async () => {
    const calls: any[] = [];
    const model = 'claude-sonnet-5-6';
    const run = lifeProvider({ kind: 'direct', key: 'fixture' }, async (_, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({
        model,
        usage: {},
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
      });
    });
    await run('life.chat-response-v1', {
      model,
      system: 'original',
      user: 'test',
      intent: 'test',
      correlationId: 'test',
      maxTokens,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toBe('original');
    expect(calls[0].max_tokens).toBe(maxTokens);
    expect(calls[0]).not.toHaveProperty('tool_choice');
    expect(calls[0]).not.toHaveProperty('thinking');
  });
}

const ask = { system: 's', user: 'u', intent: 'test', correlationId: 'test', maxTokens: 256 };
const answer = (content: unknown[] = [{ type: 'text', text: 'ok' }]) =>
  Response.json({ model: 'fixture', usage: {}, content, stop_reason: 'end_turn' });

test('a direct call waits as long as a mediated one, unless the caller sets its own time', async () => {
  const waits: number[] = [];
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (waits.push(ms), new AbortController().signal));
  const run = lifeProvider({ kind: 'direct', key: 'fixture' }, async () => answer());
  await run('life.chat-response-v1', { ...ask, model: 'claude-sonnet-5-5' });
  await run('life.insight-miner-v1', { ...ask, model: 'claude-sonnet-5-5', timeoutMs: 240000 });
  timeout.mockRestore();
  expect(waits).toEqual([DIRECT_TIMEOUT_MS, 240000]);
  expect(DIRECT_TIMEOUT_MS).toBe(300000);
});

test('a direct call sends the thinking setting and returns no thinking blocks', async () => {
  const bodies: any[] = [];
  const run = lifeProvider({ kind: 'direct', key: 'fixture' }, async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return answer([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'ok' }]);
  });
  const reply = await run('life.chat-response-v1', { ...ask, model: 'claude-sonnet-5-5' });
  await run('life.chat-response-v1', { ...ask, model: 'claude-haiku-5-5' });
  expect(bodies.map((b) => b.thinking)).toEqual([{ type: 'between_tools' }, { type: 'disabled' }]);
  expect(reply.content).toEqual([{ type: 'text', text: 'ok' }]);
});

test('a busy Anthropic is tried twice more, a refusal is not, and the reason comes through', async () => {
  vi.useFakeTimers();
  const busy = () => Response.json({ error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 });
  const runWith = async (replies: (() => Response)[]) => {
    let calls = 0;
    const run = lifeProvider({ kind: 'direct', key: 'fixture' }, async () => replies[calls++]!());
    const result = run('life.chat-response-v1', { ...ask, model: 'claude-sonnet-5-5' }).then(() => 'ok', (e) => e);
    await vi.runAllTimersAsync();
    return { calls, result: await result };
  };
  expect(await runWith([busy, () => { throw new TypeError('fetch failed'); }, answer])).toEqual({ calls: 3, result: 'ok' });
  const down = await runWith([busy, busy, busy]);
  expect(down.calls).toBe(3);
  expect(down.result).toMatchObject({ status: 529, message: 'Anthropic failed: 529 overloaded_error: Overloaded' });
  const refused = await runWith([() => Response.json({ error: { type: 'invalid_request_error', message: 'bad' } }, { status: 400 })]);
  expect([refused.calls, refused.result.status]).toEqual([1, 400]);
  const slow = await runWith([() => { throw new DOMException('timed out', 'TimeoutError'); }]);
  expect([slow.calls, slow.result.name]).toEqual([1, 'TimeoutError']);
  vi.useRealTimers();
});

test('the connection check reports what Anthropic said', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  expect(await probeAnthropic()).toEqual({ ok: false, error: 'ANTHROPIC_API_KEY unset' });
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture');
  expect(await probeAnthropic(1000, async () => Response.json({ data: [] }))).toEqual({ ok: true, error: null });
  expect((await probeAnthropic(1000, async () => { throw new TypeError('fetch failed'); })).error).toBe('fetch failed');
  vi.unstubAllEnvs();
});
