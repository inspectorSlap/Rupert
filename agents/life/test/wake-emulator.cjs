const test = require('node:test');
const assert = require('node:assert/strict');

test('phone movement confirms sleep and dispatches one morning brief through the Firestore handler', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.SANDBOX_URL = 'https://synthetic.invalid';
  process.env.LOCAL_ID_TOKEN = 'test';
  process.env.PUSH_SINK = 'emulator';
  const {admin, db} = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const localFetch = globalThis.fetch, sent = [];
  const attempts = require('./helpers/python.cjs')(t);
  t.mock.method(require('../lib/exchange/se-client'), 'sendCommand', async type => { sent.push(type); throw Error('Offline fixture'); });
  t.mock.method(require('../lib/skills/always'), 'alwaysSkills', async () => '');
  const {RAW} = require('../lib/signals/raw-collections');
  const {COL} = require('../lib/firestore/collections');
  delete process.env.K_SERVICE;
  process.env.BRIDGE_APP_SECRET = 'fixture-secret';
  const {tickQueueLong, ingestHealth} = require('../lib/index');
  const {bindLifeModel} = require('../lib/platform/lens-call');
  const {etDayBounds} = require('../lib/signals/derive/daily');
  const date = '2025-06-03';
  assert.equal(etDayBounds(date).start.toISOString(), date+'T00:00:00.000Z');
  const writers = [];
  bindLifeModel(async (id, req) => {
    const name = req.toolChoice?.name || 'finish';
    if (id === 'life.monthly-summary-v1') return {ok:true,correlationId:req.correlationId,
      content:[{type:'tool_use',name:'report_summary',input:{title:'Monthly summary',sections:[{heading:'Sample',body:'Fixture'}],script_proposal:{id:''}}}]};
    if (name === 'write_card') writers.push(id);
    return {ok:true, correlationId:req.correlationId, usage:{}, stop_reason:'tool_use',
      content:[{type:'tool_use',id:'test',name,input:name === 'write_card'
        ? {opening_line:'Synthetic morning',body_markdown:'Fixture day',questions:[]}
        : {finding:'Fixture',evidence:[],today:'Fixture',confidence:'low',open_questions:[],ask_operator:null}}]};
  });
  await db.doc('devices/primary').set({fcmToken:'synthetic'});
  await db.collection(RAW.sleepSessions).doc(date).set({
    sessionDate:date,startTime:date+'T00:00:00Z',endTime:date+'T08:00:00Z',totalDurationMinutes:480
  });
  const server = require('node:http').createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    req.body = JSON.parse(Buffer.concat(chunks).toString());
    res.status = code => {res.statusCode = code; return res;};
    res.json = value => res.end(JSON.stringify(value));
    await ingestHealth(req,res);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  const sync = async (count, token = 'fixture-secret') => {
    const result = await localFetch('http://127.0.0.1:'+server.address().port+'/',{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({deviceId:'synthetic',sessionDate:date,stepRecords:[{
        origin:'com.android.healthconnect.phone.fixture',start:date+'T08:01:00Z',end:date+'T08:02:00Z',count
      }]})
    });
    assert.equal(result.status,token === 'fixture-secret' ? 200 : 401);
    return (await result.json()).wakeupDetected;
  };
  await sync(10,'wrong');
  assert.equal((await db.collection(RAW.rawHealthIngests).get()).empty,true);
  assert.equal(await sync(9),false);
  assert.equal(await sync(10),true);
  assert.equal(await sync(10),false);
  const ref = db.collection(COL.tick_queue).doc('wake-'+date);
  const after = await ref.get();
  assert.equal(after.get('status'),'queued');
  const event = {params:{id:ref.id},data:{after}};
  await tickQueueLong.run(event);
  const settled = await ref.get();
  assert.equal(settled.get('status'),'done',settled.get('error'));
  await tickQueueLong.run(event);
  const brief = await db.collection(COL.morningBrief).doc(date).get();
  assert.equal(brief.get('meta.source'),'writer');
  assert.equal(brief.get('meta.openingLine'),'Synthetic morning');
  assert.deepEqual(writers,['life.morning-brief-v3']);
  const captured = await db.collection('_capturedPush').get();
  assert.equal(captured.size,2);
  for (const title of ['Rupert — Morning brief','Rupert — Monthly summary']) {
    assert.equal(captured.docs.filter(d => d.get('message.notification.title') === title).length,1);
  }
  assert.equal(attempts(),4);

  // No Otto has reported in, so the morning asked him nothing and calls nothing missing.
  assert.equal(sent.includes('OTTO_ADMIN'),false);
  assert.equal(brief.get('v3.gather.data.household.ottoInUse'),false);
  assert.equal(JSON.stringify(brief.get('v3.gather.data.errors')).includes('kiosk'),false);

  // A morning when the two HRV averages cross is recorded like any other.
  const {findLeads} = require('../lib/miner/leads');
  const {savePhase,loadPhase} = require('../lib/miner/record');
  const points = values => ({label:'HRV',signal:'hrv',unit:'ms',points:values.map((v,i) => ['2025-06-0'+(1+i),v])});
  const leads = findLeads(brief.get('v3.gather.data'),{hrv7:points([104,102,97]),hrv30:points([100,100,100])});
  assert.ok(leads.some(l => l.id === 'trend:hrv-cross'));
  await savePhase(date,'leads',{ok:true,at:date,durationMs:0,data:leads,error:null});
  assert.deepEqual((await loadPhase(date,'leads')).data.map(l => l.id),leads.map(l => l.id));
});
