const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { createRequire } = require('node:module');
const load = createRequire(require.resolve('../../exchange/functions/package.json'));

test('PM → Exchange → Life → Python: two authenticated hops, one scoped execution', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  for (const k of [
    'K_SERVICE',
    'RUPERT_LIFE_PROFILE',
    'RUPERT_LIFE_MODEL',
    'PM_ANALYTICS_URL',
  ])
    delete process.env[k];
  const audience = 'https://receiver.invalid/lifePmCompute';
  const issuer = 'exchange-test@demo-rupert-local.iam.gserviceaccount.com';
  Object.assign(process.env, {
    GCLOUD_PROJECT: 'demo-rupert-local',
    SANDBOX_URL: 'https://synthetic.invalid',
    LOCAL_ID_TOKEN: 'test',
    LIFE_COMPUTE_URL: audience,
    LIFE_COMPUTE_EXCHANGE_INVOKER: issuer,
    PUSH_SINK: 'emulator',
  });
  const { connect } = require('../../pm/functions/lib/pm/http');
  const { pmCompute } = require('../../pm/functions/lib/pm/compute');
  const appAdmin = load('firebase-admin/app');
  const instance = appAdmin.initializeApp();
  const { postCommand } = load('./lib/coordinator');
  const { hashApiKey } = load('./lib/auth');
  const { admin, db } = require('../lib/firestore/admin');
  const { lifePmCompute } = require('../lib/index');
  const { digest } = require('../lib/platform/sandbox-client');
  t.after(async () => {
    await admin.app().delete();
    await appAdmin.deleteApp(instance);
  });
  const key = randomUUID(), other = randomUUID();
  for (const [agentId, credential] of [['rupert-pm', key], ['rupert-home', other]]) {
    await db.doc('agents/' + agentId).set({
      agentId, apiKeyHash: hashApiKey(credential), accessScopes: ['commands:write'], trustLevel: 2,
    });
  }
  const native = globalThis.fetch;
  const count = require('./helpers/python.cjs')(t);
  const compute = globalThis.fetch;
  const express = load('express'),
    app = express();
  app.use(
    express.json({
      verify(req, res, buf) {
        req.rawBody = buf;
      },
    }),
  );
  app.post('/exchange/postCommand', postCommand);
  app.post('/life', lifePmCompute);
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/exchange';
  // Use an ephemeral test issuer. The installed OAuth verifier still checks signature,
  // issuer, lifetime and audience. No credentials or Google services are accessed.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  function jwt(extra = {}) {
    const iat = Math.floor(Date.now() / 1000);
    const msg =
      b64({ kid: 'test', alg: 'RS256' }) +
      '.' +
      b64({
        iss: 'https://accounts.google.com',
        sub: 'fixture',
        email: issuer,
        email_verified: true,
        iat,
        exp: iat + 300,
        aud: audience,
        ...extra,
      });
    return msg + '.' + sign('RSA-SHA256', Buffer.from(msg), privateKey).toString('base64url');
  }
  t.mock.method(
    require('google-auth-library').OAuth2Client.prototype,
    'getFederatedSignonCertsAsync',
    async () => ({
      certs: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    }),
  );
  t.mock.method(load('google-auth-library').GoogleAuth.prototype, 'getIdTokenClient', async (target) => {
    assert.equal(target, audience);
    return { idTokenProvider: { fetchIdToken: async (aud) => jwt({ aud }) } };
  });
  let forwarded;
  t.mock.method(globalThis, 'fetch', async (endpoint, opts) => {
    if (endpoint === url + '/postCommand') return native(endpoint, opts);
    if (endpoint === audience) {
      forwarded = opts;
      assert.equal(opts.headers['x-serverless-authorization'], opts.headers.authorization);
      return native(base + '/life', opts);
    }
    return compute(endpoint, opts);
  });
  const scriptId = 'fixture-report';
  const code =
    'def run(inputs, ctx):\n    return {"total": len(inputs["items"]), "private": inputs["items"]}';
  const manifest = require('../lib/platform/approved-scripts.json');
  const ref = db.doc('sandboxScripts/' + scriptId);
  await ref.set({ status: 'active', code });
  const grant = { sha256: digest(code), dataSources: {} };
  manifest[scriptId] = grant;
  t.after(() => delete manifest[scriptId]);
  const invoke = pmCompute(url, key),
    inputs = { items: ['row-canary'] };
  await assert.rejects(pmCompute(url, other)(scriptId, inputs), /403/);
  const requestId = randomUUID();
  const message = {
    type: 'PYTHON_REQUEST',
    mode: 'production',
    correlationId: requestId,
    idempotencyKey: 'python-' + requestId,
    payload: { requestId, scriptId, inputs },
  };
  await assert.rejects(connect(url, { id: 'rupert-home', key: other }).send(message), /403/);
  await assert.rejects(
    connect(url, { id: 'rupert-pm', key }).send({
      ...message,
      payload: { ...message.payload, approved: true, code },
    }),
    /400/,
  );
  assert.equal(forwarded, undefined);
  await assert.rejects(invoke(scriptId, inputs), /approved result/);
  grant.pm = { inputs: ['items'], fields: ['total'] };
  async function direct(token, body = forwarded.body) {
    return (
      await native(base + '/life', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body,
      })
    ).status;
  }
  for (const tok of [
    'invalid',
    jwt({ aud: 'wrong' }),
    jwt({ email_verified: false }),
    jwt({ email: 'other@example.invalid' }),
  ])
    assert.equal(await direct(tok), 403);
  assert.equal(
    await direct(jwt(), JSON.stringify({ ...JSON.parse(forwarded.body), fromAgentId: 'rupert-home' })),
    400,
  );
  await assert.rejects(invoke(scriptId, { ...inputs, extra: true }), /approved result/);
  await ref.update({ code: code + ' ' });
  await assert.rejects(invoke(scriptId, inputs), /approved result/);
  await ref.update({ code });
  assert.equal(count(), 0);
  assert.deepEqual(await invoke(scriptId, inputs, requestId), { total: 1 });
  await assert.rejects(invoke(scriptId, inputs, requestId), /approved result/);
  assert.equal(await direct(jwt()), 403);
  assert.equal(count(), 1);
  assert.ok((await db.collection('commands').where('type', '==', 'PYTHON_REQUEST').get()).empty);
  for (const name of ['pmReceipts', 'pmComputeReceipts', 'sandboxRuns']) {
    const docs = await db.collection(name).get();
    assert.ok(!docs.empty);
    for (const doc of docs.docs) assert.ok(!JSON.stringify(doc.data()).includes('row-canary'));
    if (name === 'sandboxRuns') {
      assert.equal(docs.size, 1);
      assert.equal(docs.docs[0].get('agent'), 'rupert-pm');
      assert.equal(docs.docs[0].get('turn'), requestId);
    }
  }
});
