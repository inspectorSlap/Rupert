#!/usr/bin/env node
// Every agent's exchange key in one place: how old it is, whether it rotates itself, and the steps an operator takes.
//
//   node scripts/agent-keys.mjs status                   # read only; exits 1 when something needs doing
//   node scripts/agent-keys.mjs schedule rupert-pm       # grants, a 30-day schedule, and the first rotation now
//   node scripts/agent-keys.mjs rotate rupert-pm         # one rotation now
//   node scripts/agent-keys.mjs revoke-old rupert-life   # end the replaced key's grace now, for a key that leaked
//   node scripts/agent-keys.mjs watch                    # lets the weekly check read every credential's name and date
//
// The other shared credentials have no rotating code of their own, so each is two commands with a deploy between:
//
//   node scripts/agent-keys.mjs admin-rotate             # the exchange's SWARM_ADMIN_KEY: stores a new one
//   node scripts/agent-keys.mjs admin-finish             # after the deploy: proves the old one is refused, then disables it
//   node scripts/agent-keys.mjs lens-rotate rupert-pm    # a second lens token beside the first; restarts the lens
//   node scripts/agent-keys.mjs lens-finish rupert-pm    # after the deploy: takes the old token off the lens; restarts it
//   node scripts/agent-keys.mjs bridge-rotate            # the phone app's secret: stores a new one, puts it where the app is built
//   node scripts/agent-keys.mjs bridge-finish            # after Life's deploy and the app's install: disables the old one
//
// Each is safe to run again: it picks up where it stopped, or says what it is waiting for. Nothing here deletes anything.
//
// Every agent rotates its own key, on its own schedule (its exchange/key.ts). This only schedules and triggers that.
//
// Which projects, accounts and addresses: the private installation file scripts/stage-iam.cjs also reads, named by
// RUPERT_INSTALLATION. docs/credentials.md says what this adds to it. It holds names, never values.
//
// A key is held in memory only: never printed, never in an argument, never on disk, apart from the phone app's own build file.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REGION = 'us-central1';
const ADMIN_KEY = 'SWARM_ADMIN_KEY';
const LENS_TOKEN = 'HOLONOGRAPH_AGENT_TOKEN';
/** What the phone app sends Life. Life accepts the newest version and the one before it (agents/life/src/platform/bridge-auth.ts). */
const BRIDGE_SECRET = 'BRIDGE_APP_SECRET';
const BRIDGE_LOG = 'bridge secret accepted';
/** Life's instances reuse what they read for five minutes, so a line logged sooner than this may call the old secret "newest". */
const BRIDGE_SETTLE_MIN = 10;
/** The phone syncs several times an hour; this long without the old secret means it is gone from it. */
export const BRIDGE_QUIET_HOURS = 2;
const WEBHOOK_SECRET = 'SWARM_WEBHOOK_SECRET';
const TOPIC = 'swarm-key-rotation';
const FUNCTION = 'exchangeKeyRotation';
export const PERIOD_DAYS = 30;
/** Past this an agent needs attention: functions/src/key-age.ts pages at the same age. */
export const MAX_AGE_DAYS = 45;
/** The kinds of credential and their limits: what the exchange's weekly check reads. */
const CREDENTIALS = JSON.parse(readFileSync(new URL('../functions/src/credentials.json', import.meta.url), 'utf8'));
/** For the credentials this script replaces in two steps. */
export const BY_HAND_MAX_AGE_DAYS = CREDENTIALS.maxAgeDays.command;
/** Running instances reuse a key they have read for five minutes; a replaced key may only be dropped well after that. */
export const REVOKE_AFTER_MIN = 15;
const DAY_MS = 86_400_000;
/** The day it is on the clock of whoever runs this. */
const day = (iso) => new Date(iso).toLocaleDateString('en-CA');

// ── The installation ───────────────────────────────────────────────────────────────────────────────────────────────────

