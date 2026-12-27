// scripts/agent-keys.mjs against a stand-in gcloud and exchange: what it changes, what it refuses, and that no key leaks.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');

const EXAMPLE = require('../../credentials.example.json');
/** An installation file, as docs/credentials.md describes it. */
const INSTALLATION = {
  exchangeUrl: 'https://exchange.example.invalid',
  agents: {
    life: { project: 'example-life', account: 'life@example-life.iam.gserviceaccount.com', gcloud: 'personal', deploy: 'ship life' },
    pm: { project: 'example-pm', account: 'pm@example-pm.iam.gserviceaccount.com', gcloud: 'work' },
    home: { project: 'example-home', account: 'home@example-home.iam.gserviceaccount.com', gcloud: 'personal' },
    otto: { project: 'example-otto', account: 'otto@example-otto.iam.gserviceaccount.com', gcloud: 'personal' },
    exchange: { project: 'example-exchange', account: 'exchange@example-exchange.iam.gserviceaccount.com', gcloud: 'personal', deploy: 'ship exchange' },
  },
  registrations: { 'rupert-life': { webhookUrl: 'https://life.example.invalid/hook' }, 'rupert-pm': { webhookUrl: 'https://pm.example.invalid/hook' } },
  keys: {
    agents: {
      'rupert-extra': { project: 'example-extra', gcloud: 'personal', deploy: 'ship extra' },
      'rupert-timer': { project: 'example-timer', gcloud: 'personal', webhook: true, timer: 'timer-key-rotation' },
    },
    lens: { project: 'example-lens', gcloud: 'personal', service: 'lens-server', url: 'https://lens.example.invalid', identities: 'lens-identities' },
    bridge: { properties: '/app/local.properties' },
  },
};
const CREDENTIALS = {
  ...EXAMPLE,
  'example-extra': { agent: 'rupert-extra', secrets: { SWARM_API_KEY: 'rotates' } },
  'example-timer': { agent: 'rupert-timer', secrets: { SWARM_API_KEY: 'rotates' } },
  'example-lens': { agent: 'the lens', only: 'shared', secrets: { 'provider-key': 'by-hand' } },
};
let keys;
let settings;
before(async () => { keys = await import('../../scripts/agent-keys.mjs'); settings = keys.settingsFrom(INSTALLATION, CREDENTIALS); });
const NOW = Date.parse('2026-12-13T15:00:00Z');
const iso = (daysAgo) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const SECRETS = ['OLD-KEY', 'OLD-HOOK', 'NEW-KEY', 'NEW-HOOK', 'ADMIN-KEY', 'ACCESS-TOKEN'];

/** A Cloud Run service as gcloud lists it, reading one secret under an alias, as Firebase deploys a function. */
const service = (name, secret, version, { readySince = iso(1), serving = true } = {}) => ({
  metadata: { name },
  spec: { template: {
    metadata: { annotations: { 'run.googleapis.com/secrets': `secret-1:projects/9/secrets/OTHER,secret-2:projects/9/secrets/${secret}` } },
    spec: { containers: [{ env: [{ name: 'PLAIN', value: 'x' }, { name: secret, valueFrom: { secretKeyRef: { name: 'secret-2', key: version } } }] }] },
  } },
  status: { latestCreatedRevisionName: 'r2', latestReadyRevisionName: serving ? 'r2' : 'r1', conditions: [{ type: 'Ready', lastTransitionTime: readySince }] },
});

