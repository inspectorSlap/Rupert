// Every agent is optional. Each installation here is part of docs/installation.example.json, packaged and checked as
// docs/deploy.md says. An installation whose agents aren't built is skipped: the pull request checks build only some.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => JSON.parse(readFileSync(resolve(root, f), 'utf8'));
const built = (name) => ['functions/lib', 'lib'].some((d) => existsSync(join(root, 'agents', name, d, 'index.js')))
  && (name !== 'otto' || existsSync(join(root, 'agents/otto/kiosk/dist/index.html')));
const EXAMPLE = read('docs/installation.example.json');
/** What only an Exchange needs. An agent alone names none of it. */
const { exchangeUrl, computeUrl, analyticsUrl, reportBucket, policy, workerUrl } = EXAMPLE;
const SWARM = { exchangeUrl, computeUrl, analyticsUrl, reportBucket, policy };

function staged(names, settings, { pmUrl = true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rupert-stage-'));
  try {
    const life = read('agents/life/src/profile/defaults.json'), pm = read('agents/pm/functions/pm-profile.example.json'), otto = read('agents/otto/functions/src/profile/example.json');
    life.operatorEmail = 'operator@example.org';
    const web = read('agents/life/web.example.json');
    if (!pmUrl) delete web.pmUrl;
    for (const [name, value] of Object.entries({ life, pm, otto, web })) writeFileSync(join(folder, `${name}.private.json`), JSON.stringify(value));
    writeFileSync(join(folder, 'installation.json'), JSON.stringify({ agents: Object.fromEntries(names.map((n) => [n, EXAMPLE.agents[n]])), ...settings }));
    const out = join(folder, 'out'), run = (...args) => execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    run('scripts/stage-iam.cjs', join(folder, 'installation.json'), out);
    run('scripts/check-iam.cjs', out);
    const file = (f) => readFileSync(join(out, f), 'utf8');
    return {
      review: JSON.parse(file('review.json')), bindings: JSON.parse(file('bindings.json')), registrations: JSON.parse(file('registrations.json')),
      env: Object.fromEntries(names.map((n) => [n, file(`${n}/functions/.env.${EXAMPLE.agents[n].project}`)])),
      menu: names.includes('life') ? file('life/hosting.local/index.html') : '',
    };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
const when = (...names) => ({ skip: names.every(built) ? false : `not built: ${names.filter((n) => !built(n)).join(', ')}` });
const swarmSecrets = (s) => Object.values(s.bindings).flatMap((b) => b.secrets).filter((n) => /SWARM/.test(n));

for (const [name, settings] of [['life', { workerUrl }], ['pm', {}], ['home', {}], ['otto', {}]]) {
  test(`${name} alone: nothing about an Exchange is asked for, bound or left to settle`, when(name), () => {
    const s = staged([name], settings, { pmUrl: false });
    assert.deepEqual(s.review.pending, []);
    assert.deepEqual(s.registrations, []);
    assert.equal(s.review.exchangeAccount, null);
    assert.deepEqual(swarmSecrets(s), []);
    assert.doesNotMatch(s.env[name], /EXCHANGE|LIFE_PM_ANALYTICS|PM_QUERY_POLICY|PM_REPORTS_BUCKET|LIFE_COMPUTE_URL/);
    if (name === 'life') assert.doesNotMatch(s.menu, /link-rupertpm|__PM_URL__/);
  });
}

test("Rupert knows a feature added as the guide's first add-on shows", when('life'), () => {
  const folder = mkdtempSync(join(tmpdir(), 'rupert-addon-'));
  const guide = readFileSync(join(root, 'docs/private-extensions.md'), 'utf8').split('## Your first add-on')[1].split('\n## ')[0];
  const blocks = (kind) => [...guide.matchAll(new RegExp('```' + kind + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1].replace(/^ {3}/gm, ''));
  const [index] = blocks('js'), [topic] = blocks('md');
  const ask = `
    const lib = ${JSON.stringify(join(root, 'agents/life/lib/'))};
    require(lib + 'addon').loadAddon({}, ${JSON.stringify(folder)});
    require(lib + 'self/lookup').selfSpec('garden').then((r) => { console.log('FOUND ' + r.matches.map((m) => m.id)); process.exit(0); });`;
  try {
    writeFileSync(join(folder, 'index.js'), index);
    writeFileSync(join(folder, 'notes.md'), topic);
    const said = execFileSync(process.execPath, ['-e', ask], { cwd: join(root, 'agents/life'), encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, GCLOUD_PROJECT: 'demo', FIREBASE_CONFIG: '{"projectId":"demo"}', FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' } });
    assert.match(said, /^FOUND plants$/m);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("Home takes the household's own store reader, as his README shows it", when('home'), () => {
  const folder = mkdtempSync(join(tmpdir(), 'rupert-store-')), home = EXAMPLE.agents.home;
  const code = /```js\n([\s\S]*?)```/.exec(readFileSync(join(root, 'agents/home/README.md'), 'utf8').split('### Add a store')[1])[1];
  const withStore = (env) => ({ agents: { home: { ...home, store: folder, env: { ...home.env, ...env } } } });
  try {
    writeFileSync(join(folder, 'index.js'), code.replace(/^ {3}/gm, ''));
    assert.match(staged(['home'], withStore({ HOME_STORE: 'greengrocer' })).env.home, /HOME_STORE='greengrocer'/);
    assert.throws(() => staged(['home'], withStore({ HOME_STORE: 'elsewhere' })), /home discovery failed/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('Life needs no Python worker, and a wrong address for one still stops him', when('life'), () => {
  const without = staged(['life'], {}, { pmUrl: false });
  assert.deepEqual(without.review.pending.map((p) => p.blocks), [[]]);
  assert.match(without.review.pending[0].what, /^No workerUrl/);
  assert.doesNotMatch(without.env.life, /SANDBOX_URL/);
  assert.deepEqual(staged(['life'], { workerUrl: 'worker.example.org' }, { pmUrl: false }).review.pending.map((p) => p.blocks), [['life']]);
});

test('the Exchange needs no credential list and no sealed messages', when('exchange'), () => {
  assert.deepEqual(staged(['exchange'], {}).review.pending.filter((p) => p.blocks.length), []);
});

test('several agents without an Exchange each work alone', when('home', 'otto'), () => {
  const s = staged(['home', 'otto'], {});
  assert.deepEqual([s.review.pending, s.registrations, swarmSecrets(s)], [[], [], []]);
});

test('Life, PM and the Exchange: only what those three need', when('life', 'pm', 'exchange'), () => {
  const s = staged(['life', 'pm', 'exchange'], { ...SWARM, workerUrl });
  assert.deepEqual(Object.keys(s.bindings).sort(), ['exchange', 'life', 'pm']);
  assert.deepEqual([...new Set(swarmSecrets(s))].sort(), ['RUPERT_LIFE_SWARM_KEY', 'SWARM_ADMIN_KEY', 'SWARM_API_KEY', 'SWARM_WEBHOOK_SECRET']);
  assert.deepEqual(s.registrations.map((r) => r.agentId), ['rupert-life', 'rupert-pm']);
  assert.ok(s.review.pending.every((p) => !/home|otto/i.test(p.what)));
  assert.match(s.env.life, /LIFE_PM_ANALYTICS='true'/);
  assert.match(s.menu, /id="link-rupertpm"/);
});

test('Life and the Exchange without PM: client data stays off, and its settings are not asked for', when('life', 'exchange'), () => {
  const s = staged(['life', 'exchange'], { exchangeUrl, workerUrl });
  assert.ok(s.review.pending.every((p) => !/computeUrl|analyticsUrl|policy|BUCKET|missing/.test(p.what) || /inventory/.test(p.what)));
  assert.doesNotMatch(s.env.life, /LIFE_PM_ANALYTICS/);
});

test('an Exchange without Life is said to reach nobody', when('pm', 'exchange'), () => {
  assert.ok(staged(['pm', 'exchange'], { exchangeUrl }).review.pending.some((p) => /^No Life/.test(p.what) && !p.blocks.length));
});

test('an Exchange that runs elsewhere: its address links an agent, its account turns on client data', when('pm'), () => {
  const linked = staged(['pm'], { exchangeUrl });
  assert.deepEqual(linked.review.pending.map((p) => [p.blocks, p.what]), [
    [[], 'exchangeAccount is not set, so client data questions and Python for PM are off'],
    [[], 'Profile Exchange URLs overridden for staging'],
    [['pm'], 'Review Exchange registration for rupert-pm'],
  ]);
  assert.deepEqual(swarmSecrets(linked), ['SWARM_API_KEY', 'SWARM_WEBHOOK_SECRET']);
  const exchangeAccount = EXAMPLE.agents.exchange.account;
  const full = staged(['pm'], { ...SWARM, exchangeAccount });
  assert.equal(full.bindings.pm.exports, linked.bindings.pm.exports + 1); // pmAnalytics
  assert.ok(full.env.pm.includes(`PM_EXCHANGE_INVOKER='${exchangeAccount}'`));
  assert.ok(staged(['pm'], { ...SWARM, exchangeAccount, policy: undefined }).review.pending.some((p) => p.what === 'PM query policy incomplete'));
});

test('Life linked to an Exchange elsewhere, with no account named, runs Python for nobody', when('life'), () => {
  assert.ok(staged(['life'], { exchangeUrl, workerUrl }).bindings.life.secrets.includes('RUPERT_LIFE_SWARM_KEY')); // check-iam holds that function to `private`
});

test('every agent: the packages docs/deploy.md describes', when('life', 'pm', 'home', 'otto', 'exchange'), () => {
  const s = staged(Object.keys(EXAMPLE.agents), { ...SWARM, workerUrl });
  assert.deepEqual(Object.keys(s.bindings).sort(), ['exchange', 'home', 'life', 'otto', 'pm']);
  assert.equal(s.review.pending.filter((p) => !/overridden/.test(p.what)).length, 7);
});

test('a file that names no agent, or two accounts for one Exchange, is refused', () => {
  assert.throws(() => staged([], {}), /Name at least one agent/);
  assert.throws(() => staged(['home'], { exchangeAccount: 'x@y.iam.gserviceaccount.com' }), /exchangeAccount needs exchangeUrl/);
  assert.throws(() => staged(['home', 'exchange'], { exchangeUrl, exchangeAccount: 'x@y.iam.gserviceaccount.com' }), /exchangeAccount differs/);
});
