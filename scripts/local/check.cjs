// npm run test:local: starts the local run, uses it the way an operator would, stops it, and starts it again.
// RUPERT_LOCAL_PORT=4700 runs it beside a copy that is already running. RUPERT_LOCAL_REPORT=<file> adds a report to that file.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const net = require('node:net');
const { due } = require('./clock.cjs');
const { write } = require('./report.cjs');
const { start } = require('./run.cjs');
const { UNCONFIGURED, eventually } = require('./shared.cjs');

const listening = (port) => new Promise((done) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); done(true); }).on('error', () => done(false)); });

test('schedules run in the operator\'s own time zone', () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(due('*/2 * * * *', 'America/New_York', at('2026-01-05T12:04:00Z')), true);
  assert.equal(due('*/2 * * * *', 'America/New_York', at('2026-01-05T12:05:00Z')), false);
  assert.equal(due('10 5 * * *', 'America/New_York', at('2026-01-05T10:10:00Z')), true);
  assert.equal(due('10 5 * * *', 'America/New_York', at('2026-07-05T09:10:00Z')), true, 'summer time');
  assert.equal(due('0 9 * * 1', 'America/New_York', at('2026-01-06T14:00:00Z')), false, 'a Tuesday');
  assert.equal(due('every 15 minutes', 'America/New_York', at('2026-01-05T12:30:00Z')), true);
  assert.equal(due('every monday 14:00', 'America/New_York', at('2026-01-05T19:00:00Z')), true);
});

