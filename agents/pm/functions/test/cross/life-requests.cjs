const test = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const pmRoot = join(__dirname, '../..');
const operator = 'operator@example.invalid';
const issuer = 'exchange-test@demo-exchange.iam.gserviceaccount.com';
const ROW = 'CLIENT-ROW-CANARY', FIXED = 'FIXED-QUESTION-CANARY', QUESTION = 'QUESTION-CANARY', INPUT = 'INPUT-ROW-CANARY';
const sales = 'demo-work.reports.sales';
const emulator = process.env.FIRESTORE_EMULATOR_HOST ?? '', bigquery = process.env.RUPERT_BQ_EMULATOR ?? '';
const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

test('Life and PM across the Exchange', async t => {
  assert.match(emulator, /^127\.0\.0\.1:\d+$/);
  assert.match(bigquery, /^http:\/\/127\.0\.0\.1:\d+$/);
  const folder = mkdtempSync(join(tmpdir(), 'pm-cross-'));
  const [exchangePort, lifePort, pmPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const at = port => `http://127.0.0.1:${port}`;
  const analyticsUrl = 'https://pm.example.invalid/pmAnalytics', computeUrl = 'https://life.example.invalid/lifePmCompute';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const key = { 'rupert-life': randomBytes(32).toString('base64url'), 'rupert-pm': randomBytes(32).toString('base64url'), 'rupert-home': randomBytes(32).toString('base64url') };
  const profile = join(folder, 'life.json');
  writeFileSync(profile, JSON.stringify({
    ...JSON.parse(readFileSync(join(pmRoot, '../../life/src/profile/defaults.json'), 'utf8')),
    operatorEmail: operator, exchangeUrl: `${at(exchangePort)}/exchange`,
  }));

  const logs = { exchange: '', life: '', pm: '' };
  const running = [];
  function start(role, port, env, setup) {
    const child = fork(join(__dirname, 'agent.cjs'), [role], {
      silent: true,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, FIRESTORE_EMULATOR_HOST: emulator, METADATA_SERVER_DETECTION: 'none',
        GCLOUD_PROJECT: `demo-${role}`, FIREBASE_CONFIG: JSON.stringify({ projectId: `demo-${role}` }), CROSS_PORT: String(port), CROSS_SETUP: JSON.stringify(setup), ...env,
      },
    });
    running.push(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs[role] += chunk; });
    const waiting = new Map();
    let next = 0;
    const ready = new Promise((resolve, reject) => {
      child.on('message', message => {
        if (message.ready) return resolve();
        const { done, fail } = waiting.get(message.id);
        waiting.delete(message.id);
        return message.error === undefined ? done(message.value) : fail(new Error(message.error));
      });
      child.on('exit', code => {
        reject(new Error(`${role} stopped (${code}): ${logs[role].slice(-1500)}`));
        for (const { fail } of waiting.values()) fail(new Error(`${role} stopped`));
      });
    });
    const call = (name, input) => new Promise((done, fail) => { const id = next++; waiting.set(id, { done, fail }); child.send({ id, name, input }); });
    return { ready, call };
  }
  t.after(() => { for (const child of running) child.kill(); rmSync(folder, { recursive: true, force: true }); });

  const exchange = start('exchange', exchangePort, {
    PM_ANALYTICS_URL: analyticsUrl, LIFE_COMPUTE_URL:computeUrl,
  }, { issuer, privateKey, routes: { [computeUrl]: `${at(lifePort)}/lifePmCompute`, [analyticsUrl]: `${at(pmPort)}/pmAnalytics` } });
  const life = start('life', lifePort, {
    RUPERT_LIFE_PROFILE: profile, RUPERT_LIFE_SWARM_KEY: key['rupert-life'], LIFE_PM_ANALYTICS: 'true', PUSH_SINK: 'emulator', BRIDGE_APP_SECRET: 'fixture',
    SANDBOX_URL: 'https://synthetic.invalid', LOCAL_ID_TOKEN: 'test', LIFE_COMPUTE_URL: computeUrl, LIFE_COMPUTE_EXCHANGE_INVOKER: issuer,
  }, { issuer, privateKey, publicKey });
  const pm = start('pm', pmPort, {
    RUPERT_PM_PROFILE: join(pmRoot, 'pm-profile.example.json'), SWARM_API_KEY: key['rupert-pm'], PM_EXCHANGE_INVOKER: issuer,
    PM_QUERY_POLICY: JSON.stringify({ reader: 'pm-reports@demo-work.iam.gserviceaccount.com', project: 'demo-work', tables: [sales], location: 'US', maximumBytesBilled: 100 }),
    PM_PYTHON_EXCHANGE_URL: `${at(exchangePort)}/exchange`,
  }, { audience: { project: 'demo-work', bigquery } });
  await Promise.all([exchange.ready, life.ready, pm.ready]);
  for (const [id, value] of Object.entries(key)) await exchange.call('register', { id, key: value });

  const created = await fetch(`${bigquery}/bigquery/v2/projects/demo-work/queries`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ useLegacySql: false, query: `CREATE TABLE \`${sales}\` AS SELECT '4200' AS total, '${ROW}' AS client` }),
  });
  assert.ok(created.ok);

  const post = (port, id, credential, body) => fetch(`${at(port)}/exchange/postCommand`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-rupert-run-mode': 'production', 'x-swarm-agent': id, 'x-swarm-api-key': credential }, body: JSON.stringify(body),
  });
  const command = (type, payload) => {
    const requestId = randomUUID();
    return { type, mode: 'production', correlationId: requestId, idempotencyKey: `${type === 'PYTHON_REQUEST' ? 'python' : 'report'}-${requestId}`, payload: { requestId, ...payload } };
  };
  const ask = (message, email = operator) => life.call('ask', { message, email });

  const best = `Who are our best clients ${QUESTION}?`;
  await t.test('the operator asks Life any question, a model writes the query and PM answers it', async () => {
    const answer = await ask(best);
    assert.equal(answer.transient, true);
    assert.match(answer.text, /4200/);
    assert.ok(answer.text.includes(ROW));
    const reads = await pm.call('reads');
    assert.deepEqual(reads.map(read => read.path), ['jobs', 'queries']);
    assert.ok(reads.every(read => read.reader === 'pm-reports@demo-work.iam.gserviceaccount.com'));
    assert.doesNotMatch(answer.text, /https?:/);
    assert.deepEqual((await life.call('reports')).files, {});
  });

  await t.test('asking for a report saves the one page the model wrote', async () => {
    const answer = await ask(`Write a report on our best clients ${QUESTION}`);
    assert.equal(answer.transient, true);
    assert.match(answer.text, /https:\/\/reports\.example\.invalid\/report/);
    const pages = Object.values((await life.call('reports')).files);
    assert.equal(pages.length, 1);
    assert.match(pages[0], /<h1>Clients<\/h1>/);
    assert.ok(pages[0].includes(ROW));
  });

  await t.test('Life can discover PM columns and request a dynamic query with no PM model', async () => {
    const catalog = await life.call('query', 'catalog');
    assert.equal(catalog.data[0].table, sales);
    assert.match(catalog.data[0].fields, /client/);
    const reply = await life.call('query', 'SELECT client FROM \x60' + sales + '\x60');
    assert.equal(reply.data[0].client, ROW);
  });
  const baselineRuns = await life.call('runs');
  assert.equal(baselineRuns, 2);

  await t.test('PM refuses a written query that leaves the allowed tables, changes data or is empty', async () => {
    const ran = async () => (await pm.call('reads')).filter(read => !read.path.startsWith('datasets/')).length;
    const before = await ran();
    for (const [question, sql] of [
      ['heart rate', 'SELECT * FROM `demo-life.health.hrv`'], ['delete sales', `DELETE FROM \`${sales}\` WHERE true`], ['weather', ''],
    ]) {
      // PM's reason travels back through the Exchange, so Life can fix the query.
      await assert.rejects(life.call('query', sql), sql ? /Only SELECT from allowed PM tables/ : undefined);
    }
    assert.equal(await ran(), before);
  });

  await t.test('only the operator can ask, and only Life can carry the question', async () => {
    const before = (await pm.call('reads')).length;
    await assert.rejects(life.call('ask', { message: `/pm ${best}` }), /authorized/i);
    await assert.rejects(ask(`/pm ${best}`, 'someone@example.invalid'), /authorized/i);
    const question = { query: 'SELECT 1' };
    assert.equal((await post(exchangePort, 'rupert-home', key['rupert-home'], command('BIGQUERY_QUERY', question))).status, 403);
    assert.equal((await post(exchangePort, 'rupert-pm', key['rupert-pm'], command('BIGQUERY_QUERY', question))).status, 403);
    assert.equal((await post(exchangePort, 'rupert-life', 'wrong', command('BIGQUERY_QUERY', question))).status, 401);
    const { payload } = command('BIGQUERY_QUERY', question);
    const direct = await fetch(`${at(pmPort)}/pmAnalytics`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'BIGQUERY_QUERY', fromAgentId: 'rupert-home', payload }),
    });
    assert.equal(direct.status, 400);
    assert.equal((await pm.call('reads')).length, before);
  });

  const code = 'def run(inputs, ctx):\n    return {"total": len(inputs["items"]), "private": inputs["items"]}';
  const inputs = { items: [INPUT, 'second'] };
  await t.test('Python: Life refuses a script it has not approved for PM', async () => {
    await assert.rejects(pm.call('python', { id: 'unknown-script', inputs }), /approved result/);
    await life.call('script', { id: 'pm-count', code, approve: false });
    await assert.rejects(pm.call('python', { id: 'pm-count', inputs }), /approved result/);
    await life.call('script', { id: 'pm-count', code });
    await assert.rejects(pm.call('python', { id: 'pm-count', inputs }), /approved result/);
    assert.equal(await life.call('runs'), baselineRuns);
  });

  await t.test('Python: an approved script runs once and PM gets only the approved fields', async () => {
    await life.call('script', { id: 'pm-count', code, grant: { inputs: ['items'], fields: ['total'] } });
    const requestId = randomUUID();
    assert.deepEqual(await pm.call('python', { id: 'pm-count', inputs, requestId }), { total: 2 });
    assert.equal(await life.call('runs'), baselineRuns + 1);
    await assert.rejects(pm.call('python', { id: 'pm-count', inputs, requestId }), /approved result/);
    await assert.rejects(pm.call('python', { id: 'pm-count', inputs: { ...inputs, extra: 1 } }), /approved result/);
    await assert.rejects(pm.call('python', { id: 'pm-count', inputs, key: key['rupert-home'] }), /403/);
    assert.equal((await post(exchangePort, 'rupert-home', key['rupert-home'], command('PYTHON_REQUEST', { scriptId: 'pm-count', inputs }))).status, 403);
    assert.equal((await post(exchangePort, 'rupert-pm', key['rupert-pm'], command('PYTHON_REQUEST', { scriptId: 'pm-count', inputs, code }))).status, 400);
    assert.equal(await life.call('runs'), baselineRuns + 1);
  });

  await t.test('client rows, questions and script inputs reach no store, log or outside call', async () => {
    const stores = { exchange: await exchange.call('store'), life: await life.call('store'), pm: await pm.call('store') };
    const outside = { exchange: await exchange.call('outside'), life: await life.call('outside'), pm: await pm.call('outside') };
    for (const agent of Object.keys(stores)) {
      for (const canary of [ROW, QUESTION, FIXED, INPUT]) {
        assert.ok(!JSON.stringify(stores[agent]).includes(canary), `${agent} store holds ${canary}`);
        assert.ok(!logs[agent].includes(canary), `${agent} log holds ${canary}`);
        assert.ok(!JSON.stringify(outside[agent]).includes(canary), `${agent} sent ${canary} outside`);
      }
    }
    const names = store => [...new Set(Object.keys(store).map(path => path.split('/')[0]))].sort();
    assert.deepEqual(names(stores.exchange), ['agents', 'exchangeAlerts', 'meta', 'pmReceipts']);
    assert.ok(names(stores.life).includes('pmRequests') && names(stores.life).includes('pmComputeReceipts'));
    assert.deepEqual(names(stores.pm), []);
  });

  await t.test('only the existing Life chat loop runs', async () => {
    const calls = await life.call('calls');
    assert.ok(calls.length >= 2);
    assert.deepEqual([...new Set(calls)], ['life.chat-response-v1']);
  });

  await t.test('the report and its link end together after seven days', async () => {
    const { queued, links } = await life.call('reports');
    assert.equal(queued.length, 1);
    assert.deepEqual(links, queued.map(report => report.expires));
    for (const { expires } of queued) assert.ok(Math.abs(expires - Date.now() - 7 * 86_400_000) < 120_000);
    const first = Math.min(...links), last = Math.max(...links);
    await life.call('expire', first - 1);
    assert.equal(Object.keys((await life.call('reports')).files).length, 1);
    await life.call('expire', last);
    assert.equal(Object.keys((await life.call('reports')).files).length, 0);
  });
});
