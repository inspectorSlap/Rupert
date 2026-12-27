const test = require('node:test');
const assert = require('node:assert/strict');
require('./pm-scope.cjs');

test('PM reads only its configured tables and scan budget', async () => {
  const { pmReader } = await import('../../pm/functions/lib/pm/reader.js');
  const calls = [];
  const read = pmReader(
    config,
    async (question) => question,
    async (path, body) => {
      calls.push(path);
      assert.equal(path, 'jobs');
      assert.equal(body.configuration.dryRun, true);
      return preview('101');
    },
  );
  await assert.rejects(read('DELETE FROM `demo-work.reports.sales`'), /SELECT/);
  await assert.rejects(read('SELECT * FROM `demo-life.health.hrv`'), /SELECT/);
  assert.equal(calls.length, 0);
  await assert.rejects(read(sql), /scan 101 bytes.*limit is 100/);
  assert.deepEqual(calls, ['jobs']);
});
const config = {
  project: 'demo-work',
  location: 'US',
  reader: 'pm-reports@demo-work.iam.gserviceaccount.com',
  tables: ['demo-work.reports.sales'],
  maximumBytesBilled: 100,
};
const sql = 'SELECT MAX(total) AS amount FROM `demo-work.reports.sales`';
const preview = (bytes) => ({
  statistics: {
    query: {
      statementType: 'SELECT',
      totalBytesProcessed: bytes,
      referencedTables: [{ projectId: 'demo-work', datasetId: 'reports', tableId: 'sales' }],
    },
  },
});

