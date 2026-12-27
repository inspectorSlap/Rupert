const test = require('node:test');
const assert = require('node:assert/strict');

test('Exchange checks credentials and sender before storing status and routing alerts', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.PUSH_SINK = 'emulator';
  const {db,admin} = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const {COL} = require('../lib/firestore/collections');
  const {handleSwarmSignal,bindPrivateSubscriber} = require('../lib/swarm/signal');
  const {SignalReader} = require('../lib/signals/reader');
  const send = (type, payload, key='current', fromAgentId='rupert-pm') =>
    handleSwarmSignal({type,payload,fromAgentId}, ['current','previous'], key);
  await db.doc('devices/primary').set({fcmToken:'fixture'});
  const pm = {sourceAgent:'rupert_pm',sequenceNumber:0,severity:'critical',summary:'Fixture alert'};
  assert.equal((await send('AGENT_ALERT',pm,'wrong')).error,'Unauthorized');
  assert.equal((await db.collection(COL.agent_alerts).get()).size,0);
  assert.equal((await send('BOOKING_CONFIRMED',{},'current','rupert-home')).ok,false);
  // Synthetic unsupported commands are refusal probes, not an approval protocol.
  for (const type of ['RUN_PYTHON', 'CHAT_TOOL', 'READ_HRV']) {
    const result = await send(type, {source: 'dashboard', approved: true});
    assert.equal(result.ok, false);
    assert.match(result.error, /Unhandled type/);
  }
  const queue = db.collection(COL.tick_queue);
  const pushes = db.collection('_capturedPush');
  assert.equal((await queue.get()).size,0);
  assert.equal((await pushes.get()).size,0);
  const alert = {origin:'pm', title:'Fixture', detail:'Review', severity:'warning'};
  assert.equal((await send('OPERATOR_ALERT',alert,'wrong')).ok,false);
  assert.equal((await queue.get()).size,0);
  assert.equal((await send('OPERATOR_ALERT',alert)).ok,true);
  const queued = await queue.get();
  assert.equal(queued.size,1);
  assert.equal(queued.docs[0].get('source.id'),'pm-system-alert');
  assert.equal((await pushes.get()).size,0);
  const header = {sealedId:'fixture/notice', kind:'fixture', from:'rupert-pm', version:3, expiresAt:'2030-01-01T00:00:00Z'};
  const note = db.collection(COL.sealedNotes).doc('fixture_notice');
  assert.equal((await send('SEALED_READY',header,'wrong')).error,'Unauthorized');
  for (const invalid of [{...header,version:'x'}, {...header,from:'rupert-pr'}, {...header,from:'unknown'}]) {
    assert.deepEqual(await send('SEALED_READY',invalid),{ok:false,error:'SEALED_READY payload is malformed'});
  }
  assert.equal((await note.get()).exists,false);
  assert.deepEqual(await send('SEALED_READY',{...header,extra:'discard me'}),{ok:true});
  const {notedAt,...saved} = (await note.get()).data();
  assert.equal(new Date(notedAt).toISOString(),notedAt);
  assert.deepEqual(saved,header);

  let calls=0;
  bindPrivateSubscriber(async () => { calls++; return {ok:true}; });
  assert.deepEqual(await send('SEALED_READY',{...header,version:4},'previous'),{ok:true});
  assert.equal((await note.get()).get('version'),4);
  assert.equal((await send('DEVSWARM_STATUS',{})).ok,false);
  assert.equal(calls,0);
  assert.equal((await send('DEVSWARM_STATUS',{},'current','rupert-dev')).ok,true);
  assert.equal(calls,1);
  const attention = {bigEmails:[{subject:'Synthetic project',senderEmail:'test@example.invalid'}]};
  assert.equal((await send('AGENT_STATUS_SUMMARY',{...pm,attention},'previous')).ok,true);
  assert.deepEqual((await SignalReader.current('workload')).value.agents.rupert_pm.attention,attention);
  assert.equal((await SignalReader.current('workload')).value.agents.rupert_pm.sequenceNumber,0);
  assert.equal((await send('AGENT_ALERT',pm)).ok,true);
  assert.equal((await db.collection(COL.agent_alerts).get()).size,1);
  assert.equal((await db.collection('_capturedPush').get()).size,1);
});