/** `fails`: gcloud commands that exit 1. `agents`: the registry. `http`: overrides by path. */
function world({ fails = [], failsFirst = {}, agents = {}, confirm = 200, scheduled = true, as = 'rupert-timer', handAge = 10, timer = 'ENABLED' } = {}) {
  const w = { calls: [], posts: [], logs: [], inputs: [], clock: NOW };
  const json = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
  w.deps = {
    settings,
    now: () => w.clock, log: (s) => w.logs.push(s), sleep: async (ms) => { w.clock += ms; },
    run: (args, input) => {
      const line = args.join(' ');
      w.calls.push(line); if (input) w.inputs.push(input);
      if (fails.some((f) => line.includes(f))) return { status: 1, stdout: '', stderr: 'ERROR: not found' };
      for (const [f, n] of Object.entries(failsFirst)) if (line.includes(f) && n > 0) { failsFirst[f]--; return { status: 1, stdout: '', stderr: 'ERROR: Policy modification failed' }; }
      let out = '';
      if (line.includes('print-access-token')) out = 'ACCESS-TOKEN';
      else if (line.includes('--secret=SWARM_ADMIN_KEY')) out = line.includes('access 1 ') ? 'ADMIN-KEY' : 'NOT-DEPLOYED-YET';
      else if (line.includes('run services list')) out = JSON.stringify([service('revokepreviouskey', 'SWARM_ADMIN_KEY', '1')]);
      else if (line.includes('versions list')) out = JSON.stringify([{ name: 'x/versions/1', createTime: iso(handAge) }]);
      else if (line.includes('--secret=SWARM_WEBHOOK_SECRET')) out = 'OLD-HOOK\n';
      else if (line.includes('versions access')) out = 'OLD-KEY\n';
      else if (line.includes('versions add')) out = JSON.stringify({ name: `v/${w.inputs.length}` });
      else if (line.includes('scheduler jobs describe')) out = JSON.stringify({ state: timer, scheduleTime: '2027-01-01T15:00:00Z' });
      else if (line.includes('secrets describe')) out = JSON.stringify(scheduled ? { rotation: { nextRotationTime: '2027-01-12T15:00:00Z' } } : {});
      else if (line.includes('projects describe')) out = '123';
      else if (line.includes('topics publish') || line.includes('jobs run')) for (const a of Object.values(agents)) a.keyRotatedAt = new Date(w.clock).toISOString();
      return { status: 0, stdout: out, stderr: '' };
    },
    http: async (url, init) => {
      if (url.includes('firestore.googleapis.com')) {
        return json({ documents: Object.entries(agents).map(([id, f]) => ({ name: `x/agents/${id}`, createTime: f.registeredAt ?? iso(200),
          fields: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { stringValue: v }])) })) });
      }
      const path = url.split('/').pop();
      w.posts.push(`${path}:${init.headers['x-swarm-api-key'] ?? init.headers['x-admin-key']}`);
      if (path === 'rotateKey') return json({ agentId: as, apiKey: 'NEW-KEY', webhookSecret: 'NEW-HOOK' });
      return json({}, path === 'confirmKey' ? confirm : 200);
    },
  };
  w.leaks = () => SECRETS.filter((s) => [...w.calls, ...w.logs].some((l) => l.includes(s)));
  w.changes = () => w.calls.filter((c) => !/ describe | list |print-access-token|versions access/.test(c));
  return w;
}

test('status is clean only when every agent has rotated and is scheduled', async () => {
  const good = world({ agents: { 'rupert-life': { keyRotatedAt: iso(3) } } });
  assert.equal(await keys.main(['status'], good.deps), 0);
  for (const [why, opts] of [
    [/NEVER ROTATED/, { agents: { 'rupert-life': {} } }],
    [/NO SCHEDULE/, { agents: { 'rupert-life': { keyRotatedAt: iso(3) } }, scheduled: false }],
    [/rotated 46 days ago/, { agents: { 'rupert-life': { keyRotatedAt: iso(46) } } }],
    [/never confirmed/, { agents: { 'rupert-life': { keyRotatedAt: iso(3), pendingSince: iso(2) } } }],
    [/SWARM_ADMIN_KEY \(exchange\): made 91 days ago; run: admin-rotate/, { agents: { 'rupert-life': { keyRotatedAt: iso(3) } }, handAge: 91 }],
    [/not in the installation file/, { agents: { 'rupert-new': { keyRotatedAt: iso(3) } } }],
  ]) {
    const w = world(opts);
    assert.equal(await keys.main(['status'], w.deps), 1);
    assert.match(w.logs.join('\n'), why);
    assert.deepEqual(w.changes(), []);
  }
});

