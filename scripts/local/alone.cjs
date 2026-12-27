// Part of npm run test:local: each agent on his own, with no Exchange. His jobs run, he complains of nothing that isn't there,
// and he sends nothing to another agent. RUPERT_LOCAL_PORT works as in check.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { UNCONFIGURED, eventually } = require('./shared.cjs');
const { options, start } = require('./run.cjs');

async function alone(t, name) {
  const local = await start({ port: Number(process.env.RUPERT_LOCAL_PORT || 4600), model: { kind: 'pretend' }, build: false, only: [name], say: () => {} });
  t.after(() => local.stop());
  const jobs = [...local.jobs.values()].filter((j) => j.kind === 'schedule');
  // Twice, because an alarm waits for a second bad reading.
  for (let i = 0; i < 2; i++) for (const j of jobs) await local.job(name, j.name).catch(() => {});
  assert.ok(jobs.length > 3);
  assert.deepEqual(local.records.filter((r) => ['problem', 'refused'].includes(r.kind) && !UNCONFIGURED[r.title.replace(/ failed$/, '')]?.test(r.detail)).map((r) => `${r.title}: ${r.detail}`), []);
  assert.deepEqual(local.logs[name].filter((line) => /exchange|SWARM_/i.test(line) && !/node_modules/.test(line)), [], 'nothing about an Exchange');
  return local;
}

test('only the agents asked for start', () => {
  assert.deepEqual(options(['--only', 'life, pm']).only, ['life', 'pm']);
  assert.throws(() => options(['--only', 'lief']), /--only takes/);
});

