// Inspect built exports in separate processes. No handlers are called.
const fs = require('node:fs');
const { join, resolve, delimiter } = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = resolve(process.argv[2]);
const read = (f) => JSON.parse(fs.readFileSync(join(root, f), 'utf8'));
const report = read('review.json');
const exchange = report.exchangeAccount;
const inspect = () => {
  const assert = require('node:assert/strict');
  require('node:net').Socket.prototype.connect = () => {
    throw Error('Network disabled during discovery');
  };
  const api = require(process.cwd());
  const agent = process.env.CHECK_AGENT;
  const list = Object.entries(api).filter(([, fn]) => fn?.__endpoint);
  assert(list.length);
  const secrets = new Set();
  for (const [name, fn] of list) {
    const e = fn.__endpoint;
    const identity = e.serviceAccountEmail ?? e.serviceAccount;
    if (agent === 'home' && name === 'costCap') assert.match(identity, /^cost-cap@/);
    else assert.equal(identity, process.env.CHECK_ACCOUNT, name + ' would not run as the account you named');
    for (const binding of e.secretEnvironmentVariables || []) secrets.add(binding.key);
  }
  if (agent === 'life' || agent === 'pm') {
    // Only the Exchange's account may call these. Where no such account is named, PM has no such function, and Life has none
    // or one that refuses everybody.
    const fn = agent === 'life' ? api.lifePmCompute : api.pmAnalytics;
    if (fn) assert.deepEqual(fn.__endpoint.httpsTrigger.invoker, [process.env.CHECK_EXCHANGE || 'private']);
    else assert(!process.env.LIFE_PM_ANALYTICS && !process.env.PM_EXCHANGE_INVOKER, 'Client data questions are on without their function');
    if (agent === 'life' && process.env.RUPERT_PUBLISH_CONTRACT === 'true') {
      assert(api.apertureSeedSwarmContract && api.apertureRefreshSwarmContract);
    }
  }
  process.stdout.write(
    '\nIAM_RESULT ' + JSON.stringify({ exports: list.length, secrets: [...secrets].sort() }) + '\n',
    () => process.exit(0),
  );
};
const results = {};
const packaged = ['life', 'pm', 'exchange', 'home', 'otto'].filter((n) => fs.existsSync(join(root, n)));
assert(packaged.length, 'Nothing was packaged');
for (const name of packaged) {
  const { project, account } = read(name + '/target.json');
  const cwd = join(root, name, 'functions');
  const dev = resolve(__dirname, '../agents', name);
  const env = {
    PATH: process.env.PATH,
    GCLOUD_PROJECT: project,
    FIREBASE_CONFIG: JSON.stringify({ projectId: project }),
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:1',
    CHECK_AGENT: name,
    CHECK_ACCOUNT: account,
    CHECK_EXCHANGE: exchange ?? '',
    NODE_PATH: [join(dev, 'functions/node_modules'), join(dev, 'node_modules')].join(delimiter),
  };
  const load = (args, extra) => {
    let output;
    try {
      output = execFileSync(process.execPath, [...args, '-e', '(' + inspect.toString() + ')()'], {
        cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000, stdio: 'pipe',
      });
    } catch (e) {
      fs.writeFileSync(join(root, name + '-discovery.log'), e.stderr || '', { mode: 0o600 });
      throw Error(name + ' discovery failed. Review the private discovery log.');
    }
    return JSON.parse(output.split('\n').find((l) => l.startsWith('IAM_RESULT ')).slice(11));
  };
  // As the Firebase CLI reads it, which is what gets deployed: it doesn't pass the settings on, only this one.
  results[name] = load([], { FUNCTIONS_CONTROL_API: 'true' });
  // As Google Cloud then runs it.
  assert.deepEqual(load(['--env-file=.env.' + project], { K_SERVICE: name }), results[name], name + ' runs differently from how it deploys');
  console.log(name, results[name].exports, 'exports checked');
}
fs.writeFileSync(join(root, 'bindings.json'), JSON.stringify(results, null, 2), { mode: 0o600 });
console.log('Pending configuration items', report.pending.length, 'Live IAM untested');