const https = (what, v) => {
  if (typeof v !== 'string' || !/^https:\/\/[^\s@?#]+$/.test(v)) throw new Error(`${what} in the installation file is not an https address`);
  return v.replace(/\/$/, '');
};

/**
 * The installation file as this script uses it. `credentials` is the map the exchange's weekly check is staged with, already read.
 * Every project an agent has must be on that map, so a new agent can't go unwatched.
 */
export function settingsFrom(cfg, credentials) {
  const keys = cfg.keys ?? {};
  const own = (name, key) => {
    const a = cfg.agents?.[name];
    if (!a) throw new Error(`the installation file has no agents.${name}`);
    return { project: a.project, config: a.gcloud, account: a.account, deploy: a.deploy, key, webhook: !!cfg.registrations?.[`rupert-${name}`]?.webhookUrl };
  };
  // Every agent is optional, so only those the file names.
  const agents = Object.fromEntries(['life', 'pm', 'home', 'otto'].filter((name) => cfg.agents?.[name])
    .map((name) => [`rupert-${name}`, own(name, name === 'life' ? 'RUPERT_LIFE_SWARM_KEY' : 'SWARM_API_KEY')]));
  // Agents of the operator's own, outside this repository.
  for (const [id, a] of Object.entries(keys.agents ?? {})) {
    agents[id] = { project: a.project, config: a.gcloud, account: a.account, deploy: a.deploy, key: a.key ?? 'SWARM_API_KEY', webhook: !!a.webhook, timer: a.timer };
  }
  const exchange = own('exchange');
  for (const [id, a] of Object.entries({ ...agents, exchange })) {
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(a.project ?? '')) throw new Error(`${id} has no valid project in the installation file`);
    if (a.config !== undefined && !/^[a-z][a-z0-9-]*$/.test(a.config)) throw new Error(`${id}: gcloud is the name of a gcloud configuration, not an account`);
  }
  for (const [project, p] of Object.entries(credentials)) for (const [name, kind] of Object.entries(p.secrets ?? {})) {
    if (!Object.hasOwn(CREDENTIALS.watch, kind)) throw new Error(`the credential list calls ${project}/${name} "${kind}", which is not a kind it knows`);
  }
  for (const [id, a] of Object.entries(agents)) if (credentials[a.project]?.agent !== id) throw new Error(`${id}'s project, ${a.project}, is not on the credential list`);
  if (!credentials[exchange.project]) throw new Error(`the exchange's project, ${exchange.project}, is not on the credential list`);
  const lens = keys.lens && {
    project: keys.lens.project, config: keys.lens.gcloud, service: keys.lens.service, identities: keys.lens.identities,
    url: https('keys.lens.url', keys.lens.url), contract: keys.lens.contract ?? 'rupert-swarm',
  };
  for (const k of ['project', 'service', 'identities']) if (lens && !lens[k]) throw new Error(`keys.lens has no ${k} in the installation file`);
  const bridge = keys.bridge && { ...agents['rupert-life'], properties: String(keys.bridge.properties ?? '').replace(/^~(?=\/)/, homedir()) };
  if (bridge && !agents['rupert-life']) throw new Error('keys.bridge needs agents.life in the installation file');
  if (bridge && !bridge.properties) throw new Error('keys.bridge has no properties in the installation file');
  return {
    agents, exchange, lens, bridge, credentials,
    url: https('exchangeUrl', cfg.exchangeUrl),
    /** Who has a lens token, by the name the lens knows them by: every agent, and the exchange itself. */
    lensAgents: lens ? { ...agents, 'rupert-exchange': exchange } : {},
  };
}

export function loadSettings(file = process.env.RUPERT_INSTALLATION) {
  if (!file) throw new Error('Set RUPERT_INSTALLATION to the private installation file. docs/credentials.md says what goes in it.');
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const cfg = read(file);
  if (!cfg.credentials) throw new Error('the installation file names no credentials list');
  return settingsFrom(cfg, read(resolve(dirname(resolve(file)), cfg.credentials)));
}

const live = {
  run: (args, input) => spawnSync('gcloud', args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }),
  http: fetch, now: Date.now, log: console.log,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  readFile: (path) => readFileSync(path, 'utf8'), writeFile: (path, text) => writeFileSync(path, text),
};

const configuration = (config) => (config ? [`--configuration=${config}`] : []);

/** gcloud for one project. Throws with gcloud's own first line; `ok` only asks whether it worked. */
function gcloudFor(d, { project, config }) {
  const call = (args, input) => d.run([...configuration(config), ...args, `--project=${project}`, '--quiet'], input);
  const must = (args, input) => {
    const r = call(args, input);
    if (r.status === 0) return (r.stdout ?? '').trim();
    const why = (r.stderr ?? '').split('\n').find((l) => l.trim()) ?? 'no reason given';
    const hint = /reauth|auth login|refresh/i.test(r.stderr ?? '') ? `\nSign in again: ${['gcloud', ...configuration(config), 'auth login'].join(' ')}` : '';
    throw new Error(`gcloud ${args.slice(0, 3).join(' ')} (${project}): ${why}${hint}`);
  };
  return { must, ok: (args) => call(args).status === 0 };
}

/** Names and dates only, with the exchange's sign-in, which has to be able to read them in every project. */
const look = (d, project, args) => {
  const r = d.run([...configuration(d.settings.exchange.config), ...args, `--project=${project}`, '--format=json', '--quiet']);
  return r.status === 0 ? JSON.parse(r.stdout) : null;
};

