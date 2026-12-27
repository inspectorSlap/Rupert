const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const express = createRequire(require.resolve('../agents/exchange/functions/package.json'))('express');

test('Home heartbeat crosses the registered Exchange webhook once and reaches Life', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  for (const name of [
    'K_SERVICE',
    'RUPERT_LIFE_PROFILE',
    'RUPERT_LIFE_MODEL',
    'HOLONOGRAPH_AGENT_TOKEN',
    'FIREBASE_CONFIG',
  ])
    delete process.env[name];
  Object.assign(process.env, {
    GCLOUD_PROJECT: 'demo-rupert-local',
    SWARM_WEBHOOK_SECRET: 'fixture-life',
    PUSH_SINK: 'emulator',
  });
  // Life and Home are linked to an Exchange when they load. The real port replaces it for Home below.
  require('../agents/life/lib/profile/settings').settings.exchangeUrl = process.env.HOME_EXCHANGE_URL = 'https://exchange.example.invalid';
  const life = require('../agents/life/lib/index');
  const { db, admin } = require('../agents/life/lib/firestore/admin');
  const { SignalReader } = require('../agents/life/lib/signals/reader');
  const exchange = createRequire(require.resolve('../agents/exchange/functions/package.json'));
  const home = createRequire(require.resolve('../agents/home/functions/package.json'));
  const exApp = exchange('firebase-admin/app').initializeApp({ projectId: 'demo-exchange' });
  const exDb = exchange('firebase-admin/firestore').getFirestore(exApp);
  const homeApp = home('firebase-admin/app').initializeApp({ projectId: 'demo-home' }, 'home-test');
  const homeDb = home('firebase-admin/firestore').getFirestore(homeApp);
  t.after(async () => {
    await Promise.all([
      admin.app().delete(),
      exchange('firebase-admin/app').deleteApp(exApp),
      home('firebase-admin/app').deleteApp(homeApp),
    ]);
  });
  assert.equal(new Set([db.projectId, exDb.projectId, homeDb.projectId]).size, 3);
  const app = express();
  app.use(express.json());
  app.post('/postCommand', exchange('./lib/coordinator').postCommand);
  let deliveries = 0;
  app.post('/life', (req, res) => {
    deliveries++;
    return life.swarmSignal(req, res);
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  process.env.HOME_EXCHANGE_URL = url;
  const { hashApiKey } = exchange('./lib/auth');
  await exDb
    .doc('agents/rupert-home')
    .set({
      agentId: 'rupert-home',
      accessScopes: ['commands:write'],
      trustLevel: 2,
      apiKeyHash: hashApiKey('fixture-home'),
    });
  await exDb
    .doc('agents/rupert-life')
    .set({ agentId: 'rupert-life', webhookUrl: url + '/life', webhookSecret: 'fixture-life' });
  const { emitStatus } = home('./lib/exchange/status');
  const { postCommand } = home('./lib/exchange/client');
  let original;
  const send = (key, args) => postCommand(...args, { apiKey: async () => key, retryDelayMs: 1 });
  const result = await emitStatus({
    db: homeDb,
    probe: async () => ({ ok: true, detail: 'fixture' }),
    post: (...args) => {
      original = args;
      return send('fixture-home', args);
    },
  });
  assert.equal(result.status, 'accepted');
  assert.equal((await SignalReader.current('workload')).value.agents.rupert_home.sequenceNumber, 1);
  assert.equal((await send('fixture-home', original)).status, 'duplicate');
  await assert.rejects(send('other', original), /401/);
  assert.equal(deliveries, 1);
  assert.equal((await exDb.collection('commands').get()).size, 1);
  assert.equal((await db.collection('_capturedPush').get()).size, 0);
});