test('schedule grants, schedules and rotates, in the agent\'s own project only', async () => {
  const w = world({ agents: { 'rupert-pm': {} } });
  assert.equal(await keys.main(['schedule', 'rupert-pm'], w.deps), 0);
  const changes = w.changes();
  assert.ok(changes.every((c) => c.startsWith('--configuration=work ') && c.includes('--project=example-pm')));
  const grants = changes.filter((c) => c.includes('secrets add-iam-policy-binding'));
  assert.equal(grants.length, 4);
  assert.ok(grants.every((c) => c.includes('--member=serviceAccount:pm@example-pm.iam.gserviceaccount.com ')), 'the account the agent runs as, not the default one');
  assert.ok(changes.some((c) => c.includes('--rotation-period=2592000s') && c.includes('--next-rotation-time=2027-01-12T15:00:00Z')));
  assert.ok(changes.some((c) => c.includes('topics publish') && c.includes('eventType=SECRET_ROTATE,secretId=projects/123/secrets/SWARM_API_KEY')));
  assert.match(w.logs.at(-1), /rotated at/);
  assert.deepEqual(w.leaks(), []);
});

test('schedule waits for a service identity that was only just created', async () => {
  const w = world({ agents: { 'rupert-life': {} }, failsFirst: { 'topics add-iam-policy-binding': 2 } });
  assert.equal(await keys.main(['schedule', 'rupert-life'], w.deps), 0);
  const stuck = world({ agents: { 'rupert-life': {} }, fails: ['topics add-iam-policy-binding'] });
  await assert.rejects(keys.main(['schedule', 'rupert-life'], stuck.deps), /topics add-iam-policy-binding/);
  assert.ok(!stuck.calls.some((c) => c.includes('topics publish')));
});

test('schedule touches no webhook secret for an agent that has none', async () => {
  const w = world({ agents: { 'rupert-extra': {} } });
  await keys.main(['schedule', 'rupert-extra'], w.deps);
  assert.ok(!w.calls.some((c) => c.includes('SWARM_WEBHOOK_SECRET')));
  assert.ok(w.calls.some((c) => c.includes('--member=serviceAccount:123-compute@developer.gserviceaccount.com --role=roles/secretmanager.secretVersionManager')), 'one with no account of its own runs as the default');
});

test('schedule refuses an agent whose rotating code is not deployed, before changing anything', async () => {
  const w = world({ agents: { 'rupert-pm': {} }, fails: ['functions describe'] });
  await assert.rejects(keys.main(['schedule', 'rupert-pm'], w.deps), /not deployed/);
  assert.deepEqual(w.changes(), []);
});

test('schedule run again the same day does not rotate again', async () => {
  const w = world({ agents: { 'rupert-life': { keyRotatedAt: iso(0.2) } } });
  await keys.main(['schedule', 'rupert-life'], w.deps);
  assert.ok(!w.calls.some((c) => c.includes('topics publish')));
});

test("an agent's own timer is what is run: no key is read or stored here", async () => {
  const w = world({ agents: { 'rupert-timer': {} } });
  assert.equal(await keys.main(['rotate', 'rupert-timer'], w.deps), 0);
  assert.deepEqual(w.changes(), ['--configuration=personal scheduler jobs run timer-key-rotation --location=us-central1 --project=example-timer --quiet']);
  assert.deepEqual(w.posts, []);
  await assert.rejects(keys.main(['schedule', 'rupert-timer'], w.deps), /its own timer/);
  await assert.rejects(keys.main(['rotate', 'rupert-timer'], world({ agents: { 'rupert-timer': {} }, fails: ['scheduler jobs describe'] }).deps), /timer-key-rotation is not deployed/);
});

test("status reads an agent's timer, and says when it is off or missing", async () => {
  const agents = { 'rupert-timer': { keyRotatedAt: iso(3) } };
  const on = world({ agents });
  assert.equal(await keys.main(['status'], on.deps), 0);
  assert.match(on.logs.join('\n'), /ok rupert-timer: rotated 3 days ago; next 2027-01-01/);
  for (const [why, o] of [[/is off/, { timer: 'PAUSED' }], [/timer could not be read/, { fails: ['scheduler jobs describe'] }]]) {
    const w = world({ agents, ...o });
    assert.equal(await keys.main(['status'], w.deps), 1);
    assert.match(w.logs.join('\n'), why);
  }
});

