const { test } = require('node:test');
const assert = require('node:assert/strict');

test('scheduled Life heartbeat publishes both envelopes and retains private health slots', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  delete process.env.RUPERT_LIFE_MODEL;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.PUSH_SINK = 'emulator';
  const { admin, db } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { settings } = require('../lib/profile/settings');
  settings.exchangeUrl = 'https://fixture.invalid';
  settings.publicProjects = ['demo-project'];
  t.mock.method(require('../lib/exchange/key'), 'exchangeApiKey', async () => 'synthetic');
  const posts = [];
  let lens = 'up', claude = 'up';
  let lensReads = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === 'https://lens.example.invalid/holonograph/contract/version') {
      lensReads++;
      assert.equal(opts.headers.authorization, 'Bearer synthetic-lens');
      return lens === 'up' ? Response.json({ versionId: 'v1' }) : new Response('', { status: 503 });
    }
    if (url === 'https://api.anthropic.com/v1/models?limit=1') {
      assert.equal(opts.headers['x-api-key'], 'synthetic');
      return claude === 'up' ? Response.json({ data: [] })
        : Response.json({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 });
    }
    assert.equal(url, 'https://fixture.invalid/postCommand');
    posts.push(JSON.parse(opts.body));
    return Response.json({ ok: true });
  });
  const { COL } = require('../lib/firestore/collections');
  await db
    .collection(COL.lensHealth)
    .doc('current')
    .set({ alerts: ['private-canary'] });
  const { lifeStatusHeartbeat } = require('../lib/index');
  await lifeStatusHeartbeat.run({});
  assert.deepEqual(
    posts.map((p) => p.type),
    ['AGENT_STATUS_SUMMARY', 'STATE_OVERRIDE'],
  );
  assert.equal(posts[0].payload.recentQualityFailures, 1);
  assert.equal(posts[0].payload.sequenceNumber, 1);
  assert.deepEqual(posts[1].payload.publicStatus.projects, ['demo-project']);
  assert.ok(!JSON.stringify(posts[1]).includes('private-canary'));
  const { bindPrivateHealth } = require('../lib/swarm/health-components');
  bindPrivateHealth({
    cluster: async (now) => ({
      id: 'devswarm',
      category: 'service',
      status: 'green',
      detail: 'fixture',
      checkedAt: new Date(now).toISOString(),
    }),
    selfModel: async () => ({ status: 'green', detail: 'fixture' }),
  });
  await lifeStatusHeartbeat.run({});
  assert.equal(posts[2].payload.sequenceNumber, 2);
  for (const id of ['devswarm', 'self_model']) {
    assert.ok(!posts[0].payload.components.some((c) => c.id === id));
    assert.ok(posts[2].payload.components.some((c) => c.id === id && c.status === 'green'));
  }

  // Health reports what was read. With no lens reading there is no lens row, rather than a guess.
  const report = async () => {
    await lifeStatusHeartbeat.run({});
    const [summary, state] = posts.slice(-2);
    const rows = summary.payload.components.filter((c) => /^(lens|claude)/.test(c.id));
    return { rows: rows.map((c) => [c.id, c.status]), detail: rows[0]?.detail, up: state.payload.publicStatus.health.lens.up };
  };
  assert.deepEqual(await report(), { rows: [], detail: undefined, up: null });
  assert.equal(lensReads, 0);
  Object.assign(process.env, { RUPERT_LIFE_MODEL: 'lens', APERTURE_ENDPOINT: 'https://lens.example.invalid', HOLONOGRAPH_AGENT_TOKEN: 'synthetic-lens' });
  assert.deepEqual(await report(), { rows: [['lens', 'green']], detail: 'Lens: up', up: true });
  lens = 'down';
  const down = await report();
  assert.deepEqual([down.rows, down.up], [[['lens', 'red']], false]);
  assert.match(down.detail, /503/);
  assert.equal(lensReads, 2);
  process.env.RUPERT_LIFE_MODEL = 'direct';
  delete process.env.ANTHROPIC_API_KEY;
  assert.deepEqual((await report()).rows, [['claude', 'red']]);
  process.env.ANTHROPIC_API_KEY = 'synthetic';
  const direct = await report();
  assert.deepEqual([direct.rows, direct.up], [[['claude', 'green']], null]);
  assert.match(direct.detail, /called directly, and answers/);
  claude = 'down';
  const refused = await report();
  assert.deepEqual(refused.rows, [['claude', 'red']]);
  assert.match(refused.detail, /401 authentication_error: invalid x-api-key/);
  assert.equal(lensReads, 2);
});