test('Rupert works on this computer and sends nothing out', async (t) => {
  const began = Date.now(), flows = [], file = process.env.RUPERT_LOCAL_REPORT;
  const tell = (more) => file && write(file, { flows, unconfigured: UNCONFIGURED, seconds: (Date.now() - began) / 1000, commit: process.env.GITHUB_SHA, ...more });
  let local = await start({ port: Number(process.env.RUPERT_LOCAL_PORT || 4600), model: { kind: 'pretend' }, build: false, say: () => {} }).catch((error) => { tell({ error: error.message }); throw error; });
  const used = local; // the last check starts another
  t.after(() => local.stop());
  t.after(() => tell({ local: used }));
  t.afterEach((flow) => { flows.push({ name: flow.name, passed: flow.passed, error: flow.error?.cause?.message ?? flow.error?.message }); });
  const seen = (kind, title) => local.records.find((r) => r.kind === kind && title.test(r.title));
  const chat = (message, sessionId) => local.call('life', 'chatWithRupert', { message, sessionId, history: [], source: 'dashboard' });

  await t.test('an email becomes a ticket, and finishing the ticket drafts the reply', async () => {
    await local.receive(local.day.mail[0]);
    await eventually('The ticket', () => seen('ticket', /created.*Sunday hours/));
    const ticket = [...local.world.tasks.values()].find((x) => /Sunday hours/.test(x.name));
    await local.world.moveTicket(ticket.id, 'complete');
    await local.job('pm', 'recoverCompletionDrafts');
    await eventually('The draft reply', () => seen('email draft', /maya\.lin@harbor\.example/));
    assert.equal(local.records.some((r) => r.kind === 'email sent'), false, 'a reply is drafted, never sent');
  });

  await t.test('a request for time goes to the operator in chat', async () => {
    await local.receive(local.day.mail[1]);
    await eventually('The scheduling card', () => local.records.find((r) => r.kind === 'chat message' && /Jordan Reyes/.test(r.detail)));
  });

  await t.test('Life answers in chat', async () => {
    const { reply } = await chat('How did I sleep?', 'sleep');
    assert.match(reply, /^You slept \d+h/);
    assert.match(await chat('What is the capital of France?', 'sleep').then((r) => r.reply), /scripted answers/);
  });

  await t.test('Life\'s database opens to the operator\'s sign-in and to nobody signed out', async () => {
    const read = async (headers) => (await fetch(`http://127.0.0.1:${local.ports.database}/v1/projects/demo-rupert-life/databases/(default)/documents/signals`, { headers })).status;
    assert.equal(await read(await local.asOperator.life()), 200);
    assert.equal(await read({}), 403);
  });

  await t.test('a client data question crosses the Exchange to PM, reads the database and returns through Python', async () => {
    const { reply } = await chat(local.day.SALES, 'sales');
    assert.match(reply, /Harbor.*7,300,763.*Compass.*5,253,197/s);
    assert.ok(local.calls.some((r) => r.agent === 'exchange' && r.name === 'postCommand'), 'the Exchange carried it');
    assert.ok(local.calls.some((r) => r.agent === 'pm' && r.name === 'pmAnalytics'), 'PM answered it');
    for (const name of ['life', 'exchange']) assert.doesNotMatch(JSON.stringify(await local.dump(name)), /5,?253,?197|7,?300,?763/, `client rows were kept in ${name}`);
  });

  await t.test('a question about the groceries crosses the Exchange to Home, and only Life may ask it', async () => {
    assert.match((await chat("What's on the grocery list?", 'groceries')).reply, /grocery list is empty.*asked him through the Exchange/s);
    assert.ok(local.calls.some((r) => r.agent === 'home' && r.name === 'swarmSignal'), 'Home answered it');
    const asked = { commandId: 'c', type: 'HOME_QUERY', fromAgentId: 'rupert-life', payload: { ask: 'groceries' } };
    assert.equal((await local.post('home', 'swarmSignal', asked, { 'x-webhook-secret': 'wrong' })).status, 401);
    assert.equal((await local.post('home', 'house/recipes', { version: 1, kept: [], recipes: [] }, { authorization: `Bearer ${'x'.repeat(43)}` })).status, 401, 'recipes from a house he does not know');
  });

  await t.test('a setup code signs the kiosk in once, and what the child writes becomes an email', async () => {
    const code = await local.kioskCode(), kiosk = (fn, data, headers) => local.post('otto', fn, { data }, headers);
    const { status, body } = await kiosk('provisionDevice', { code });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal((await kiosk('provisionDevice', { code })).status, 403, 'a used code');
    const signedIn = await (await fetch(`http://127.0.0.1:${local.ports.ottoAuth}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=local`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: body.result.token, returnSecureToken: true }) })).json();
    const device = { authorization: `Bearer ${signedIn.idToken}` };
    const message = { operationId: randomUUID(), to: 'both', urgency: 'normal', method: 'chat', body: 'Can I have pizza tonight?' };
    assert.equal((await kiosk('notifyParents', message)).status, 401, 'nobody signed in');
    assert.equal((await kiosk('notifyParents', message, device)).body.result?.delivered, true);
    assert.equal((await kiosk('notifyParents', message, device)).status, 200, 'sent again');
    const sent = local.records.filter((r) => r.agent === 'otto' && r.kind === 'email sent');
    assert.equal(sent.length, 1, 'one email, however often it is sent');
    assert.match(`${sent[0].title}\n${sent[0].detail}`, /robin\.personal@example\.com, sam@example\.com.*pizza tonight/s);
    const read = async (path, headers) => (await fetch(`http://127.0.0.1:${local.ports.database}/v1/projects/demo-rupert-otto/databases/(default)/documents/${path}`, { headers })).status;
    assert.deepEqual([await read('scheduleV2/current', device), await read('scheduleV2/current', {}), await read('mailOperations', device)], [200, 403, 403]);
  });

  await t.test('Life changes the child\'s day on Otto, through the Exchange', async () => {
    const date = local.day.localDate(Date.now() + local.day.DAY), nudge = { text: 'Good luck tomorrow!', from: 'dad', context: 'free', date };
    assert.ok((await local.call('life', 'ottoGetSchedule')).baseline.frames.school);
    await local.call('life', 'ottoSendNudge', nudge);
    assert.match(JSON.stringify(await local.store('otto', 'nudges?pageSize=20')), /Good luck tomorrow!/);
    assert.ok((await local.call('life', 'ottoPreviewDay', { date })).phases.length > 3);
    assert.ok(local.calls.some((r) => r.agent === 'otto' && r.name === 'swarmSignal'), 'the Exchange carried it');
  });

  await t.test('waking up builds one morning card and pushes it', async () => {
    assert.equal((await local.wake()).wakeupDetected, true);
    await eventually('The morning push', async () => (await local.pushes()).find((p) => /Morning brief/.test(p.title)));
    assert.equal((await local.wake()).wakeupDetected, false, 'the second sync is not another wake-up');
    assert.equal((await local.pushes()).filter((p) => /Morning brief/.test(p.title)).length, 1);
    await local.job('life', 'lifeStatusHeartbeat');
    assert.doesNotMatch(JSON.stringify(await local.store('life', 'signalOutputs/workload')), /No wake for|no step records/, 'the health page no longer waits for a wake-up');
  });

  await t.test('every scheduled job runs', async () => {
    const jobs = [...local.jobs.values()].filter((j) => j.kind === 'schedule'), failed = [];
    assert.ok(jobs.length > 40, `${jobs.length} jobs`);
    await Promise.all(['exchange', 'home', 'life', 'otto', 'pm'].map(async (agent) => {
      for (const { name } of jobs.filter((j) => j.agent === agent)) await local.job(agent, name).then(() => UNCONFIGURED[name] && failed.push(`${name} ran without its settings`), (err) => { if (!UNCONFIGURED[name]?.test(err.message)) failed.push(`${agent} ${name}: ${err.message.slice(0, 400)}`); });
    }));
    assert.deepEqual(failed, []);
  });

  await t.test('PM\'s and Otto\'s status reach Life through the Exchange', async () => {
    const statuses = JSON.stringify(await local.store('exchange', 'commands?pageSize=300'));
    assert.match(statuses, /AGENT_STATUS_SUMMARY/);
    assert.match(JSON.stringify(await local.store('life', 'signalOutputs/workload')), /clickup_webhook/);
    assert.match(JSON.stringify(await local.store('life', 'signalOutputs/workload')), /rupert_otto/);
  });

  await t.test('every scheduled job is on its agent\'s report, and only those without their settings are broken', async () => {
    for (const name of ['homeStatusHeartbeat', 'ottoStatusHeartbeat', 'pmStatusHeartbeat', 'lifeStatusHeartbeat', 'sealedSweep']) await local.job([...local.jobs.values()].find((j) => j.name === name).agent, name);
    const agents = (await local.store('life', 'signalOutputs/workload')).fields.current.mapValue.fields.value.mapValue.fields.agents.mapValue.fields;
    const parts = Object.values(agents).flatMap((a) => a.mapValue.fields.components.arrayValue.values.map((c) => c.mapValue.fields)), report = JSON.stringify(parts);
    assert.deepEqual(parts.filter((c) => c.id.stringValue.startsWith('job:') && c.status.stringValue === 'red').map((c) => c.id.stringValue.slice(4)).sort(), Object.keys(UNCONFIGURED).sort());
    for (const { name } of [...local.jobs.values()].filter((j) => j.kind === 'schedule')) assert.match(report, new RegExp(`job:${name}"`));
  });

  await t.test('the web apps, the kiosk and the control page open, and only the control page can act', async () => {
    const page = await (await fetch(`http://127.0.0.1:${local.ports.kiosk}/`)).text();
    assert.match(page, new RegExp(`"childName":"Alex".*"emulators":{"firestore":${local.ports.database}`));
    assert.equal((await fetch(`http://127.0.0.1:${local.ports.kiosk}/alarm/tracks/pulsar.mp3`)).headers.get('content-type'), 'audio/mpeg');
    for (const port of [local.ports.web, local.ports.pmWeb, local.ports.control]) assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
    for (const [name, port] of [['life', local.ports.web], ['pm', local.ports.pmWeb]]) {
      const page = await fetch(`http://127.0.0.1:${port}/app.js`), text = await page.text();
      assert.match(page.headers.get('content-security-policy'), /connect-src 'self' http:\/\/127\.0\.0\.1/);
      for (const service of ['auth', 'firestore', 'functions']) assert.match(text, new RegExp(`${service}\\([^)]*\\)\\.useEmulator`), `${name} ${service}`);
      assert.doesNotMatch(text, /rupert\.test/);
    }
    const act = (origin) => fetch(`http://127.0.0.1:${local.ports.control}/do`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"what":"none"}' });
    assert.equal((await act('https://example.com')).status, 403);
    assert.equal((await act(`http://127.0.0.1:${local.ports.control}`)).status, 200);
  });

  await t.test('nothing left the computer, and no call went unanswered', async () => {
    assert.deepEqual(local.records.filter((r) => r.kind === 'refused').map((r) => r.title), []);
    const reply = await fetch(`http://127.0.0.1:${local.ports.world}/`, { headers: { 'x-local-url': 'https://example.com/', 'x-local-agent': 'life' } });
    assert.equal(reply.status, 503);
    assert.ok(seen('refused', /example\.com/));
  });

  await t.test('stopping cleans up, and it starts again from nothing', async () => {
    const { folder, ports } = local;
    await local.stop();
    assert.equal(existsSync(folder), false);
    assert.deepEqual((await Promise.all(Object.values(ports).map(listening))).filter(Boolean), []);
    local = await start({ port: Number(process.env.RUPERT_LOCAL_PORT || 4600), model: { kind: 'pretend' }, build: false, say: () => {} });
    assert.deepEqual(local.records.filter((r) => /ticket|draft|refused/.test(r.kind)), []);
    assert.match((await chat('How did I sleep?', 'again')).reply, /^You slept/);
  });
});
