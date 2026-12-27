const { test } = require('node:test');
const assert = require('node:assert/strict');
test('contract re-registration preserves prices and does not advance an unchanged revision', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
  process.env.APERTURE_ENDPOINT='https://fixture.invalid';
  process.env.APERTURE_TOKEN='synthetic';
  process.env.APERTURE_RUN_MODE='eval';
  const { publishContract } = require('../lib/aperture/contract-publisher');
  const { db } = require('../lib/firestore/admin');
  t.after(() => db.terminate());
  const contract = {agentId:'rupert-swarm',pricing:{example:1},surfaces:[],routings:[]};
  const rendered = {contract, contentHash:'fixture', templatePath:'example'};
  let posts=0;
  t.mock.method(global,'fetch',async (url,req) => {
    assert.equal(url,'https://fixture.invalid/aperture/contract');
    assert.equal(req.headers['x-aperture-run-mode'],'eval');
    assert.deepEqual(JSON.parse(req.body),contract);
    posts++;
    return new Response('ok');
  });
  const a=await publishContract(rendered);
  const b=await publishContract(rendered);
  assert.equal(a.changed,true);
  assert.equal(b.changed,false);
  assert.equal(a.version,b.version);
  assert.equal(posts,2);
});
