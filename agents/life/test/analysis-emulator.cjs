const test = require('node:test');
const assert = require('node:assert/strict');

test('signal outputs feed the Life analysis library and the result history', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.SANDBOX_URL = 'https://synthetic.invalid';
  process.env.LOCAL_ID_TOKEN = 'test';
  const {admin, db} = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const {publishSignalOutput} = require('../lib/signals/outputs');
  const {SignalReader} = require('../lib/signals/reader');
  const {runScheduledAnalyses, freshAnalysisResults} = require('../lib/analysis/runner');
  const {fetchDataSources} = require('../lib/analysis/inputs');
  const attempts = require('./helpers/python.cjs')(t);
  const now=Date.now(); // read once: a run across midnight would give two nights the same date
  const day = i => new Date(now - i*86400000).toISOString().slice(0,10);
  const today=day(0);
  for(let i=0;i<36;i++){
    const date=day(i);
    await publishSignalOutput('sleep',date,{totalDurationMinutes:440-i,sleepScore:90-i%8,
      startTime:date+'T01:00:00Z',endTime:date+'T08:00:00Z'},{sources:['fixture']});
  }
  assert.equal((await SignalReader.current('sleep')).key,today);
  const inputs=await fetchDataSources({sleepSessions:60});
  assert.equal(inputs.sleepSessions.length,36);
  assert.equal(inputs.sleepSessions[0].date,today);
  const results=await runScheduledAnalyses('wake');
  assert.equal(attempts(),4);
  assert.equal(results.length,4);
  for(const r of results){
    assert.equal(r.ok,true,r.error);
    const doc=db.doc('analysisResults/'+r.scriptId);
    assert.equal((await doc.get()).get('current.ranAt'),r.ranAt);
    assert.equal((await doc.collection('runs').get()).size,1);
  }
  assert.equal(results.find(r=>r.scriptId==='personal-baselines-v1').detail.metrics.totalDurationMinutes.n,35);
  assert.equal(results.find(r=>r.scriptId==='trends-v1').detail.metrics.totalDurationMinutes.d30.perWeek,7);
  assert.equal((await freshAnalysisResults()).length,4);
});
