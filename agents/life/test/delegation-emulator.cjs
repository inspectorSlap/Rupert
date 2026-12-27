const test = require('node:test');
const assert = require('node:assert/strict');
test('delegated compute requires authenticated PM, an approved release and Life decision', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.SANDBOX_URL = 'https://synthetic.invalid';
  process.env.LOCAL_ID_TOKEN = 'test';
  const { admin, db } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { handlePmCompute } = require('../lib/platform/pm-compute');
  const { digest } = require('../lib/platform/sandbox-client');
  const count = require('./helpers/python.cjs')(t);
  const code =
    'def run(inputs, ctx):\n    return {"count":len(inputs["items"]), "private": inputs["items"]}';
  const scriptId = 'fixture-count';
  const approvals = require('../lib/platform/approved-scripts.json');
  approvals[scriptId] = { sha256: digest(code), dataSources: {} };
  t.after(() => delete approvals[scriptId]);
  await db.doc('sandboxScripts/' + scriptId).set({ status: 'active', code });
  const req = {
    scriptId,
    requestId: require('node:crypto').randomUUID(),
    inputs: { items: ['private fixture'] },
  };
  const allow = async () => ({ fields: ['count'] });
  await assert.rejects(handlePmCompute('rupert-home', req, allow), /identity/);
  await assert.rejects(handlePmCompute('rupert-pm', { ...req, approved: true }, allow));
  await assert.rejects(
    handlePmCompute('rupert-pm', req, async () => null),
    /approval/,
  );
  await assert.rejects(handlePmCompute('rupert-pm',req,async()=>{
    const changed=code+' ';
    approvals[scriptId].sha256=digest(changed);
    await db.doc('sandboxScripts/'+scriptId).update({code:changed});
    return {fields:['count']};
  }), /changed since decision/);
  approvals[scriptId].sha256=digest(code);
  await db.doc('sandboxScripts/'+scriptId).update({code});
  assert.equal(count(), 0);
  assert.deepEqual(await handlePmCompute('rupert-pm', req, allow), { count: 1 });
  assert.equal(count(), 1);
  const record = (await db.collection('sandboxRuns').get()).docs[0].data();
  assert.equal(record.agent, 'rupert-pm');
  assert.ok(!JSON.stringify(record).includes('private fixture'));
});
