const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('authenticated dashboard chat uses an MCP include and returns its result through either provider', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  delete process.env.RUPERT_LIFE_MODEL;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.PUSH_SINK = 'emulator';
  const { admin, db } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { settings } = require('../lib/profile/settings');
  settings.operatorEmail = 'fixture@example.invalid';
  const { chatWithRupert } = require('../lib/index');
  const { includeMcpTool } = require('../lib/chat/includes');
  const { bindLifeModel } = require('../lib/platform/lens-call');
  const { lifeProvider } = require('../lib/platform/providers');
  const { COL } = require('../lib/firestore/collections');
  let count = 0, home = false;
  const remove = includeMcpTool(
    {
      name: 'fixture_lookup',
      description: 'Fixture lookup',
      input_schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
    },
    {
      callTool: async (request) => {
        assert.deepEqual(request, { name: 'lookup', arguments: { key: 'sample' } });
        count++;
        return { content: [{ type: 'text', text: 'synthetic-result' }] };
      },
    },
    'lookup',
  );
  t.after(remove);
  const run = (email, verified, provider = 'google.com') =>
    chatWithRupert.run({
      auth: { token: { email, email_verified: verified, firebase: { sign_in_provider: provider } } },
      data: {
        message: 'Look up the sample',
        sessionId: 'test-session',
        history: [{ role: 'user', content: 'Earlier' }],
      },
    });
  await assert.rejects(run('other@example.invalid', true), /Not authorized/);
  await assert.rejects(run(settings.operatorEmail, false), /Not authorized/);
  await assert.rejects(run(settings.operatorEmail, true, 'password'), /Not authorized/);
  for (const kind of ['direct', 'lens']) {
    const requests = [],
      events = [];
    const transport = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/holonograph/contract/version') return Response.json({ versionId: 'fixture-v1' });
      const body = JSON.parse(init.body);
      if (path === '/lens/events') {
        events.push(body);
        return Response.json({ eventId: body.eventId }, { status: 201 });
      }
      assert.equal(path, kind === 'lens' ? '/holonograph/messages' : '/v1/messages');
      requests.push(body);
      const tool = requests.length === 1;
      const id = 'call-fixture',
        name = home ? 'home_groceries' : 'fixture_lookup',
        input = home ? {} : { key: 'sample' };
      const text = requests.length === 2 && !home ? 'Draft' : 'Final answer';
      const stop = tool ? 'tool_use' : 'end_turn';
      if (kind === 'direct')
        return Response.json({
          model: body.model,
          usage: { input_tokens: 4, output_tokens: 2 },
          stop_reason: stop,
          content: tool ? [{ type: 'tool_use', name, id, input }] : [{ type: 'text', text }],
        });
      const tokens = { input: 4, output: 2 };
      return Response.json({
        record: {
          callId: randomUUID(),
          correlationId: body.correlationId,
          surfaceId: body.surfaceId,
          occurredAt: new Date().toISOString(),
          lightSourceId: body.lightSourceIdOverride,
          runMode: 'production',
          light: { rawResponse: text, tokens },
          injection: {
            skillsApplied: [],
            lessonsApplied: [],
            composedTextLength: 0,
            cacheHintApplied: false,
          },
          effectiveInjectionRequest: {},
          ok: true,
        },
        result: {
          ok: true,
          stopReason: stop,
          servedModel: 'fixture',
          content: tool
            ? [{ kind: 'tool_use', toolName: name, toolUseId: id, input }]
            : [{ kind: 'text', text }],
          rawResponse: text,
          tokens,
          latencyMs: 1,
        },
      });
    };
    bindLifeModel(
      lifeProvider(
        { kind, endpoint: 'https://synthetic.invalid', token: 'fixture', key: 'fixture' },
        transport,
      ),
    );
    const result = await run(settings.operatorEmail, true);
    assert.equal(result.reply, 'Final answer');
    assert.equal(requests.length, 3);
    assert.ok(requests[0].tools.some((t) => t.name === 'fixture_lookup'));
    assert.match(JSON.stringify(requests[0].messages), /Earlier/);
    assert.match(JSON.stringify(requests[1].messages), /synthetic-result/);
    assert.match(JSON.stringify(requests[1].messages), /call-fixture/);
    assert.match(requests[0].model ?? requests[0].lightSourceIdOverride, /haiku/);
    assert.match(requests[2].model ?? requests[2].lightSourceIdOverride, /sonnet/);
    // A question that only needed Home is answered by the fast model, once, and that answer is the one judged.
    const asked = requests.splice(0), sent = events.splice(0);
    home = true;
    assert.equal((await run(settings.operatorEmail, true)).reply, 'Final answer');
    assert.equal(requests.length, 2);
    for (const r of requests) assert.match(r.model ?? r.lightSourceIdOverride, /haiku/);
    if (kind === 'lens') assert.deepEqual(events.map((e) => e.surface.cohortTags.includes('judge.pending=chat_quality_judged')), [false, true]);
    home = false;
    requests.splice(0, requests.length, ...asked);
    events.splice(0, events.length, ...sent);
    if (kind === 'direct') {
      assert.equal(events.length, 0);
      continue;
    }
    assert.equal(events.length, 3);
    for (const event of events) {
      const columns = event.substrate.columns;
      assert.equal(columns['swarm.intent'], 'life-chat');
      assert.equal(columns['swarm.origin'], 'life');
      assert.equal(columns['build.commit'], require('../lib/platform/providers').BUILD_COMMIT);
      assert.equal(columns.prompt_hash_algo, 'canon-v1/sha256');
      for (const field of ['prompt_hash', 'system_hash', 'user_hash'])
        assert.match(columns[field], /^[a-f0-9]{64}$/);
      assert.ok(event.surface.cohortTags.includes('swarm.intent=life-chat'));
      // Only the final answer is judged, never a tool call or a draft.
      assert.deepEqual(event.surface.cohortTags.filter(tag => tag.startsWith('judge.pending=')), event === events[2] ? ['judge.pending=chat_quality_judged'] : []);
      assert.doesNotMatch(JSON.stringify(columns), /Look up the sample|synthetic-result/);
    }
    assert.equal(events[0].substrate.columns.is_terminal_turn, 'false');
    assert.equal(events[0].substrate.columns.tool_invocations, 'fixture_lookup');
    assert.equal(events[1].substrate.columns.tool_invocations, 'fixture_lookup');
    assert.equal(events[2].substrate.columns.is_terminal_turn, 'true');

    // A receiver may decline the event. Never repeat the completed model call.
    const calls = requests.length;
    const refused = [];
    const noRecorder = lifeProvider(
      { kind, endpoint: 'https://synthetic.invalid', token: 'fixture' },
      async (url, init) => {
        if (new URL(url).pathname !== '/lens/events') return transport(url, init);
        refused.push(JSON.parse(init.body));
        return Response.json({ code: 'invalid_request', error: 'fixture refusal' }, { status: 400 });
      },
    );
    const answer = await noRecorder('life.handoff-answer-v1', {
      intent: 'life-handoff-answer', system: 'fixture', user: 'Calculate the average',
      model: 'claude-haiku-4-5', pinModel: true, correlationId: randomUUID(),
      substrate: { 'cohort.topic': 'sample' },
    });
    assert.equal(refused.length, 1);
    assert.ok(refused[0].surface.cohortTags.includes('topic=sample'));
    assert.equal(refused[0].substrate.columns.explicit_compute_request, 'true');
    assert.equal(refused[0].substrate.columns.has_numeric_work, 'true');
    assert.equal(requests.length, calls + 1);
    assert.equal(answer.content[0].text, 'Final answer');
  }
  assert.equal(count, 2);
  assert.equal((await db.collection(COL.tick_queue).get()).size, 0);
  assert.equal((await db.collection(COL.signals).get()).size, 0);
  assert.equal((await db.collection(COL._capturedPush).get()).size, 0);
});
