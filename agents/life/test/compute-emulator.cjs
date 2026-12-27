const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

test('one-shot compute service has no shared files, child processes or network', async () => {
  async function invoke(key) {
    const code = `import os, socket, time
path = "/tmp/fixture-marker"
assert not os.path.exists(path)
open(path, "w").write(inputs["key"])
time.sleep(0.15)
assert open(path).read() == inputs["key"]
assert os.getuid() != 0
assert "TEST_PARENT_VALUE" not in os.environ
for fn in [socket.socket, os.fork]:
    try:
        fn()
    except PermissionError:
        continue
    raise AssertionError("expected denial")
result = inputs["key"]`;
    const request = JSON.stringify({ code, inputs: { key } });
    const client = `import http.client, json, subprocess, sys, time
svc = subprocess.Popen([sys.executable, "server.py"])
for _ in range(100):
    try:
        c=http.client.HTTPConnection('127.0.0.1',8080,timeout=8)
        c.connect()
        break
    except ConnectionRefusedError:
        time.sleep(.05)
c.request("POST","/runInline",sys.argv[1],{"Content-Type":"application/json"})
reply=c.getresponse()
assert reply.status == 200
print(reply.read().decode())
assert svc.wait(timeout=5)==0`;
    const started = Date.now();
    const { stdout } = await run(
      'docker',
      [
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,size=64m',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--memory=1g',
        '--cpus=1',
        '--pids-limit=64',
        '-e',
        'TEST_PARENT_VALUE=fixture',
        'rupert-life-compute:local',
        'python',
        '-c',
        client,
        request,
      ],
      { timeout: 20000 },
    );
    const reply = JSON.parse(stdout);
    assert.equal(reply.ok, true, JSON.stringify(reply.logs));
    assert.equal(reply.result, key);
    return Date.now() - started;
  }
  const pair = await Promise.all([invoke('a'), invoke('b')]);
  console.log('Local Docker wall times (ms)', pair, await invoke('c'));
});

test('Life logs source without inputs and never trusts proposal or database approval alone', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.SANDBOX_URL = 'https://synthetic.invalid';
  process.env.LOCAL_ID_TOKEN = 'test';
  const { admin, db } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { seedCode, syncSeedScripts } = require('../lib/analysis/library');
  const { runAnalysis } = require('../lib/analysis/runner');
  const client = require('../lib/platform/sandbox-client');
  const count = require('./helpers/python.cjs')(t);
  await syncSeedScripts();
  const id = 'personal-baselines-v1';
  const ref = db.doc('sandboxScripts/' + id);
  const altered = (await ref.get()).get('code') + ' ';
  await ref.update({ code: altered, codeHash: client.digest(altered) });
  // The release's own code runs, never the altered copy.
  assert.equal(client.digest((await client.approvedScript(id)).code), client.digest(seedCode(id)));
  await ref.update({ status: 'inactive' });
  await assert.rejects(runAnalysis(id), /approval/);
  await assert.rejects(client.runScript(id), /approval/);
  await client.registerScript('pending', 'result=1', 'sample');
  await db.doc('sandboxScripts/pending').set({ code: 'result=1', status: 'active' });
  await assert.rejects(client.runScript('pending'), /approval/);
  assert.equal(count(), 0);
  const code = '#' + 'x'.repeat(120000) + '\nresult=len(inputs["days"])';
  const reply = await client.runInlinePython(code, { days: ['fixture-private'] }, 10, {
    surface: 'fixture',
    turn: 'turn-1',
  });
  assert.equal(reply.result, 1);
  const rows = await db.collection('sandboxRuns').get();
  assert.equal(rows.size, 1);
  const record = rows.docs[0].data();
  assert.equal(record.code, code);
  assert.equal(record.codeHash, client.digest(code));
  assert.equal(record.agent, 'rupert-life');
  assert.equal(record.turn, 'turn-1');
  assert.deepEqual(record.sources, [{ name: 'days', rows: 1 }]);
  assert.ok(!JSON.stringify(record).includes('fixture-private'));
  assert.equal((await client.runInlinePython('while True: pass', {}, 1)).ok, false);
});