test('watch grants only the two roles that read names and dates, to the exchange, in every project on the list', async () => {
  const w = world();
  assert.equal(await keys.main(['watch'], w.deps), 0);
  const changes = w.changes();
  assert.ok(changes.every((c) => /--role=roles\/(secretmanager\.viewer|iam\.serviceAccountViewer) /.test(c) && c.includes('--member=serviceAccount:exchange@example-exchange.iam.gserviceaccount.com ')));
  const projects = Object.keys(CREDENTIALS);
  for (const p of projects) assert.ok(changes.some((c) => c.includes(`--project=${p}`)), p);
  assert.ok(!changes.some((c) => c.includes('projects add-iam-policy-binding example-lens')), "the lens's project is never opened whole");
  assert.ok(changes.filter((c) => c.includes('--project=example-pm')).every((c) => c.startsWith('--configuration=work ')));
});

test('an old key is revoked only once every instance has had time to pick up the new one', async () => {
  const until = new Date(NOW + 86_400_000).toISOString();
  const early = world({ agents: { 'rupert-life': { keyRotatedAt: new Date(NOW - 5 * 60_000).toISOString(), previousKeyValidUntil: until } } });
  await assert.rejects(keys.main(['revoke-old', 'rupert-life'], early.deps), /Wait until 15/);
  assert.deepEqual(early.posts, []);
  const w = world({ agents: { 'rupert-life': { keyRotatedAt: iso(0.1), previousKeyValidUntil: until } } });
  await keys.main(['revoke-old', 'rupert-life'], w.deps);
  assert.deepEqual(w.posts, ['revokePreviousKey:ADMIN-KEY']);
  assert.deepEqual(w.leaks(), []);
});

// ── the admin key, the lens tokens and the shared key ─────────────────────────────────────────────────────────────────

const EX = 'example-exchange';
const LENS = 'example-lens';
const MAP = `${LENS}/lens-identities`;
const PHONE = 'example-life/BRIDGE_APP_SECRET';
const PR = 'example-extra/HOLONOGRAPH_AGENT_TOKEN';

/**
 * A small cloud. `secrets`: 'project/NAME' to its values, oldest first. `run`: project to its services. The lens loads the
 * newest list when it restarts (`lensStuck`: it never does); the exchange accepts the admin key its function is bound to.
 */