test('Life alone answers, builds his morning card and reports only himself', async (t) => {
  const local = await alone(t, 'life');
  assert.match((await local.call('life', 'chatWithRupert', { message: 'How did I sleep?', sessionId: 'alone', history: [], source: 'dashboard' })).reply, /pretend answer/i);
  await local.wake();
  await eventually('The morning push', async () => (await local.pushes()).find((p) => /Morning brief/.test(p.title)));
  const { agents } = (await local.store('life', 'signalOutputs/workload')).fields.current.mapValue.fields.value.mapValue.fields;
  assert.deepEqual(Object.keys(agents.mapValue.fields), ['rupert_life']);
  assert.doesNotMatch(JSON.stringify(agents), /"stringValue":"(exchange|job:lifeHeartbeatWatchdog)"/);
  assert.deepEqual((await local.pushes()).filter((p) => /exchange|PM|Otto|Home/.test(p.title)), []);
  await assert.rejects(local.call('life', 'ottoGetSchedule'), /Otto isn't part of this Rupert/);
  assert.equal((await fetch(`http://127.0.0.1:${local.ports.web}/`)).status, 200);
});

test('PM alone turns an email into a ticket, and tells the operator himself when something breaks', async (t) => {
  const local = await alone(t, 'pm');
  await local.receive(local.day.mail[0]);
  await eventually('The ticket', () => local.records.find((r) => r.kind === 'ticket' && /Sunday hours/.test(r.title)));
  local.world.hooks = []; // ClickUp forgot PM's webhook
  for (let i = 0; i < 2; i++) await local.job('pm', 'pmStatusHeartbeat');
  await eventually('The alert in Google Chat', () => local.records.find((r) => r.kind === 'chat message' && /PM health RED — clickup_webhook/.test(r.detail)));
});

// No clock runs here, so anything that only a timer would finish fails this test.
test('PM takes a client from the first email to "it is live", with no waiting for a timer', async (t) => {
  const local = await start({ port: Number(process.env.RUPERT_LOCAL_PORT || 4600), model: { kind: 'pretend' }, build: false, only: ['pm'], say: () => {} });
  t.after(() => local.stop());
  const list = '300000002', from = local.day.mail[0].from;
  const records = (kind, about) => local.records.filter((r) => r.kind === kind && about.test(`${r.title} ${r.detail}`));
  const card = (about) => records('chat message', about).at(-1);
  const drafts = () => records('email draft', /maya\.lin@harbor\.example/).length;
  await local.call('pm', 'manageTicketStatuses', { action: 'save', listId: list, draftOn: ['working', 'live'],
    statuses: [['to do', 'waiting'], ['in progress', 'working'], ['validate', 'ready'], ['complete', 'live']].map(([status, meaning]) => ({ status, meaning })) });

  const first = await local.receive({ from, subject: local.day.mail[0].subject, body: `${local.day.mail[0].body}\n\nCould we also find 30 minutes on Thursday afternoon to go over it?` });
  const asked = await eventually('The scheduling card', () => card(/You're free/));
  const ticket = await eventually('The ticket', () => [...local.world.tasks.values()].find((x) => /Sunday hours/.test(x.name)));
  const { meetingId, text } = { meetingId: /Meeting ID: (\w+)/.exec(asked.detail)[1], text: asked.detail };

  await local.call('pm', 'chatWithRupert', { message: '1', sessionId: 'journey', history: [{ role: 'assistant', content: text }] });
  await eventually('The email offering the time', () => drafts() === 1);
  await eventually('Word that the time is held', () => card(/Held 1 slot/));
  const hold = await eventually('The hold', () => [...local.world.calendar.work.values()].find((e) => /^HOLD/.test(e.summary)));

  await local.receive({ from, subject: `Re: ${first.payload.headers.find((h) => h.name === 'Subject').value}`, body: 'That time works!', threadId: first.threadId });
  assert.match((await eventually('The client\'s answer in chat', () => card(/answered your offer/))).detail, /"That time works!"[^]*"invite 1"/);

  const { start: { dateTime: slotStart }, end: { dateTime: slotEnd } } = hold;
  await local.call('pm', 'bookMeetingSlot', { meetingId, slotIndex: 1, slotStart, slotEnd });
  await eventually('The meeting, without its hold', () => { const on = [...local.world.calendar.work.values()].filter((e) => Date.parse(e.start?.dateTime) === Date.parse(slotStart)); return on.length === 1 && !/^HOLD/.test(on[0].summary); });
  await eventually('The email confirming it', () => drafts() === 2);

  await local.world.moveTicket(ticket.id, 'in progress');
  await eventually('The reply that work is under way', () => drafts() === 3, 20);
  await local.world.moveTicket(ticket.id, 'complete');
  await eventually('The reply that it is live', () => drafts() === 4, 20);

  const { tickets } = await local.call('pm', 'managePipeline', { action: 'view' });
  const mine = tickets.filter((x) => /maya\.lin/.test(x.clientEmail));
  assert.deepEqual(mine.map((x) => [x.taskId, x.openDrafts.map((d) => d.type)]), [[ticket.id, ['meeting offer', 'meeting', 'in progress', 'complete']]]);
  assert.deepEqual(records('email sent', /./), [], 'nothing is sent by itself');
  assert.deepEqual(records('problem', /./).map((r) => `${r.title}: ${r.detail}`), []);
});

test('Home alone runs his jobs', async (t) => { await alone(t, 'home'); });

test('Otto alone signs his kiosk in and emails the parents', async (t) => {
  const local = await alone(t, 'otto');
  const { status, body } = await local.post('otto', 'provisionDevice', { data: { code: await local.kioskCode() } });
  assert.equal(status, 200, JSON.stringify(body));
  const signedIn = await (await fetch(`http://127.0.0.1:${local.ports.ottoAuth}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=local`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: body.result.token, returnSecureToken: true }) })).json();
  const message = { operationId: randomUUID(), to: 'both', urgency: 'normal', method: 'chat', body: 'Can I have pizza tonight?' };
  assert.equal((await local.post('otto', 'notifyParents', { data: message }, { authorization: `Bearer ${signedIn.idToken}` })).body.result?.delivered, true);
  assert.ok(local.records.some((r) => r.agent === 'otto' && r.kind === 'email sent'));
});
