const test = require('node:test');
const assert = require('node:assert/strict');
const { lifeProvider } = require('../lib/platform/providers');

const QUERY = 'QUERY-MARKER', PAGE = 'PAGE-MARKER';
const tools = [{ name: 'run_inline_python', input_schema: {} }, { name: 'save_report', input_schema: {} }];

async function eventFor(name, input, transient) {
  const events = [];
  const run = lifeProvider({ kind: 'lens', endpoint: 'https://lens.example.invalid', token: 'fixture', version: 'v1', capture: true }, async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/lens/events')) {
      events.push(body);
      return Response.json({ eventId: body.eventId }, { status: 201 });
    }
    // The lens returns each tool call with its input on the record, and the client reports it back.
    const light = { tokens: { input: 1, output: 1 }, rawResponse: JSON.stringify(input), toolCalls: [{ toolUseId: 'a', toolName: name, input }] };
    return Response.json({
      record: {
        callId: '7b0b2f0e-4b57-4bb4-9a53-0b1d6a1f0c11', correlationId: body.correlationId, surfaceId: body.surfaceId, occurredAt: new Date().toISOString(),
        lightSourceId: body.lightSourceIdOverride, runMode: 'production', light, effectiveInjectionRequest: {}, ok: true,
        injection: { skillsApplied: [], lessonsApplied: [], composedTextLength: 0, cacheHintApplied: false },
      },
      result: { ok: true, stopReason: 'tool_use', servedModel: 'fixture', content: [{ kind: 'tool_use', toolName: name, toolUseId: 'a', input }], latencyMs: 1, ...light },
    });
  });
  const reply = await run('life.chat-response-v1', {
    intent: 'life-chat', model: 'claude-sonnet-5-5', pinModel: true, system: 'test', user: 'test', correlationId: 'test', maxTokens: 256, tools, transient,
  });
  assert.deepEqual(reply.content[0].input, input);
  assert.equal(events.length, 1);
  return JSON.stringify(events[0]);
}

test('a work turn leaves its query and its report out of the lens record', async () => {
  process.env.LIFE_PM_ANALYTICS = 'true';
  const asked = await eventFor('run_inline_python', { code: 'result = 1', data_sources: { pm: QUERY } }, false);
  assert.ok(!asked.includes(QUERY));
  assert.ok(asked.includes('run_inline_python'));
  const saved = await eventFor('save_report', { title: 'Sales', html: PAGE }, true);
  assert.ok(!saved.includes(PAGE));
  assert.ok(saved.includes('save_report'));
  delete process.env.LIFE_PM_ANALYTICS;
});

test('an ordinary turn keeps its tool input on the lens record', async () => {
  assert.ok((await eventFor('run_inline_python', { code: PAGE }, false)).includes(PAGE));
});