function cloud({ secrets, run = {}, jobs = {}, used = {}, properties = '', lensStuck = false, fails = [], onCall = () => {} }) {
  const c = { calls: [], logs: [], clock: NOW, properties };
  c.store = Object.fromEntries(Object.entries(secrets).map(([k, vs]) => [k, vs.map((value, i) => ({ value, n: i + 1, on: true, at: iso(30 - i) }))]));
  const newest = (k) => c.store[k].at(-1);
  c.map = () => JSON.parse(newest(MAP).value);
  c.values = (k) => c.store[k].filter((v) => v.on).map((v) => v.value);
  let loaded = c.store[MAP] ? c.map() : [];
  c.deps = {
    settings,
    now: () => c.clock, log: (s) => c.logs.push(s), sleep: async (ms) => { c.clock += ms; },
    run: (args, input) => {
      const line = args.join(' ');
      c.calls.push(line); onCall(line, c);
      const bad = (stderr) => ({ status: 1, stdout: '', stderr });
      const ok = (out = '') => ({ status: 0, stdout: typeof out === 'string' ? out : JSON.stringify(out), stderr: '' });
      if (fails.some((f) => line.includes(f))) return bad('ERROR: it would not start');
      const project = /--project=(\S+)/.exec(line)[1];
      if (args[1] === 'logging') {      // `used`: when Life last logged each phone secret
        assert.match(line, /service_name!="getbraininsights"/);
        const at = used[/jsonPayload.secret="(\w+)"/.exec(line)[1]];
        return ok(at && at >= /timestamp>="([^"]+)"/.exec(line)[1] ? [{ timestamp: at }] : []);
      }
      if (args[1] === 'run') {
        if (args[3] === 'list') return ok((args[2] === 'jobs' ? jobs : run)[project] ?? []);
        assert.match(line, /run services update lens-server .*--project=example-lens/);
        if (!lensStuck) loaded = c.map();
        return ok();
      }
      const key = `${project}/${/--secret=(\S+)/.exec(line)?.[1] ?? args[4]}`;
      const all = c.store[key];
      if (!all) return bad('NOT_FOUND');
      if (args[3] === 'list') return ok(all.filter((v) => v.on).map((v) => ({ name: `projects/9/secrets/x/versions/${v.n}`, createTime: v.at })));
      if (args[3] === 'access') { const v = all.find((x) => String(x.n) === args[4]); return v?.on ? ok(`${v.value}\n`) : bad('not enabled'); }
      if (args[3] === 'add') { all.push({ value: input, n: all.length + 1, on: true, at: new Date(c.clock).toISOString() }); return ok(); }
      if (args[3] === 'disable') { all.find((x) => String(x.n) === args[4]).on = false; return ok(); }
      throw new Error(`unexpected: ${line}`);
    },
    http: async (url, init) => {
      const answer = (status) => ({ ok: status === 200, status, json: async () => ({}) });
      if (url.startsWith('https://lens.example.invalid/')) return answer(loaded.some((e) => `Bearer ${e.token}` === init.headers.authorization) ? 200 : 401);
      if (url.endsWith('/getBrainInsights')) return answer(c.store[PHONE].filter((v) => v.on).slice(-2).some((v) => `Bearer ${v.value}` === init.headers.authorization) ? 200 : 401);
      assert.equal(url, 'https://exchange.example.invalid/revokePreviousKey');
      assert.equal(init.body, '{}');      // no agent named: the probe can't revoke anything
      const bound = run[EX][0].spec.template.spec.containers[0].env[1].valueFrom.secretKeyRef.key;
      return answer(c.store[`${EX}/SWARM_ADMIN_KEY`].find((v) => String(v.n) === bound).value === init.headers['x-admin-key'] ? 400 : 401);
    },
  };
  c.deps.readFile = () => c.properties;
  c.deps.writeFile = (_path, text) => { c.properties = text; };
  c.leaks = () => Object.values(c.store).flat().map((v) => v.value).filter((v) => [...c.calls, ...c.logs].some((l) => l.includes(v)));
  c.changes = () => c.calls.filter((l) => /versions (add|disable)|services update/.test(l));
  return c;
}

const ADMIN = [`${EX}/SWARM_ADMIN_KEY`];
const adminOn = (version) => ({ [EX]: [service('revokepreviouskey', 'SWARM_ADMIN_KEY', version), service('registeragent', 'SWARM_ADMIN_KEY', version)] });

test('admin-rotate stores one new key, and run again before the deploy stores no second one', async () => {
  const c = cloud({ secrets: { [ADMIN]: ['admin-old'] }, run: adminOn('1') });
  assert.equal(await keys.main(['admin-rotate'], c.deps), 0);
  await keys.main(['admin-rotate'], c.deps);
  assert.equal(c.values(ADMIN).length, 2);
  assert.match(c.values(ADMIN)[1], /^[\w-]{43}$/);
  assert.match(c.logs.at(-1), /deploy the exchange: ship exchange/);
  assert.deepEqual(c.leaks(), []);
});

