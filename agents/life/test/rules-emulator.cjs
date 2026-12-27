const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('Life rules keep raw inputs, device writes, scripts and approvals closed', async (t) => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const project = (process.env.GCLOUD_PROJECT = 'demo-rupert-local');
  const { db, admin } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const email = 'operator@example.invalid';
  const content = readFileSync(join(__dirname, '../firestore.rules.template'), 'utf8').replace(
    '__OPERATOR_EMAIL__',
    email,
  );
  const base = 'http://' + host;
  const r = await fetch(base + '/emulator/v1/projects/' + project + ':securityRules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
  });
  assert.equal(r.status, 200);
  const { createMockUserToken } = require('@firebase/util');
  const google = { email, email_verified: true, firebase: { sign_in_provider: 'google.com', identities: {} } };
  const callers = {
    'the operator through Google': google,
    'an unverified address': { ...google, email_verified: false },
    'a password sign-in': { ...google, firebase: { ...google.firebase, sign_in_provider: 'password' } },
    'an unverified password sign-up': {
      ...google, email_verified: false, firebase: { ...google.firebase, sign_in_provider: 'password' },
    },
    'another Google account': { ...google, email: 'other@example.invalid' },
    'a signed-out caller': null,
  };
  for (const [doc, read, write] of [
    ['signalOutputs/hrv', 200, 403],
    ['hrvReadings/raw', 403, 403],
    ['devices/primary', 200, 403],
    ['settings/display', 200, 200],
    ['sandboxScripts/example', 403, 403],
    ['sandboxRuns/example', 403, 403],
  ]) {
    await db.doc(doc).set({ fixture: true });
    for (const [caller, claims] of Object.entries(callers)) {
      const headers = claims
        ? { authorization: 'Bearer ' + createMockUserToken({ sub: 'fixture', ...claims }, project) }
        : {};
      for (const [method, status] of [
        ['GET', read],
        ['PATCH', write],
      ]) {
        const url = base + '/v1/projects/' + project + '/databases/(default)/documents/' + doc;
        const res = await fetch(url, {
          method,
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: method === 'PATCH' ? '{"fields":{}}' : undefined,
        });
        assert.equal(res.status, claims === google ? status : 403, method + ' ' + doc + ' by ' + caller);
      }
    }
  }

  process.env.BRIDGE_APP_SECRET = 'synthetic';
  process.env.PUSH_SINK = 'capture';
  const { registerDevice } = require('../lib/index');
  const register = async (token, authorization) => {
    let status;
    await registerDevice({ method:'POST', headers:{authorization},
      body:{fcmToken:token,deviceModel:'fixture',fixture:false} },
      {sendStatus(code){status=code;}});
    return status;
  };
  assert.equal(await register('bad'),401);
  assert.equal(await register('', 'Bearer synthetic'),400);
  for (const token of ['initial','rotated'])
    assert.equal(await register(token, 'Bearer synthetic'),204);
  assert.equal(await register('bad','Bearer wrong'),401);
  const device = await db.doc('devices/primary').get();
  assert.equal(device.get('fixture'),true);
  assert.equal(device.get('fcmToken'),'rotated');
  await require('../lib/comms/push').sendOperatorPush('Test','Token rotation');
  const pushes = await db.collection('_capturedPush').get();
  assert.ok(pushes.docs.some(d => d.get('message.token') === 'rotated'));

  const { completeSync } = require('../lib/index');
  const complete = async (body, authorization = 'Bearer synthetic') => {
    let status;
    await completeSync({ method:'POST', headers:{authorization}, body }, {sendStatus(code){status=code;}});
    return status;
  };
  const report = (sources, hadError = false) => ({ sources, hadError });
  assert.equal(await complete(report({}), 'Bearer wrong'),401);
  for (const bad of [undefined, {sources:{}}, report({body:{status:'fine'}}), report({'a.b':{status:'ok'}})])
    assert.equal(await complete(bad),400);
  assert.equal((await db.doc('devices/primary').get()).get('lastFullSyncAt'),undefined);
  assert.equal(await complete(report({location:{status:'error',error:'gone'}},true)),204);

  // A refresh asks the phone, then waits for this report instead of running out its limit.
  await db.doc('devices/primary').update({ lastFullSyncAt: new Date(Date.now() - 3600e3) });
  const { requestAndWaitForBridgeSync } = require('../lib/health/sync');
  const waiting = requestAndWaitForBridgeSync(20000);
  const sources = { health:{status:'ok',detail:null}, prusa:{status:'skipped',reason:'away'} };
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await complete(report(sources)),204);
  assert.deepEqual(await waiting,{status:'synced',sources});
  const synced = await db.doc('devices/primary').get();
  assert.equal(synced.get('fcmToken'),'rotated');
  assert.equal(synced.get('lastSyncHadError'),false);
  assert.deepEqual(synced.get('lastSyncSources'),sources);
});
