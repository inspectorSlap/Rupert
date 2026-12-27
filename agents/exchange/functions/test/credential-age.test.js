// Every credential in the swarm is dated and on the list, and the page says what to do. Runs against the compiled lib.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findings, readProject, checkCredentials, PROJECTS, MAX_AGE_DAYS, DEPLOY_KEY } = require('../lib/credential-age');
const { alertSummary } = require('../lib/alerts');
test.before(() => { PROJECTS['demo-rupert-otto'] = { agent: 'rupert-otto', secrets: {} }; });
const list = require('../src/credentials.json');
const EXAMPLE = require('../../credentials.example.json');

const NOW = Date.parse('2026-12-14T14:05:00Z');
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();
const project = { agent: 'rupert-x', secrets: { CLICK: 'by-hand', ZOOM: 'by-hand', TOKEN: 'command', KEY: 'rotates', ID: 'not-a-credential', SHARED: 'retired' } };
const f = (name, days) => ({ name, made: days === null ? null : ago(days) });

test('nothing is said while every credential is inside its limit', () => {
  assert.deepEqual(findings(project, [f('CLICK', MAX_AGE_DAYS['by-hand']), f('TOKEN', MAX_AGE_DAYS.command), f('KEY', 900), f('ID', 900), f('SHARED', null), f(DEPLOY_KEY, 10)], NOW), []);
});

test('one past its limit is named, with what to do', () => {
  assert.deepEqual(findings(project, [f('CLICK', 366), f('ZOOM', 400), f('TOKEN', 91)], NOW),
    ['over a year old: CLICK, ZOOM. Steps: docs/credentials.md', 'over 90 days old: TOKEN. Run agent-keys.mjs status']);
  assert.match(findings(project, [f(DEPLOY_KEY, 366)], NOW)[0], /FIREBASE_SERVICE_ACCOUNT/);
  assert.equal(findings(project, [{ name: 'CLICK', made: 'garbage' }], NOW).length, 1, 'an unreadable date is not fine');
});

// Packaging reads all four agents' builds. A run that built only the Exchange has nothing to package.
const root = path.join(__dirname, '../../../..');
const built = ['life', 'pm/functions', 'home/functions'].every((a) => fs.existsSync(path.join(root, 'agents', a, 'lib/index.js')));
test("an installation's own page of steps is the one named", { skip: !built && 'the other agents are not built' }, (t) => {
  const { installation } = require(path.join(root, 'scripts/local/installation.cjs'));
  const packaged = (more) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'credential-steps-'));
    t.after(() => fs.rmSync(folder, { recursive: true }));
    const { file, config } = installation(folder, { kind: 'direct' }, { web: 1, pmWeb: 2 });
    fs.writeFileSync(file, JSON.stringify({ ...config, ...more }));
    execFileSync(process.execPath, [path.join(root, 'scripts/stage-iam.cjs'), file, path.join(folder, 'out')], { stdio: 'pipe' });
    return require(path.join(folder, 'out/exchange/functions/lib/credentials.json')).steps;
  };
  const own = 'private/' + 'x'.repeat(29) + '.md';   // 40 characters, the most it may be
  assert.equal(packaged({}), 'docs/credentials.md');
  assert.equal(packaged({ credentialSteps: own }), own);
  assert.throws(() => packaged({ credentialSteps: `${own}x` }), /at most 40 characters/);

  const inUse = require('../lib/credentials.json');
  t.after(() => { inUse.steps = list.steps; });
  inUse.steps = own;
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`A_LONG_SECRET_NAME_${i}`, 'by-hand']));
  const [reason] = findings({ agent: 'x', secrets: many }, Object.keys(many).map((n) => f(n, 400)), NOW);
  const text = alertSummary({ kind: 'credential_due', type: 'CREDENTIALS_1', agentId: 'swarm-exchange', reason });
  assert.ok(text.length < 200 && text.endsWith(`Steps: ${own}`), text);
});

test('a secret that is not on the list, or a retired one still enabled, is named', () => {
  assert.deepEqual(findings(project, [f('NEW_ONE', 0), f('SHARED', 1)], NOW), ['retired but still enabled: SHARED', 'not on the list (credentials.json): NEW_ONE']);
});

test('a page is never cut: names that do not fit are counted', () => {
  const many = Array.from({ length: 20 }, (_, i) => f(`A_LONG_SECRET_NAME_${i}`, 1));
  const [reason] = findings(project, many, NOW);
  assert.match(reason, /A_LONG_SECRET_NAME_0, .* and \d+ more$/);
  const text = alertSummary({ kind: 'credential_due', type: 'CREDENTIALS_1', agentId: 'swarm-exchange', reason });
  assert.ok(text.length < 200 && text.endsWith(' more'), text);
});

/** Secret Manager and IAM as they answer, two to a page. */
function google(secrets, deployKeys = []) {
  const urls = [];
  return { urls, get: async (url) => {
    urls.push(url);
    const u = new URL(url);
    if (u.hostname.startsWith('iam')) return { keys: deployKeys.map((validAfterTime) => ({ validAfterTime })) };
    const name = /secrets\/([^/]+)\/versions$/.exec(u.pathname)?.[1];
    if (name) return { versions: (secrets[name] ?? []).map((createTime) => ({ createTime })) };
    const at = Number(u.searchParams.get('pageToken') ?? 0);
    const all = Object.keys(secrets);
    return { secrets: all.slice(at, at + 2).map((n) => ({ name: `projects/9/secrets/${n}` })), ...(at + 2 < all.length ? { nextPageToken: String(at + 2) } : {}) };
  } };
}

test('it reads every page, the newest version, and the oldest deploy key, and never a value', async () => {
  const g = google({ A: [ago(400), ago(3)], B: [], C: [ago(9)] }, [ago(400), ago(1)]);
  assert.deepEqual(await readProject(g, 'p', { agent: 'x', deployer: 'd', secrets: {} }), [f('A', 3), f('B', null), f('C', 9), f(DEPLOY_KEY, 400)]);
  assert.ok(!g.urls.some((u) => u.includes(':access')));
});

test("in the lens's project only the named ones are read", async () => {
  const g = google({ A: [ago(3)], OTHER: [ago(3)] });
  assert.deepEqual(await readProject(g, 'p', { agent: 'the lens', only: 'why', secrets: { A: 'by-hand' } }), [f('A', 3)]);
  assert.equal(g.urls.length, 1);
});

test('a project that cannot be read is paged, and the others are still checked', async () => {
  const pages = [];
  await checkCredentials({ get: async (url) => { if (url.includes('rupert-otto')) throw new Error('HTTP 403'); return {}; } }, async (e) => { pages.push(e); }, NOW);
  assert.deepEqual(pages.map((p) => p.agentId), ['rupert-otto']);
  assert.match(pages[0].reason, /could not be read \(HTTP 403\)/);
});

test('every kind of entry on the example list is explained', () => {
  for (const p of Object.values(EXAMPLE)) for (const [name, watch] of Object.entries(p.secrets)) assert.ok(list.watch[watch], `${name}: ${watch}`);
});

test('every credential someone must replace has its steps in docs/credentials.md', () => {
  const doc = fs.readFileSync(path.join(__dirname, '../../../../docs/credentials.md'), 'utf8');
  const missing = Object.entries(EXAMPLE).flatMap(([id, p]) => Object.entries(p.secrets).filter(([n, w]) => w !== 'not-a-credential' && !doc.includes(`\`${n}\``)).map(([n]) => `${id}/${n}`));
  assert.deepEqual(missing, []);
});