test('authenticated operator → Life → Exchange → PM → transient report, including expiration', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  for (const key of ['K_SERVICE', 'RUPERT_LIFE_PROFILE', 'RUPERT_LIFE_MODEL']) delete process.env[key];
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.LIFE_PM_ANALYTICS = 'true';
  process.env.BRIDGE_APP_SECRET = 'test';
  const { settings } = require('../lib/profile/settings');
  settings.operatorEmail = 'fixture@example.invalid';
  settings.exchangeUrl = 'https://fixture.invalid';
  const { admin, db } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { handlePmAnalytics } = await import('../../pm/functions/lib/pm/analytics.js');
  const { pmReader } = await import('../../pm/functions/lib/pm/reader.js');
  const prompt = 'sales total QUESTION-CANARY';
  const marker = 'ROW-CANARY-<untrusted>';
  const endpoint = process.env.RUPERT_BQ_EMULATOR;
  const localFetch = globalThis.fetch;
  async function query(body) {
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await localFetch(endpoint + '/bigquery/v2/projects/demo-work/queries', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, 'BigQuery emulator HTTP ' + res.status);
    const data = await res.json();
    assert.ok(!data.errors?.length);
    return data;
  }
  if (endpoint)
    await query({
      useLegacySql: false,
      query:
        "CREATE TABLE `demo-work.reports.sales` AS SELECT '" +
        marker +
        "' AS total, 73429 AS amount, '" +
        marker +
        "' AS client UNION ALL SELECT 'A', 300, 'Lower'",
    });
  let queries = 0;
  const report = pmReader(
    config,
    async (sql) => sql,
    async (path, body) => {
      if (path === 'jobs') return preview('55');
      assert.equal(body.maximumBytesBilled, '100');
      queries++;
      if (endpoint) return query(body);
      return {
        jobComplete: true,
        schema: { fields: [{ name: 'amount' }] },
        rows: [{ f: [{ v: marker }] }],
      };
    },
  );
  const key = require('node:crypto').randomBytes(32).toString('hex');
  t.mock.method(require('../lib/exchange/key'), 'exchangeApiKey', async () => key);
  // Also exercise the extracted coordinator, including real hashed-key lookup.
  const load = require('node:module').createRequire(
    require.resolve('../../exchange/functions/package.json'),
  );
  const app = load('firebase-admin/app');
  if (!app.getApps().length) {
    const instance = app.initializeApp();
    t.after(() => app.deleteApp(instance));
  }
  const { postCommand } = load('./lib/coordinator');
  const { hashApiKey } = load('./lib/auth');
  await db
    .doc('agents/life-fixture')
    .set({ agentId: 'rupert-life', apiKeyHash: hashApiKey(key), accessScopes: ['commands:write'] });
  process.env.PM_ANALYTICS_URL = 'https://pm.invalid/analytics';
  t.mock.method(load('google-auth-library').GoogleAuth.prototype, 'getIdTokenClient', async () => ({
    idTokenProvider: { fetchIdToken: async () => 'test-id' },
  }));
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    if (url === process.env.PM_ANALYTICS_URL) {
      assert.equal(req.headers.authorization, 'Bearer test-id');
      return Response.json(await handlePmAnalytics(JSON.parse(req.body), report));
    }
    assert.equal(url, 'https://fixture.invalid/postCommand');
    captured = JSON.parse(req.body);
    assert.deepEqual(captured.payload.query, sql);
    {
      let response;
      await postCommand(
        { method: 'POST', headers: req.headers, body: captured },
        Object.assign(new (require('node:events').EventEmitter)(), {
          set() {},
          status(n) {
            this.code = n;
            return this;
          },
          json(value) {
            response = Response.json(value, { status: this.code });
            this.emit('finish');
          },
        }),
      );
      return response;
    }
  });
  const store = new Map(),
    pending = [],
    urls = [];
  const bucket = {
    async getMetadata() {
      return [
        {
          iamConfiguration: {
            publicAccessPrevention: 'enforced',
            uniformBucketLevelAccess: { enabled: true },
          },
        },
      ];
    },
    file(name) {
      return {
        async save(bytes, opts) {
          assert.match(opts.metadata.cacheControl, /no-store/);
          store.set(name, bytes.toString());
        },
        async delete() {
          store.delete(name);
        },
        async getSignedUrl({ expires }) {
          urls.push(expires);
          return ['https://example.invalid/report'];
        },
      };
    },
  };
  const reports = require('../lib/platform/pm-report');
  const save = reports.savePmReport;
  const now = Math.floor(Date.now() / 1000) * 1000;
  t.mock.method(reports, 'savePmReport', (html) =>
    save(html, now, bucket, async (name, expires) => pending.push({ name, expires })),
  );
  const { chatWithRupert, bridgeChat } = require('../lib/index');
  const { bindLifeModel } = require('../lib/platform/lens-call');
  const calls = [];
  bindLifeModel(async (surface, req) => {
    calls.push(surface);
    assert.ok(
      req.tools.some(
        (t) => t.name === 'run_inline_python' && t.input_schema.properties.data_sources.properties.pm,
      ),
    );
    const last = req.messages.at(-1).content;
    if (typeof last === 'string')
      return {
        ok: true,
        usage: {},
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            name: 'run_inline_python',
            id: 'fixture',
            input: { code: 'result = inputs["pm"][0]', data_sources: { pm: sql } },
          },
        ],
      };
    assert.equal(req.transient, true);
    const asked = req.messages.findLast((m) => m.role === 'user' && typeof m.content === 'string');
    if (asked.content.includes('report') && last[0].tool_use_id === 'fixture')
      return {
        ok: true,
        usage: {},
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            name: 'save_report',
            id: 'page',
            input: { title: 'Sales', html: '<!doctype html><h1>Sales</h1>' + marker },
          },
        ],
      };
    return {
      ok: true,
      usage: {},
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: last[0].content }],
    };
  });
  t.mock.method(require('../lib/platform/sandbox-client'), 'runInlinePython', async (_, inputs) => {
    assert.deepEqual(inputs.pm, [{ amount: marker }]);
    return { ok: true, result: inputs.pm[0] };
  });
  const auth = { token: { email: settings.operatorEmail, email_verified: true, firebase: { sign_in_provider: 'google.com' } } };
  const data = { message: '/pm ' + prompt, history: [{ role: 'user', content: 'private history' }] };
  await assert.rejects(chatWithRupert.run({ data }), /authorized/);
  const result = await chatWithRupert.run({ auth, data });
  assert.ok(result.transient && result.text.includes(marker));
  assert.deepEqual(Object.keys(captured.payload).sort(), ['query', 'requestId']);
  assert.equal(queries, 1);
  let reply;
  const res = {
    set() {
      return this;
    },
    status(code) {
      this.code = code;
      return this;
    },
    json(value) {
      reply = value;
    },
  };
  await bridgeChat(
    {
      headers: { authorization: 'Bearer test' },
      method: 'POST',
      body: { message: prompt, surface: 'android-auto', targetAgent: 'rupert-pm' },
    },
    res,
  );
  assert.ok(reply.transient && reply.text.includes(marker));
  assert.equal(queries, 2);
  const natural = prompt;
  const spoken = { message: natural, surface: 'android-auto', history: data.history };
  const conversational = await chatWithRupert.run({
    auth,
    data: { ...spoken, requestId: 'fixture-question' },
  });
  assert.ok(conversational.transient && conversational.text.includes('ROW-CANARY'));
  reply = null;
  await bridgeChat({ method: 'POST', headers: { authorization: 'Bearer test' }, body: spoken }, res);
  assert.ok(reply?.transient && reply.text.includes('ROW-CANARY'));
  assert.ok(!reply.text.includes('https://'));
  assert.equal(queries, 4);
  assert.equal(store.size, 0);
  const written = await chatWithRupert.run({ auth, data: { message: 'Write a report: ' + prompt } });
  assert.ok(written.transient && written.text.includes('https://example.invalid/report'));
  assert.equal(queries, 5);
  assert.deepEqual([...new Set(calls)], ['life.chat-response-v1']);
  assert.deepEqual(Object.keys(captured.payload).sort(), ['query', 'requestId']);
  const routed = await db.collection('pmReceipts').get();
  assert.equal(routed.size, 5);
  for (const doc of routed.docs) assert.equal(doc.get('status'), 'done');
  await assert.rejects(
    save('<!doctype html>', now, {
      async getMetadata() {
        return [{ versioning: { enabled: true } }];
      },
    }),
    /policy refused/,
  );
  assert.deepEqual([...store.values()], ['<!doctype html><h1>Sales</h1>' + marker]);
  async function inspect(ref) {
    for (const collection of await ref.listCollections()) {
      for (const doc of (await collection.get()).docs) {
        const persisted = JSON.stringify([doc.ref.path, doc.data()]);
        assert.ok(!persisted.includes('ROW-CANARY'));
        assert.ok(!persisted.includes('QUESTION-CANARY'));
        await inspect(doc.ref);
      }
    }
  }
  await inspect(db);
  // The dashboard learns from a turn's record whether it may save the question, when the turn failed too.
  const turnSays = async (id, want) => {
    let turn;
    for (let i = 0; i < 100 && turn?.status !== want.status; i++) {
      turn = (await db.doc('chatTurns/' + id).get()).data();
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.deepEqual({ status: turn.status, transient: turn.transient, message: turn.message }, want);
  };
  await turnSays('fixture-question', { status: 'done', transient: true, message: '' });
  const broken = { message: 'How did I sleep?', history: [null] };
  await assert.rejects(chatWithRupert.run({ auth, data: { ...broken, requestId: 'fixture-failed' } }));
  await turnSays('fixture-failed', { status: 'failed', transient: false, message: broken.message });
  await assert.rejects(chatWithRupert.run({ auth, data: { ...broken, message: '/pm ' + prompt, requestId: 'fixture-failed-work' } }));
  await turnSays('fixture-failed-work', { status: 'failed', transient: true, message: '' });
  await inspect(db);
  const receipts =await db.collection('pmRequests').get();
  assert.equal(receipts.size, 5);
  for (const receipt of receipts.docs) {
    assert.deepEqual(Object.keys(receipt.data()).sort(), ['at', 'rowCount', 'source', 'transient']);
    assert.equal(receipt.get('rowCount'), 1);
  }
  assert.equal((await db.collection('chatHistory').get()).size, 0);
  for (const { name, expires } of pending) {
    assert.equal(expires, now + 7 * 86400000);
    assert.ok(urls.every((u) => u === expires));
    await reports.deleteExpiredReport(name, expires - 1, bucket);
    assert.ok(store.has(name));
    await reports.deleteExpiredReport(name, expires, bucket);
  }
  assert.equal(store.size, 0);
  await inspect(db);
});

test('bucket fallback covers failed PM deletions without deleting unrelated objects', () => {
  const {
    rule: [{ action, condition }],
  } = require('../pm-lifecycle.json');
  assert.deepEqual(action, { type: 'Delete' });
  assert.deepEqual(condition, { age: 7, matchesPrefix: ['pm-reports/'] });
  const files = ['pm-reports/expired.html', 'other/keep.html'];
  const remaining = (age) =>
    files.filter(
      (name) =>
        age < condition.age || !condition.matchesPrefix.some((prefix) => name.startsWith(prefix)),
    );
  assert.deepEqual(remaining(6), files);
  assert.deepEqual(remaining(7), ['other/keep.html']);
});