test('admin-finish disables the old key only once every function that reads it has the new one', async () => {
  const half = { [EX]: [service('revokepreviouskey', 'SWARM_ADMIN_KEY', '2'), service('registeragent', 'SWARM_ADMIN_KEY', '1')] };
  const failed = { [EX]: [service('revokepreviouskey', 'SWARM_ADMIN_KEY', '2', { serving: false })] };
  for (const run of [adminOn('1'), half, failed]) {
    const c = cloud({ secrets: { [ADMIN]: ['admin-old', 'admin-new'] }, run });
    await assert.rejects(keys.main(['admin-finish'], c.deps), /deploy the exchange: ship exchange/);
    assert.deepEqual(c.changes(), []);
  }
  const c = cloud({ secrets: { [ADMIN]: ['admin-old', 'admin-new'] }, run: adminOn('2') });
  await keys.main(['admin-finish'], c.deps);
  assert.deepEqual(c.values(ADMIN), ['admin-new']);
  assert.deepEqual(c.leaks(), []);
});

const LISTED = [{ token: 'tok-life', operatorId: 'rupert-life' }, { token: 'tok-pr', operatorId: 'rupert-extra', tier: 'x' }, { token: 'tok-shared', operatorId: 'holonograph-operator' }];
const lensCloud = (o = {}) => cloud({ secrets: { [MAP]: [JSON.stringify(o.list ?? LISTED)], [PR]: o.own ?? ['tok-pr'] }, run: { 'example-extra': o.prRuns ?? [service('rupertchat', 'HOLONOGRAPH_AGENT_TOKEN', '1')] }, ...o });

test('lens-rotate: the lens accepts the new token before the agent is given it, and nobody else\'s entry moves', async () => {
  const c = lensCloud({ onCall: (line, w) => {
    if (line.includes('versions add HOLONOGRAPH_AGENT_TOKEN')) assert.ok(w.calls.some((l) => l.includes('services update lens-server')));
  } });
  await keys.main(['lens-rotate', 'rupert-extra'], c.deps);
  const next = c.values(PR)[1];
  assert.match(next, /^hgt_[0-9a-f]{64}$/);
  assert.deepEqual(c.map(), [...LISTED, { token: next, operatorId: 'rupert-extra', tier: 'x' }]);
  assert.match(c.logs.at(-1), /deploy rupert-extra: ship extra/);
  assert.deepEqual(c.leaks(), []);
  const before = c.changes().length;
  await keys.main(['lens-rotate', 'rupert-extra'], c.deps);     // run again: nothing more to do
  assert.equal(c.changes().length, before);
});

test('lens-rotate that stopped before storing the token carries on with the one already listed', async () => {
  const c = lensCloud({ list: [...LISTED, { token: 'tok-pr-2', operatorId: 'rupert-extra' }] });
  await keys.main(['lens-rotate', 'rupert-extra'], c.deps);
  assert.deepEqual(c.values(PR), ['tok-pr', 'tok-pr-2']);
  assert.equal(c.store[MAP].length, 1);
});

test('a lens that won\'t load the new list gets its old list back, and the agent keeps its token', async () => {
  for (const o of [{ lensStuck: true }, { fails: ['services update'] }]) {
    const c = lensCloud(o);
    await assert.rejects(keys.main(['lens-rotate', 'rupert-extra'], c.deps), /list is back as it was/);
    assert.deepEqual(c.map(), LISTED);
    assert.deepEqual(c.values(PR), ['tok-pr']);
    assert.deepEqual(c.leaks(), []);
  }
});

test('lens-rotate refuses a list it does not understand, or one that changed under it', async () => {
  for (const [why, list] of [
    [/not the list/, []], [/not the list/, [{ token: 'tok-pr' }]], [/not the list/, [...LISTED, LISTED[0]]],
    [/none of them the one it uses/, [LISTED[0], { token: 'tok-else', operatorId: 'rupert-extra' }]],
  ]) {
    const c = lensCloud({ list });
    await assert.rejects(keys.main(['lens-rotate', 'rupert-extra'], c.deps), why);
    assert.deepEqual(c.changes(), []);
  }
  let reads = 0;
  const raced = lensCloud({ onCall: (line, w) => {
    if (line.includes('versions list lens-identities') && ++reads === 2) w.store[MAP].push({ value: 'someone-elses', n: 2, on: true, at: iso(0) });
  } });
  await assert.rejects(keys.main(['lens-rotate', 'rupert-extra'], raced.deps), /changed while this ran/);
  assert.deepEqual(raced.changes(), []);
});