/** What the exchange has recorded about each agent's key: dates only, never a hash. */
export async function registry(d) {
  const { exchange } = d.settings;
  const token = gcloudFor(d, exchange).must(['auth', 'print-access-token']);
  const mask = ['keyRotatedAt', 'pendingSince', 'previousKeyValidUntil'].map((f) => `mask.fieldPaths=${f}`).join('&');
  const res = await d.http(`https://firestore.googleapis.com/v1/projects/${exchange.project}/databases/(default)/documents/agents?pageSize=100&${mask}`,
    { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`reading the exchange's registry: HTTP ${res.status}`);
  const out = {};
  for (const doc of (await res.json()).documents ?? []) {
    const f = (k) => doc.fields?.[k]?.stringValue ?? null;
    out[doc.name.split('/').pop()] = { registeredAt: doc.createTime, rotatedAt: f('keyRotatedAt'), pendingSince: f('pendingSince'), previousUntil: f('previousKeyValidUntil') };
  }
  return out;
}

export async function status(d) {
  const { agents } = d.settings;
  const reg = await registry(d);
  let fine = true;
  for (const id of new Set([...Object.keys(agents), ...Object.keys(reg)])) {
    const agent = agents[id];
    const r = reg[id];
    if (!r) { d.log(`-  ${id}: not registered on the exchange`); continue; }
    const age = Math.floor((d.now() - Date.parse(r.rotatedAt ?? r.registeredAt)) / DAY_MS);
    const notes = [r.rotatedAt ? `rotated ${age} days ago` : `NEVER ROTATED (registered ${age} days ago)`];
    let good = age <= MAX_AGE_DAYS && !!r.rotatedAt;
    if (!agent) { notes.push('not in the installation file'); good = false; }
    else {
      const found = look(d, agent.project, agent.timer ? ['scheduler', 'jobs', 'describe', agent.timer, `--location=${REGION}`] : ['secrets', 'describe', agent.key]);
      const next = agent.timer ? (found?.state === 'ENABLED' ? found.scheduleTime : undefined) : found?.rotation?.nextRotationTime;
      if (!found) { notes.push(`its ${agent.timer ? 'timer' : 'secret'} could not be read`); good = false; }
      else if (!next) { notes.push(agent.timer ? `its timer, ${agent.timer}, is off` : `NO SCHEDULE: schedule ${id}`); good = false; }
      else notes.push(`next ${day(next)}`);
    }
    if (r.pendingSince && d.now() - Date.parse(r.pendingSince) > DAY_MS) { notes.push(`a rotation from ${day(r.pendingSince)} was never confirmed`); good = false; }
    if (r.previousUntil && Date.parse(r.previousUntil) > d.now()) notes.push(`the old key still works until ${new Date(r.previousUntil).toLocaleString()}`);
    d.log(`${good ? 'ok' : '!!'} ${id}: ${notes.join('; ')}`);
    fine &&= good;
  }
  return othersStatus(d) && fine;
}

/** The credentials rotated by hand. */
function othersStatus(d) {
  const { exchange, bridge, lensAgents } = d.settings;
  let fine = true;
  const aged = (what, secret, project, next) => {
    const found = look(d, project, ['secrets', 'versions', 'list', secret, '--filter=state=ENABLED']);
    const age = found?.length ? Math.floor((d.now() - Math.max(...found.map((v) => Date.parse(v.createTime)))) / DAY_MS) : null;
    const good = age !== null && age <= BY_HAND_MAX_AGE_DAYS;
    d.log(`${good ? 'ok' : '!!'} ${what}: ${age === null ? 'could not be read' : `made ${age} days ago${good ? '' : `; run: ${next}`}`}`);
    fine &&= good;
  };
  aged(`${ADMIN_KEY} (exchange)`, ADMIN_KEY, exchange.project, 'admin-rotate');
  if (bridge) aged(`${BRIDGE_SECRET} (Life and the phone)`, BRIDGE_SECRET, bridge.project, 'bridge-rotate');
  for (const [id, { project }] of Object.entries(lensAgents)) aged(`lens token, ${id}`, LENS_TOKEN, project, `lens-rotate ${id}`);
  return fine;
}

/** Wait for the exchange to record a rotation that began after `sinceMs`. */
async function waitForRotation(d, id, sinceMs) {
  for (let i = 0; i < 30; i++) {
    await d.sleep(6_000);
    const at = (await registry(d))[id]?.rotatedAt;
    if (at && Date.parse(at) >= sinceMs) return at;
  }
  throw new Error(`${id} did not rotate within 3 minutes. Its current key still works. See ${FUNCTION}'s log in ${d.settings.agents[id].project}.`);
}

const projectNumber = (g, agent) => g.must(['projects', 'describe', agent.project, '--format=value(projectNumber)']);
/** The account an agent's functions run as: its own, or the project's default one when it was deployed without. */
const runsAs = (g, agent) => `serviceAccount:${agent.account ?? `${projectNumber(g, agent)}-compute@developer.gserviceaccount.com`}`;

function trigger(g, agent) {
  if (agent.timer) g.must(['scheduler', 'jobs', 'run', agent.timer, `--location=${REGION}`]);
  else g.must(['pubsub', 'topics', 'publish', TOPIC, `--attribute=eventType=SECRET_ROTATE,secretId=projects/${projectNumber(g, agent)}/secrets/${agent.key}`]);
}

function requireRotator(g, id, agent) {
  if (!g.ok(agent.timer ? ['scheduler', 'jobs', 'describe', agent.timer, `--location=${REGION}`] : ['functions', 'describe', FUNCTION, `--region=${REGION}`])) {
    throw new Error(`${agent.timer ?? FUNCTION} is not deployed in ${agent.project}. Deploy ${id} first: before that, a new key would not reach its running code.`);
  }
}

export async function schedule(d, id) {
  const agent = d.settings.agents[id];
  if (agent.timer) throw new Error(`${id} rotates on its own timer, ${agent.timer}, which its own deployment sets up; to rotate now: rotate ${id}`);
  const g = gcloudFor(d, agent);
  g.must(['secrets', 'describe', agent.key, '--format=json']);
  requireRotator(g, id, agent);
  const number = projectNumber(g, agent);
  const runtime = runsAs(g, agent);

  g.must(['beta', 'services', 'identity', 'create', '--service=secretmanager.googleapis.com']);   // succeeds when it is already there
  if (!g.ok(['pubsub', 'topics', 'describe', TOPIC])) g.must(['pubsub', 'topics', 'create', TOPIC]);
  // An identity created a moment ago can't be granted anything for the first several seconds.
  const publisher = ['pubsub', 'topics', 'add-iam-policy-binding', TOPIC, `--member=serviceAccount:service-${number}@gcp-sa-secretmanager.iam.gserviceaccount.com`, '--role=roles/pubsub.publisher'];
  for (let i = 0; ; i++) {
    try { g.must(publisher); break; } catch (err) { if (i === 5) throw err; await d.sleep(10_000); }
  }
  // The agent adds, lists, reads and disables versions of its own exchange secrets, nothing else.
  for (const s of agent.webhook ? [agent.key, WEBHOOK_SECRET] : [agent.key]) {
    for (const role of ['secretVersionManager', 'secretAccessor']) g.must(['secrets', 'add-iam-policy-binding', s, `--member=${runtime}`, `--role=roles/secretmanager.${role}`]);
  }
  const next = new Date(d.now() + PERIOD_DAYS * DAY_MS).toISOString().slice(0, 19) + 'Z';
  g.must(['secrets', 'update', agent.key, `--add-topics=projects/${agent.project}/topics/${TOPIC}`, `--rotation-period=${PERIOD_DAYS * 86_400}s`, `--next-rotation-time=${next}`]);
  d.log(`${id}: scheduled every ${PERIOD_DAYS} days, next ${next}`);

  const last = (await registry(d))[id]?.rotatedAt;
  if (last && d.now() - Date.parse(last) < DAY_MS) { d.log(`${id}: already rotated today (${last})`); return; }
  await rotate(d, id);
}

export async function rotate(d, id) {
  const agent = d.settings.agents[id];
  const g = gcloudFor(d, agent);
  requireRotator(g, id, agent);
  const since = d.now() - 5_000;
  d.log(`${id}: rotating now, this takes up to 3 minutes`);
  // New permissions can take a minute to apply; a try that fails leaves the current key in place, so ask once more.
  trigger(g, agent);
  const at = await waitForRotation(d, id, since).catch(() => { trigger(g, agent); return waitForRotation(d, id, since); });
  d.log(`${id}: rotated at ${at}. The old key works for 48 more hours.`);
}

/** Let the exchange's weekly check (functions/src/credential-age.ts) read names and dates, in each project on its list. Never a
 *  value: neither role can open a secret or make a key. A project marked `only` is not opened whole, just the secrets named. */
export function watch(d) {
  const { agents, exchange, lens, credentials } = d.settings;
  const member = `--member=${runsAs(gcloudFor(d, exchange), exchange)}`;
  const viewer = '--role=roles/secretmanager.viewer';
  for (const [project, p] of Object.entries(credentials)) {
    const g = gcloudFor(d, { project, config: ([...Object.values(agents), lens].find((a) => a?.project === project) ?? exchange).config });
    if (p.only) for (const s of Object.keys(p.secrets)) g.must(['secrets', 'add-iam-policy-binding', s, member, viewer]);
    else g.must(['projects', 'add-iam-policy-binding', project, member, viewer, '--condition=None']);
    if (p.deployer) g.must(['iam', 'service-accounts', 'add-iam-policy-binding', `${p.deployer}@${project}.iam.gserviceaccount.com`, member, '--role=roles/iam.serviceAccountViewer']);
    d.log(`${project}: the weekly check can read names and dates`);
  }
}

export async function revokeOld(d, id) {
  const r = (await registry(d))[id];
  if (!r?.rotatedAt) throw new Error(`${id} has never rotated, so there is no old key to revoke`);
  const minutes = (d.now() - Date.parse(r.rotatedAt)) / 60_000;
  if (minutes < REVOKE_AFTER_MIN) throw new Error(`${id} rotated ${Math.floor(minutes)} minutes ago. Wait until ${REVOKE_AFTER_MIN}, so every running instance has the new key.`);
  if (!r.previousUntil || Date.parse(r.previousUntil) <= d.now()) { d.log(`${id}: the old key has already stopped working`); return; }
  const g = gcloudFor(d, d.settings.exchange);
  // The version that function was deployed with: between admin-rotate and its deploy, the newest one is not accepted yet.
  const bound = services(g, ADMIN_KEY).find((s) => s.name === 'revokepreviouskey')?.version ?? 'latest';
  const res = await d.http(`${d.settings.url}/revokePreviousKey`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-key': valueOf(g, ADMIN_KEY, bound) }, body: JSON.stringify({ agentId: id }) });
  if (!res.ok) throw new Error(`revokePreviousKey: HTTP ${res.status}`);
  d.log(`${id}: the old key no longer works`);
}

// ── Credentials read at deploy: the exchange's admin key, each agent's lens token, the phone's secret ───────────────────

const valueOf = (g, secret, version) => g.must(['secrets', 'versions', 'access', version, `--secret=${secret}`]);
const addVersion = (g, secret, value) => g.must(['secrets', 'versions', 'add', secret, '--data-file=-'], value);
/** The enabled versions, newest first: { version: '3', createTime }. */
const versionsOf = (g, secret) => JSON.parse(g.must(['secrets', 'versions', 'list', secret, '--filter=state=ENABLED', '--format=json']))
  .map((v) => ({ version: v.name.split('/').pop(), createTime: v.createTime })).sort((a, b) => Number(b.version) - Number(a.version));
/** How this operator deploys an agent, when the installation file says. */
const deployStep = (what, { deploy }) => `deploy ${what}${deploy ? `: ${deploy}` : ''}`;

/** Every Cloud Run service (a Firebase function is one) that reads a secret, and the version it was deployed with. */
function services(g, secret) {
  return JSON.parse(g.must(['run', 'services', 'list', '--format=json'])).flatMap((s) => {
    // gcloud and Firebase bind a secret under an alias; the annotation has the real name: "<alias>:projects/<n>/secrets/<NAME>,…"
    const alias = {};
    const refs = [];
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      for (const pair of (o['run.googleapis.com/secrets'] ?? '').split(',')) alias[pair.split(':')[0]] = pair.split('/').pop();
      if (o.secretKeyRef) refs.push([o.secretKeyRef.name, o.secretKeyRef.key]);
      if (o.secretName) refs.push([o.secretName, o.items?.[0]?.key ?? 'latest']);
      Object.values(o).forEach(walk);
    };
    walk(s.spec);
    const ref = refs.find(([name]) => (alias[name] ?? name) === secret);
    if (!ref) return [];
    return [{ name: s.metadata.name, version: ref[1], readySince: s.status?.conditions?.find((c) => c.type === 'Ready')?.lastTransitionTime,
      serving: s.status?.latestReadyRevisionName === s.status?.latestCreatedRevisionName }];
  });
}

/** The services still running with something older than the newest version of a secret. */
function behind(g, secret, newest) {
  return services(g, secret).filter((s) => !s.serving || (s.version === 'latest'
    ? !(Date.parse(s.readySince) > Date.parse(newest.createTime))     // "latest" is read when an instance starts
    : s.version !== newest.version));
}

export async function adminRotate(d) {
  const { exchange } = d.settings;
  const g = gcloudFor(d, exchange);
  const [newest] = versionsOf(g, ADMIN_KEY);
  if (behind(g, ADMIN_KEY, newest).length) d.log('A new admin key is already stored, and the exchange is not using it yet.');
  else {
    addVersion(g, ADMIN_KEY, randomBytes(32).toString('base64url'));
    d.log('Stored a new admin key. The exchange keeps using the old one until it is deployed.');
  }
  d.log(`Next, ${deployStep('the exchange', exchange)}\nThen run admin-finish.`);
}

/** Does the exchange accept this admin key? The call names no agent, so it changes nothing: 400 past the key, 401 before it. */
async function adminAccepted(d, key) {
  const res = await d.http(`${d.settings.url}/revokePreviousKey`, { method: 'POST', headers: { 'x-admin-key': key, 'content-type': 'application/json' }, body: '{}' });
  if (res.status !== 400 && res.status !== 401) throw new Error(`revokePreviousKey: HTTP ${res.status}`);
  return res.status === 400;
}

export async function adminFinish(d) {
  const { exchange } = d.settings;
  const g = gcloudFor(d, exchange);
  const [newest, ...older] = versionsOf(g, ADMIN_KEY);
  if (!older.length) { d.log('Only one admin key is enabled, so there is nothing to finish.'); return; }
  if (!services(g, ADMIN_KEY).length) throw new Error(`no exchange function reads ${ADMIN_KEY}, which is not right; nothing was changed`);
  const late = behind(g, ADMIN_KEY, newest);
  if (late.length) throw new Error(`still on the old admin key: ${late.map((s) => s.name).join(', ')}. First, ${deployStep('the exchange', exchange)}`);
  const now = valueOf(g, ADMIN_KEY, newest.version);
  if (!(await adminAccepted(d, now))) throw new Error('the exchange does not accept the new admin key; nothing was changed');
  for (const { version } of older) {
    const old = valueOf(g, ADMIN_KEY, version);
    if (old !== now && await adminAccepted(d, old)) throw new Error(`the exchange still accepts version ${version}; nothing was changed`);
  }
  // Disabled, so that rolling a function back to an earlier revision cannot bring a leaked key back with it.
  for (const { version } of older) g.must(['secrets', 'versions', 'disable', version, `--secret=${ADMIN_KEY}`]);
  d.log(`The exchange accepts only the new admin key. Disabled, not deleted: version ${older.map((v) => v.version).join(', ')}.`);
}

/** The lens's list and the version it came from, checked as the lens checks it at start: a bad list would stop it starting. */
function readLensMap(g, name) {
  const [{ version }] = versionsOf(g, name);
  const raw = valueOf(g, name, version);
  let map;
  try { map = JSON.parse(raw); } catch { /* refused below */ }
  const text = (v) => typeof v === 'string' && v !== '' && v === v.trim();
  if (!Array.isArray(map) || !map.length || !map.every((e) => text(e?.token) && text(e?.operatorId)) || new Set(map.map((e) => e.token)).size !== map.length) {
    throw new Error(`${name} is not the list this expects; nothing was changed`);
  }
  return { version, raw, map };
}

const lensAccepts = async (d, token) => {
  const { url, contract } = d.settings.lens;
  const res = await d.http(`${url}/aperture/contract/version?agentId=${encodeURIComponent(contract)}`, { headers: { authorization: `Bearer ${token}`, 'x-holonograph-run-mode': 'production' } });
  if (!res.ok && res.status !== 401) throw new Error(`the lens answered HTTP ${res.status}`);
  return res.ok;
};

/** Restart the lens, which reads its list only when it starts, until `done` holds. The running one serves until the new one is ready. */
async function restartLens(d, g, done) {
  d.log('Restarting the lens: the same version, started again. The running one serves until the new one is ready.');
  g.must(['run', 'services', 'update', d.settings.lens.service, `--region=${REGION}`, `--update-labels=identities-loaded=${d.now()}`]);
  for (let i = 0; i < 20; i++) {
    if (await done().catch(() => false)) return;
    await d.sleep(6_000);
  }
  throw new Error('the lens restarted, but is not using the new list');
}

/** Store a changed list and have the lens load it. If it won't, the list it had goes back as the newest version. */
async function changeLensMap(d, g, before, map, done) {
  const { identities } = d.settings.lens;
  if (versionsOf(g, identities)[0].version !== before.version) throw new Error(`${identities} changed while this ran; nothing was changed. Run it again.`);
  addVersion(g, identities, JSON.stringify(map));
  try { await restartLens(d, g, done); } catch (err) {
    addVersion(g, identities, before.raw);
    throw new Error(`${err.message}. The list is back as it was; the lens loads it the next time it starts.`);
  }
}

/** An agent's own token and its entries on the lens's list, oldest first. A new token is always added last. */
function lensState(d, id) {
  const { lens, lensAgents } = d.settings;
  const own = gcloudFor(d, lensAgents[id]);
  const g = gcloudFor(d, lens);
  const [newest] = versionsOf(own, LENS_TOKEN);
  const before = readLensMap(g, lens.identities);
  const token = valueOf(own, LENS_TOKEN, newest.version);
  const listed = before.map.filter((e) => e.operatorId === id).map((e) => e.token);
  if (!listed.includes(token) || listed.length > 2) throw new Error(`the lens lists ${listed.length} token(s) for ${id}${listed.includes(token) ? '' : ', none of them the one it uses'}; nothing was changed`);
  return { own, g, newest, before, token, listed };
}

const afterLensRotate = (d, id) => `Next, ${deployStep(id, d.settings.lensAgents[id])}\nThen wait ${REVOKE_AFTER_MIN} minutes and run lens-finish ${id}.`;

export async function lensRotate(d, id) {
  const { own, g, before, token, listed } = lensState(d, id);
  if (listed.length === 2 && listed[1] === token) { d.log(`${id}: its new lens token is already stored.\n${afterLensRotate(d, id)}`); return; }
  // Two listed and still on the first: an earlier run stopped before storing the second. Carry on with that one.
  const next = listed[1] ?? `hgt_${randomBytes(32).toString('hex')}`;
  const both = async () => (await lensAccepts(d, next)) && (await lensAccepts(d, token));
  if (!listed[1]) await changeLensMap(d, g, before, [...before.map, { ...before.map.find((e) => e.token === token), token: next }], both);
  else if (!(await both())) await restartLens(d, g, both);
  addVersion(own, LENS_TOKEN, next);     // only now: a deploy at any moment before this still gets a token that works
  d.log(`${id}: the lens accepts its new token and its old one.\n${afterLensRotate(d, id)}`);
}

export async function lensFinish(d, id) {
  const { own, g, newest, before, token, listed } = lensState(d, id);
  if (listed.length === 1) { d.log(`${id}: the lens lists one token for it, so there is nothing to finish.`); return; }
  if (listed[1] !== token) throw new Error(`${id} has not stored its new lens token yet; run lens-rotate ${id}`);
  const late = behind(own, LENS_TOKEN, newest);
  if (late.length) throw new Error(`still on the old lens token: ${late.map((s) => s.name).join(', ')}.\n${afterLensRotate(d, id)}`);
  const fresh = services(own, LENS_TOKEN).filter((s) => d.now() - Date.parse(s.readySince) < REVOKE_AFTER_MIN * 60_000);
  if (fresh.length) throw new Error(`${id} was deployed less than ${REVOKE_AFTER_MIN} minutes ago, and work it had already started may still use the old token. Run this again then.`);
  const old = listed[0];
  await changeLensMap(d, g, before, before.map.filter((e) => e.token !== old), async () => (await lensAccepts(d, token)) && !(await lensAccepts(d, old)));
  d.log(`${id}: the lens refuses its old token and accepts the new one.`);
}

/** When Life last accepted the "newest" or the "previous" phone secret since a time, or null. Names no value. */
function lastBridgeUse(g, which, sinceMs) {
  const filter = [`jsonPayload.message="${BRIDGE_LOG}"`, `jsonPayload.secret="${which}"`, 'resource.labels.service_name!="getbraininsights"', `timestamp>="${new Date(sinceMs).toISOString()}"`].join(' AND ');
  return JSON.parse(g.must(['logging', 'read', filter, '--limit=1', '--format=json']) || '[]')[0]?.timestamp ?? null;
}

/** Asks a Life endpoint that only reads. Its own log lines don't count as the phone's. */
async function bridgeAccepted(d, secret) {
  const res = await d.http(`https://${REGION}-${d.settings.bridge.project}.cloudfunctions.net/getBrainInsights`, { headers: { authorization: `Bearer ${secret}` } });
  if (!res.ok && res.status !== 401) throw new Error(`getBrainInsights: HTTP ${res.status}`);
  return res.ok;
}

export async function bridgeRotate(d) {
  const { bridge } = d.settings;
  const g = gcloudFor(d, bridge);
  const line = /^BRIDGE_SECRET=.*$/gm;
  const text = d.readFile(bridge.properties);
  if (text.match(line)?.length !== 1) throw new Error(`${bridge.properties} should have one BRIDGE_SECRET line; nothing was changed`);
  const [newest, ...older] = versionsOf(g, BRIDGE_SECRET);
  let value;
  if (older.length) value = valueOf(g, BRIDGE_SECRET, newest.version);      // under way already: carry on with that one
  else {
    // Life only logs this once it accepts two. Without that, the next deploy would cut the phone off.
    if (!lastBridgeUse(g, 'newest', d.now() - DAY_MS)) throw new Error('Life has not logged which secret the phone used in the last day, so the code that accepts two may not be deployed. Deploy Life, let the phone sync, then run this again. Nothing was changed.');
    value = randomBytes(32).toString('hex');
    addVersion(g, BRIDGE_SECRET, value);
    d.log('Stored a new phone secret.');
  }
  for (let i = 0; !(await bridgeAccepted(d, value)); i++) {
    if (i === 10) throw new Error('Life does not accept the new secret. The old one still works and the app\'s build was not touched. Run this again in a few minutes.');
    await d.sleep(15_000);
  }
  d.writeFile(bridge.properties, text.replace(line, `BRIDGE_SECRET=${value}`));
  d.log(`Life accepts it, and it is in ${bridge.properties}.
Next:
  1. Build the phone app and install it.
  2. ${deployStep('Life', bridge)}
  3. ${BRIDGE_QUIET_HOURS} hours after the install: bridge-finish
Until then the phone works with either secret.`);
}

export async function bridgeFinish(d) {
  const { bridge } = d.settings;
  const g = gcloudFor(d, bridge);
  const [newest, ...older] = versionsOf(g, BRIDGE_SECRET);
  if (!older.length) { d.log('Only one phone secret is enabled, so there is nothing to finish.'); return; }
  // A function can't start on a version that has been disabled, so every one of them has to have moved on first.
  const late = behind(g, BRIDGE_SECRET, newest);
  if (late.length) throw new Error(`${late.length} of Life's functions were deployed with the old secret and would not start without it. First, ${deployStep('Life', bridge)}`);
  if (!lastBridgeUse(g, 'newest', Date.parse(newest.createTime) + BRIDGE_SETTLE_MIN * 60_000)) throw new Error('the phone has not used the new secret yet. Install the rebuilt app and let it sync. Nothing was changed.');
  const still = lastBridgeUse(g, 'previous', d.now() - BRIDGE_QUIET_HOURS * 3_600_000);
  if (still) throw new Error(`something still used the old secret at ${still.slice(0, 16)}Z. Run this again once ${BRIDGE_QUIET_HOURS} hours have passed without that. Nothing was changed.`);
  const old = older.map(({ version }) => valueOf(g, BRIDGE_SECRET, version));
  for (const { version } of older) g.must(['secrets', 'versions', 'disable', version, `--secret=${BRIDGE_SECRET}`]);
  d.log('Disabled the old secret, not deleted. Waiting for Life to stop accepting it, up to 10 minutes.');
  for (let i = 0; ; i++) {
    const results = await Promise.all(old.map((v) => bridgeAccepted(d, v)));
    if (!results.includes(true)) break;
    if (i === 40) throw new Error('Life still accepts the old secret 10 minutes after it was disabled');
    await d.sleep(15_000);
  }
  if (!(await bridgeAccepted(d, valueOf(g, BRIDGE_SECRET, newest.version)))) throw new Error(`Life does not accept the new secret either. To go back: ${['gcloud', ...configuration(bridge.config), 'secrets versions enable', older[0].version].join(' ')} --secret=${BRIDGE_SECRET} --project=${bridge.project}`);
  d.log('Life refuses the old secret and accepts the new one.');
}

export async function main(argv, d = live) {
  const [command, id] = argv;
  const forAgent = { schedule, rotate, 'revoke-old': revokeOld };
  const forLens = { 'lens-rotate': lensRotate, 'lens-finish': lensFinish };
  const forBridge = { 'bridge-rotate': bridgeRotate, 'bridge-finish': bridgeFinish };
  const alone = { 'admin-rotate': adminRotate, 'admin-finish': adminFinish, ...forBridge, watch };
  const has = (o, k) => Object.hasOwn(o, k ?? '');
  const usage = `usage: agent-keys.mjs status | ${Object.keys(alone).join(' | ')} | ${Object.keys(forAgent).join('|')} <agent> | ${Object.keys(forLens).join('|')} <agent or rupert-exchange>`;
  if (id ? !has(forAgent, command) && !has(forLens, command) : command !== 'status' && !has(alone, command)) { d.log(usage); return 2; }
  d = { ...d, settings: d.settings ?? loadSettings() };
  const { agents, lens, lensAgents, bridge } = d.settings;
  if (command === 'status') return (await status(d)) ? 0 : 1;
  if (has(forLens, command) && !lens) throw new Error('the installation file has no keys.lens, so there is no list of lens tokens to change');
  if (has(forBridge, command) && !bridge) throw new Error('the installation file has no keys.bridge, so there is no phone app to give a new secret');
  if (!id) await alone[command](d);
  else if (has(forAgent, command) && has(agents, id)) await forAgent[command](d, id);
  else if (has(forLens, command) && has(lensAgents, id)) await forLens[command](d, id);
  else { d.log(`${usage}\nagents: ${Object.keys(agents).join(', ')}`); return 2; }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err.message); process.exitCode = 1; });
}
