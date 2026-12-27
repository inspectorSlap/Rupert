const {test}=require('node:test');
const assert=require('node:assert/strict');
test('Life threshold to native tick, severity floor, card and capture',async t=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||'',/^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT='demo-rupert-local';
  process.env.PUSH_SINK='emulator';
  const {db,admin}=require('../lib/firestore/admin');
  t.after(()=>admin.app().delete());
  t.mock.method(globalThis,'fetch',async()=>{throw Error('No external calls')});
  const {bindLifeModel}=require('../lib/platform/lens-call');
  const {runSignalProcessor}=require('../lib/signals/processor');
  const {getUnprocessedItems}=require('../lib/brain/queue');
  const {tickQueueFast}=require('../lib/index');
  const {DATA_MONITOR_TEMPLATE}=require('../lib/scripts/data-monitor');
  await db.doc('devices/primary').set({fcmToken:'synthetic'});
  let calls=0;
  bindLifeModel(async(surfaceId,req)=>{
    calls++;
    assert.equal(surfaceId,'life.brain-tick-item-v1');
    const tool=req.tools.find(x=>x.name==='report_insights');
    assert.equal(tool.input_schema.properties.insights.items.properties.reasoning.type,'string');
    return {ok:true,surfaceId,model:req.model,correlationId:req.correlationId,usage:{input_tokens:1,output_tokens:1},
      stop_reason:'tool_use',content:[{type:'tool_use',name:tool.name,id:'synthetic',input:{
        insights:[{title:'Synthetic reading '+calls,message:'Synthetic threshold crossed',category:'environment',
          reasoning:'fixture',priority:3,channel:'brief'}]}}]};
  });
  const monitor=()=>runSignalProcessor({force:true,scriptOnly:true});
  const script=db.doc('scripts/fixture');
  const signal=db.doc('signals/fixture');
  const reading=value=>db.doc('adapterState/noaa-kp').set({lastReading:{value}});
  await signal.set({status:'active',name:'Fixture',triggerType:'poll',scriptIds:['fixture'],dataSources:[]});
  const rule={id:'peak',label:'Test peak',dataPoint:'noaa-kp',fireWhen:'>=',fireValue:6,clearWhen:'<=',clearValue:3,sustainMinutes:0};
  for(const severity of ['info','warning']){
    await script.set({...DATA_MONITOR_TEMPLATE,ownerId:'fixture',thresholds:[{...rule,severity}]});
    await reading(2);
    assert.equal((await monitor()).ran,1);
    assert.equal((await getUnprocessedItems()).length,0);
    await reading(7);
    assert.equal((await monitor()).ran,1);
    assert.equal((await monitor()).ran,1);
    const pending=await getUnprocessedItems();
    assert.equal(pending.length,1);
    assert.equal(pending[0].severity,severity);
    assert.equal(pending[0].payload.firedRules[0].value,7);
    const data=await db.collection('tick_queue').doc(pending[0].id).get();
    await tickQueueFast.run({params:{id:data.id},data});
    assert.equal((await getUnprocessedItems()).length,0);
    assert.equal((await db.collection('feed').get()).size,calls);
    assert.equal((await db.collection('_capturedPush').get()).size,severity==='warning'?1:0);
  }
  assert.equal(calls,2);
});