test('lens-finish takes off only the old token, and only once every deployed function has the new one', async () => {
  const list = [...LISTED, { token: 'tok-pr-2', operatorId: 'rupert-extra' }];
  const o = { list, own: ['tok-pr', 'tok-pr-2'] };
  const on = (version, opts) => [service('rupertchat', 'HOLONOGRAPH_AGENT_TOKEN', version, opts)];
  for (const [why, prRuns] of [
    [/still on the old lens token: rupertchat/, on('1')],
    [/still on the old lens token/, on('latest', { readySince: iso(29.5) })],      // started before the token was stored
    [/less than 15 minutes ago/, on('2', { readySince: new Date(NOW - 60_000).toISOString() })],
  ]) {
    const c = lensCloud({ ...o, prRuns });
    await assert.rejects(keys.main(['lens-finish', 'rupert-extra'], c.deps), why);
    assert.deepEqual(c.changes(), []);
  }
  for (const version of ['2', 'latest']) {
    const c = lensCloud({ ...o, prRuns: on(version) });
    await keys.main(['lens-finish', 'rupert-extra'], c.deps);
    assert.deepEqual(c.map(), [LISTED[0], LISTED[2], { token: 'tok-pr-2', operatorId: 'rupert-extra' }]);
    assert.deepEqual(c.leaks(), []);
  }
});

const PROPERTIES = 'sdk.dir=/x\nBRIDGE_SECRET=phone-old\nOTHER_KEY=y\n';
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();

test('bridge-rotate stores a new phone secret, and only once Life takes it puts it in the app\'s build', async () => {
  const c = cloud({ secrets: { [PHONE]: ['phone-old'] }, properties: PROPERTIES, used: { newest: ago(20) } });
  await keys.main(['bridge-rotate'], c.deps);
  const next = c.values(PHONE)[1];
  assert.match(next, /^[0-9a-f]{64}$/);
  assert.equal(c.properties, PROPERTIES.replace('phone-old', next));
  assert.deepEqual(c.leaks(), []);
  c.properties = PROPERTIES;                           // run again, as after a stop before the file was written
  await keys.main(['bridge-rotate'], c.deps);
  assert.equal(c.values(PHONE).length, 2);
  assert.equal(c.properties, PROPERTIES.replace('phone-old', next));
});

test('bridge-rotate changes nothing when Life may not accept two yet, or the app\'s build is not where it expects', async () => {
  for (const [why, o] of [
    [/may not be deployed/, { used: {} }],
    [/may not be deployed/, { used: { newest: ago(60 * 25) } }],
    [/one BRIDGE_SECRET line/, { used: { newest: ago(20) }, properties: 'sdk.dir=/x\n' }],
  ]) {
    const c = cloud({ secrets: { [PHONE]: ['phone-old'] }, properties: PROPERTIES, ...o });
    await assert.rejects(keys.main(['bridge-rotate'], c.deps), why);
    assert.deepEqual(c.changes(), []);
    assert.equal(c.properties, o.properties ?? PROPERTIES);
  }
});

test('bridge-finish disables the old phone secret only when Life and the phone have both left it', async () => {
  const deployed = (version) => ({ 'example-life': [service('ingesthealth', 'BRIDGE_APP_SECRET', version)] });
  const secrets = { [PHONE]: ['phone-old', 'phone-new'] };      // the new one is 29 days old here
  for (const [why, o] of [
    [/1 of Life's functions .* deploy Life: ship life/, { run: deployed('1'), used: { newest: ago(20) } }],
    [/has not used the new secret/, { run: deployed('2'), used: {} }],
    [/has not used the new secret/, { run: deployed('2'), used: { newest: iso(29 - 5 / 1440) } }],   // too soon to mean the new one
    [/still used the old secret/, { run: deployed('2'), used: { newest: ago(20), previous: ago(90) } }],
  ]) {
    const c = cloud({ secrets, ...o });
    await assert.rejects(keys.main(['bridge-finish'], c.deps), why);
    assert.deepEqual(c.changes(), []);
  }
  const c = cloud({ secrets, run: deployed('2'), used: { newest: ago(20), previous: ago(150) } });
  await keys.main(['bridge-finish'], c.deps);
  assert.deepEqual(c.values(PHONE), ['phone-new']);
  assert.deepEqual(c.leaks(), []);
});

test('without a lens or a phone app in the installation file, their commands refuse and status leaves them out', async () => {
  const { lens, bridge, ...rest } = INSTALLATION.keys;
  const bare = keys.settingsFrom({ ...INSTALLATION, keys: rest }, CREDENTIALS);
  for (const [argv, why] of [[['lens-rotate', 'rupert-life'], /no keys.lens/], [['bridge-rotate'], /no keys.bridge/]]) {
    const c = cloud({ secrets: {} });
    await assert.rejects(keys.main(argv, { ...c.deps, settings: bare }), why);
    assert.deepEqual(c.calls, []);
  }
  const w = world({ agents: { 'rupert-life': { keyRotatedAt: iso(3) } } });
  assert.equal(await keys.main(['status'], { ...w.deps, settings: bare }), 0);
  assert.doesNotMatch(w.logs.join('\n'), /lens token|phone/);
});

test('an installation file that would leave something unwatched, or name an account to sign in with, is refused', () => {
  const { 'example-pm': _pm, ...noPm } = CREDENTIALS;
  const { 'example-exchange': _ex, ...noExchange } = CREDENTIALS;
  const withLife = (life) => ({ ...INSTALLATION, agents: { ...INSTALLATION.agents, life: { ...INSTALLATION.agents.life, ...life } } });
  for (const [why, cfg, list] of [
    [/rupert-pm's project, example-pm, is not on the credential list/, INSTALLATION, noPm],
    [/the exchange's project/, INSTALLATION, noExchange],
    [/not a kind it knows/, INSTALLATION, { ...CREDENTIALS, 'example-pm': { agent: 'rupert-pm', secrets: { X: 'sometimes' } } }],
    [/no valid project/, withLife({ project: undefined }), CREDENTIALS],
    [/not an account/, withLife({ gcloud: 'someone@example.invalid' }), CREDENTIALS],
    [/not an https address/, { ...INSTALLATION, exchangeUrl: 'http://exchange.example.invalid' }, CREDENTIALS],
  ]) assert.throws(() => keys.settingsFrom(cfg, list), why);
});

test('an installation may have only some of the agents', () => {
  const { life, pm, exchange } = INSTALLATION.agents;
  const some = { ...INSTALLATION, agents: { life, pm, exchange }, keys: {} };
  assert.deepEqual(Object.keys(keys.settingsFrom(some, CREDENTIALS).agents), ['rupert-life', 'rupert-pm']);
  assert.throws(() => keys.settingsFrom({ ...some, agents: { life, pm } }, CREDENTIALS), /no agents\.exchange/);
  assert.throws(() => keys.settingsFrom({ ...some, agents: { pm, exchange }, keys: { bridge: { properties: '/x' } } }, CREDENTIALS), /keys\.bridge needs agents\.life/);
});

test('the installation file is read from where RUPERT_INSTALLATION points, its credential list beside it', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'keys-'));
  try {
    fs.writeFileSync(path.join(dir, 'installation.json'), JSON.stringify({ ...INSTALLATION, credentials: 'list.json' }));
    fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify(CREDENTIALS));
    assert.deepEqual(keys.loadSettings(path.join(dir, 'installation.json')), settings);
    assert.throws(() => keys.loadSettings(''), /Set RUPERT_INSTALLATION/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('a command it does not know, or an agent the command does not take, changes nothing', async () => {
  for (const argv of [[], ['admin-rotate', 'rupert-life'], ['lens-rotate'], ['lens-rotate', 'nobody'], ['rotate', 'rupert-exchange'], ['toString']]) {
    const c = cloud({ secrets: {} });
    assert.equal(await keys.main(argv, c.deps), 2);
    assert.deepEqual(c.calls, []);
  }
});
