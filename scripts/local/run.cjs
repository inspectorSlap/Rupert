// npm run local: Life, PM, Home, Otto, the Exchange, both web apps and the kiosk's page on this computer, with invented data.
// The agents run their real packaged builds. Nothing they send leaves the computer; it shows on the control page instead.
const { fork, spawn, execFile } = require('node:child_process');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { homedir, tmpdir } = require('node:os');
const { extname, join, resolve } = require('node:path');
const { parseArgs, promisify } = require('node:util');
const { NAMES, account, installation, project } = require('./installation.cjs');
const { serveMail } = require('./mail.cjs');
const { World } = require('./world.cjs');
const { due } = require('./clock.cjs');
const day = require('./day.cjs');
const control = require('./control.cjs');
const { claim, listen } = require('./ports.cjs');

const root = resolve(__dirname, '../..');
const run = promisify(execFile);

const HELP = `npm run local -- [options]

  --model pretend   Free. No model is asked, so answers are scripted. This is the default.
  --model claude    Asks Claude directly. Costs money. Needs ANTHROPIC_API_KEY.
  --model lens      Asks Claude through a lens on this computer. Costs money. Needs RUPERT_LOCAL_LENS (its address)
                    and RUPERT_LOCAL_LENS_TOKEN (an agent token). Register agents/aperture/contract.template.json first.
  --clock on|off    Run the agents' scheduled jobs on time. On by default for the pretend model and off for a paid one.
  --port 4600       First of the ports used. The control page is on this one.
  --skip-build      Use the builds already there.
  --only life,pm    Start only these agents: life, pm, home, otto, exchange. Without exchange, each works alone.
  --addon <file>    Attach the private Life add-on, its dashboard, its contract and Life's settings named in an installation
                    file. Accounts, addresses and data stay invented, and the other agents keep their invented settings.
`;

function options(argv) {
  const { values } = parseArgs({ args: argv, options: { model: { type: 'string', default: 'pretend' }, clock: { type: 'string' }, port: { type: 'string', default: '4600' }, 'skip-build': { type: 'boolean' }, only: { type: 'string' }, addon: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) return null;
  const kind = values.model, env = process.env;
  if (!['pretend', 'claude', 'lens'].includes(kind)) throw new Error(`--model must be pretend, claude or lens, not ${kind}`);
  if (kind === 'claude' && !env.ANTHROPIC_API_KEY) throw new Error('--model claude needs ANTHROPIC_API_KEY');
  if (kind === 'lens' && !(env.RUPERT_LOCAL_LENS && env.RUPERT_LOCAL_LENS_TOKEN)) throw new Error('--model lens needs RUPERT_LOCAL_LENS and RUPERT_LOCAL_LENS_TOKEN');
  if (kind === 'lens' && !['127.0.0.1', 'localhost'].includes(new URL(env.RUPERT_LOCAL_LENS).hostname)) throw new Error('RUPERT_LOCAL_LENS must be on this computer');
  if (values.clock && !['on', 'off'].includes(values.clock)) throw new Error('--clock must be on or off');
  const only = values.only?.split(',').map((n) => n.trim()).filter(Boolean) ?? NAMES;
  if (!only.length || only.some((n) => !NAMES.includes(n))) throw new Error(`--only takes ${NAMES.join(', ')}, separated by commas`);
  if (values.addon && !only.includes('life')) throw new Error('--addon needs life');
  const model = { kind, key: env.ANTHROPIC_API_KEY, url: env.RUPERT_LOCAL_LENS, token: env.RUPERT_LOCAL_LENS_TOKEN };
  return { model, clock: values.clock ? values.clock === 'on' : kind === 'pretend', port: Number(values.port), build: !values['skip-build'], only, addon: values.addon && resolve(values.addon) };
}

async function build(names) {
  const parts = ['agents/exchange/functions', 'agents/life', 'agents/pm/functions', 'agents/home/functions', 'agents/otto/functions', 'agents/otto/kiosk'].filter((p) => names.includes(p.split('/')[1]));
  const bare = parts.filter((p) => !existsSync(join(root, p, 'node_modules')) && p !== 'agents/exchange/functions');
  if (bare.length) throw new Error(`Install packages first: ${bare.map((p) => `npm --prefix ${p} ci`).join(' && ')}`);
  await Promise.all(parts.map((p) => run('npm', ['--prefix', p, 'run', 'build'], { cwd: root, maxBuffer: 50e6 }).catch((err) => { throw new Error(`${p} did not build:\n${err.stdout}${err.stderr}`); })));
}

/** Firebase's own database emulator, started here so it can hand document changes to the agents. */
function firestoreJar() {
  const folder = process.env.FIREBASE_EMULATORS_PATH ?? join(homedir(), '.cache/firebase/emulators');
  const jar = existsSync(folder) && readdirSync(folder).filter((f) => /^cloud-firestore-emulator-v[\d.]+\.jar$/.test(f)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  if (!jar) throw new Error('The Firestore emulator is missing. Run: firebase setup:emulators:firestore');
  return join(folder, jar);
}

async function until(what, check, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) if (await check().catch(() => false)) return;
  throw new Error(`${what} did not start`);
}

// The image the cross-agent check already uses.
const BIGQUERY = 'ghcr.io/goccy/bigquery-emulator@sha256:f4e428d265a93dc5ce36c294e1c584c7c9b384117d47ab8ddbb63d8d50b7f393';
async function startBigQuery(owner) {
  const started = await run('docker', ['run', '--rm', '-d', '--pull=never', '-p', '127.0.0.1::9050', BIGQUERY, `--project=${owner}`, '--dataset=reports']).catch(() => { throw new Error('Docker is not running, or the BigQuery emulator image is missing.'); });
  const container = started.stdout.trim();
  const url = `http://${(await run('docker', ['port', container, '9050'])).stdout.trim().split('\n')[0]}`;
  const rows = day.sales.map(([client, store, total]) => `STRUCT('${client}' AS client, '${store}' AS store, ${total} AS total)`).join(', ');
  const ask = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ useLegacySql: false, query: `CREATE TABLE \`${owner}.reports.sales\` AS SELECT * FROM UNNEST([${rows}])` }) };
  try { await until('BigQuery', async () => (await fetch(`${url}/bigquery/v2/projects/${owner}/queries`, ask)).ok, 30); } catch (err) { await run('docker', ['stop', '-t', '1', container]); throw err; }
  return { container, url };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
const WEB = { 'cache-control': 'no-store', 'content-security-policy': `connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; form-action 'self'` };
/** The file in `folder` a web address asks for, or its first page. */
function wanted(folder, url) {
  const file = join(folder, decodeURIComponent(new URL(url, 'http://local').pathname));
  return file.startsWith(`${folder}/`) && statSync(file, { throwIfNoEntry: false })?.isFile() ? file : join(folder, 'index.html');
}

async function start({ model, clock = false, port = 4600, build: rebuild = true, only = NAMES, addon, scripted, say = console.log }) {
  const names = NAMES.filter((n) => only.includes(n)), on = (...all) => all.every((n) => names.includes(n));
  const ports = Object.fromEntries(['control', 'web', 'pmWeb', 'world', 'events', 'database', 'databaseSocket', 'exchange', 'life', 'pm', 'home', 'lifeAuth', 'lifeAuthHub', 'lifeAuthLog', 'pmAuth', 'pmAuthHub', 'pmAuthLog', 'otto', 'kiosk', 'ottoAuth', 'ottoAuthHub', 'ottoAuthLog', 'smtp', 'imap'].map((name, i) => [name, port + i]));
  await claim(ports);
  const folder = mkdtempSync(join(tmpdir(), 'rupert-local-'));
  const children = [], servers = [], records = [], jobs = new Map(), agents = {}, logs = Object.fromEntries([...names, 'database', 'sign-in'].map((n) => [n, []]));
  const calls = [];
  let clockTimer, container, timers = [], busy = 0, stopped = false;
  const record = (entry) => { records.push({ id: records.length + 1, at: new Date().toISOString(), ...entry }); if (records.length > 5000) records.shift(); };
  const log = (name, chunk) => { if (process.env.RUPERT_LOCAL_ECHO) process.stdout.write(`[${name}] ${chunk}`); const lines = logs[name]; lines.push(...String(chunk).split('\n').filter(Boolean)); if (lines.length > 4000) lines.splice(0, lines.length - 4000); };
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(clockTimer);
    for (const t of timers) clearTimeout(t);
    for (const s of servers) { s.close(); s.closeAllConnections?.(); }
    await Promise.all(children.map((c) => new Promise((done) => {
      if (c.exitCode !== null || c.signalCode) return done();
      const hard = setTimeout(() => c.kill('SIGKILL'), 5000);
      c.once('exit', () => { clearTimeout(hard); done(); });
      return c.kill('SIGTERM');
    })));
    if (container) await run('docker', ['stop', '-t', '1', container]).catch(() => {});
    rmSync(folder, { recursive: true, force: true });
  };
  const child = (name, process_) => {
    children.push(process_);
    for (const stream of [process_.stdout, process_.stderr]) stream.on('data', (chunk) => log(name, chunk));
    process_.on('exit', (code) => { if (!stopped) { record({ agent: name, kind: 'problem', title: `${name} stopped (${code})`, detail: logs[name].slice(-20).join('\n') }); say(`${name} stopped. Its last lines:\n${logs[name].slice(-20).join('\n')}`); } });
    return process_;
  };

  try {
    if (rebuild) { say('Building the agents…'); await build(names); }
    const post = async (name, path, body = {}, headers = {}) => {
      const reply = await fetch(`http://127.0.0.1:${ports[name]}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      const text = await reply.text();
      let value = text;
      try { value = JSON.parse(text); } catch { /* plain text */ }
      return { status: reply.status, body: value };
    };
    const must = async (...args) => { const r = await post(...args); if (r.status >= 300) throw new Error(`${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`); return r.body; };
    const job = async (name, fn, body = {}) => { busy++; try { return await must(name, `_run/${fn}`, body); } finally { busy--; } };
    const setup = installation(folder, model, ports, addon, names);
    const packages = join(folder, 'packages');
    const bridge = { authorization: `Bearer ${setup.bridge}` };
    await run(process.execPath, [join(root, 'scripts/stage-iam.cjs'), setup.file, packages]);

    const { privateKey, publicKey: certificate } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const world = new World({ ticketSecret: setup.ticketSecret, runTask: (name, fn, data) => job(name, fn, data).catch(() => {}), operator: setup.operator, privateKey, certificate, record, lensUrl: model.url, model: { ...model, scripted }, inside: Object.fromEntries(NAMES.map((n) => [`${n}.rupert.test`, ports[n]])) });
    timers = world.timers;
    await world.listen(ports.world);
    servers.push(world.server, ...await serveMail(ports, record));

    say('Starting the database and sign-in…');
    const base = { PATH: process.env.PATH, HOME: process.env.HOME };
    child('database', spawn('java', ['-Duser.language=en', '-jar', firestoreJar(), '--host', '127.0.0.1', '--port', ports.database, '--websocket_port', ports.databaseSocket, '--functions_emulator', `127.0.0.1:${ports.events}`], { env: base }));
    const signedInto = ['life', 'pm', 'otto'].filter((n) => on(n));
    for (const name of signedInto) {
      const prefix = `${name}Auth`;
      const config = join(folder, `sign-in-${name}.json`);
      writeFileSync(config, JSON.stringify({ emulators: { auth: { host: '127.0.0.1', port: ports[prefix] }, hub: { host: '127.0.0.1', port: ports[`${prefix}Hub`] }, logging: { host: '127.0.0.1', port: ports[`${prefix}Log`] }, ui: { enabled: false } } }));
      child('sign-in', spawn('firebase', ['emulators:start', '--only', 'auth', '--project', project(name), '--config', config], { cwd: folder, env: base }));
    }

    const bigquery = on('life', 'pm', 'exchange') && startBigQuery(project('pm')).then((b) => { world.bigquery = b.url; container = b.container; }, (err) => { record({ agent: 'pm', kind: 'problem', title: 'Client data questions are off', detail: err.message }); say(`Client data questions are off: ${err.message}`); });

    // Document changes arrive here, and go to the agent that owns the project.
    const events = http.createServer((req, res) => {
      const [, owner, trigger] = /\/projects\/demo-rupert-([a-z]+)\/triggers\/([^/?]+)/.exec(req.url) ?? [];
      if (owner === 'life' && trigger === 'local-phone') {
        // The operator's phone: asked to sync, it says it has.
        let text = '';
        req.on('data', (c) => { text += c; }).on('end', () => { res.writeHead(204).end(); if (Buffer.from(text, 'base64').includes('sync')) post('life', 'completeSync', { sources: { health_connect: { status: 'ok' } }, hadError: false }, bridge).catch(() => {}); });
        return;
      }
      if (!agents[owner]) { req.resume(); res.writeHead(404).end(); return; }
      req.pipe(http.request({ host: '127.0.0.1', port: ports[owner], method: 'POST', path: `/_event/${trigger}`, headers: req.headers }, (r) => { res.writeHead(r.statusCode); r.pipe(res); })).on('error', () => res.writeHead(502).end());
    });
    await listen(events, ports.events);
    servers.push(events);
    const up = (p, path = '/') => async () => (await fetch(`http://127.0.0.1:${p}${path}`)).status < 500;
    await Promise.all([until('The database', up(ports.database)), ...signedInto.map((name) => until(`Sign-in for ${name}`, up(ports[`${name}Auth`])))]);
    for (const name of names) {
      const file = ['firestore.rules.local', 'firestore.rules'].map((f) => join(packages, name, f)).find(existsSync);
      const reply = await fetch(`http://127.0.0.1:${ports.database}/emulator/v1/projects/${project(name)}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: readFileSync(file, 'utf8') }] } }) });
      if (!reply.ok) throw new Error(`The database refused ${name}'s rules: ${await reply.text()}`);
    }

    const watch = async (name, trigger, { type, database = '(default)', namespace = '(default)', document }) => {
      const reply = await fetch(`http://127.0.0.1:${ports.database}/emulator/v1/projects/${project(name)}/eventarcTrigger?eventarcTriggerId=${trigger}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventType: type, database, namespace, document: { value: document, matchType: 'PATH_PATTERN' } }) });
      if (!reply.ok) throw new Error(`The database refused ${name}'s ${trigger}: ${await reply.text()}`);
    };
    if (on('life')) await watch('life', 'local-phone', { type: 'google.cloud.firestore.document.v1.created', document: '_capturedPush/{id}' });

    say('Starting the agents…');
    await Promise.all(names.map(async (name) => {
      const cwd = join(packages, name, 'functions');
      const credentials = join(folder, `${name}-google.json`);
      writeFileSync(credentials, JSON.stringify({ type: 'service_account', project_id: project(name), private_key_id: 'local', private_key: privateKey, client_email: account(name), client_id: '1', token_uri: 'https://oauth2.googleapis.com/token' }), { mode: 0o600 });
      symlinkSync([`agents/${name}/functions/node_modules`, `agents/${name}/node_modules`, 'node_modules'].map((p) => join(root, p)).find((p) => existsSync(join(p, 'firebase-functions'))), join(cwd, 'node_modules'));
      const process_ = child(name, fork(join(__dirname, 'agent.cjs'), [], {
        cwd, silent: true, execArgv: ['--enable-source-maps', '--require', join(__dirname, 'wall.cjs'), `--env-file=.env.${project(name)}`],
        env: {
          ...base, ...setup.secrets[name], GCLOUD_PROJECT: project(name), GOOGLE_CLOUD_PROJECT: project(name), FIREBASE_CONFIG: JSON.stringify({ projectId: project(name) }), GOOGLE_APPLICATION_CREDENTIALS: credentials,
          METADATA_SERVER_DETECTION: 'none', FIRESTORE_EMULATOR_HOST: `127.0.0.1:${ports.database}`, ...(ports[`${name}Auth`] ? { FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${ports[`${name}Auth`]}` } : {}),
          PUSH_SINK: 'local', RUPERT_LOCAL_AGENT: name, RUPERT_LOCAL_PORT: ports[name], RUPERT_LOCAL_WORLD: ports.world, RUPERT_LOCAL_SMTP: ports.smtp, RUPERT_LOCAL_IMAP: ports.imap,
        },
      }));
      const functions = await new Promise((ready, fail) => {
        process_.once('exit', (code) => fail(new Error(`${name} did not start (${code}):\n${logs[name].slice(-30).join('\n')}`)));
        process_.on('message', (m) => {
          if (m.ready) return ready(m.ready);
          if (m.called) return calls.push({ agent: name, name: m.called });
          const job = jobs.get(`${name}/${m.ran}`);
          if (job) Object.assign(job, { runs: job.runs + 1, last: new Date().toISOString(), ms: m.ms, error: m.error });
          if (m.error) record({ agent: name, kind: 'problem', title: `${m.ran} failed`, detail: m.error });
          return undefined;
        });
      });
      agents[name] = { functions, port: ports[name] };
      for (const f of functions.filter((x) => x.kind !== 'web')) jobs.set(`${name}/${f.name}`, { agent: name, ...f, runs: 0 });
      for (const f of functions.filter((x) => x.kind === 'document')) await watch(name, f.name, f.event);
    }));

    const person = (email) => ({ sub: `local-${email}`, email, email_verified: true, name: 'Robin Ellis' });
    const signIn = async (name, email) => {
      const idToken = JSON.stringify(person(email));
      const reply = await fetch(`http://127.0.0.1:${ports[`${name}Auth`]}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=local`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) });
      const body = await reply.json();
      if (!body.idToken) throw new Error(`Sign-in for ${name} failed: ${JSON.stringify(body)}`);
      return { authorization: `Bearer ${body.idToken}` };
    };
    const asOperator = { life: () => signIn('life', setup.operator.personal), pm: () => signIn('pm', setup.operator.work) };
    const call = async (name, fn, data = {}) => { const r = await must(name, fn, { data }, await asOperator[name]()); return r.result; };

    /** A new email reaches the work mailbox, and Gmail tells PM. */
    const receive = async (message) => {
      const added = world.mail.work.add(message);
      record({ agent: 'outside', kind: 'email received', title: `From ${message.from}: ${message.subject}`, detail: message.body });
      await job('pm', 'processGmailNotification', { data: { emailAddress: setup.operator.work, historyId: added.historyId } });
      return added;
    };

    /** One of the phone's own step records, five minutes long and ending a minute before `now`. */
    const steps = (now, count) => ({ deviceId: 'local-phone', sessionDate: day.localDate(now), stepRecords: [{ origin: 'com.android.healthconnect.phone.local', start: day.iso(now - 5 * 60_000), end: day.iso(now - 60_000), count }] });

    say('Loading the invented data…');
    const registrations = JSON.parse(readFileSync(join(packages, 'registrations.json'), 'utf8'));
    for (const { agentId, name, trustLevel, accessScopes, webhookUrl } of registrations) {
      await must('exchange', 'registerAgent', { agentId, name, trustLevel, accessScopes, webhookUrl, apiKey: setup.keys[agentId].key, webhookSecret: webhookUrl ? setup.keys[agentId].webhook : undefined }, { 'x-admin-key': setup.admin });
    }
    if (on('pm')) {
      const pmAuth = await asOperator.pm();
      await must('pm', 'seedConfig', {}, pmAuth);
      await must('pm', 'seedSenders', {}, pmAuth);
      await must('pm', 'setupWatch', {}, pmAuth);
      for (const teamId of setup.workspaces) await must('pm', 'registerClickUpWebhook', { teamId }, pmAuth);
    }
    if (on('life')) {
      for (const fn of ['seedSignals', 'seedScripts', 'seedTickConfigFn', 'seedProfileData', 'seedResearchProgram', 'seedResearchProjectsFn']) await must('life', fn, {}, bridge);
      await must('life', 'ultrahumanBackfill', { start: day.localDate(Date.now() - 34 * day.DAY), end: day.localDate(Date.now()) }, bridge);
      await must('life', 'registerDevice', { fcmToken: 'local-phone', deviceModel: 'Local phone' }, bridge);
      // The phone's step count is known to work: a few steps yesterday, too few to be a wake-up.
      await must('life', 'ingestHealth', steps(Date.now() - day.DAY, 5), bridge);
    }

    // Otto's own commands, run from his package as his README says, on this database.
    const otto = async (...args) => (await run(process.execPath, args, { cwd: join(packages, 'otto/functions'), env: { ...base, GCLOUD_PROJECT: project('otto'), FIRESTORE_EMULATOR_HOST: `127.0.0.1:${ports.database}` } })).stdout.trim();
    if (on('otto')) { await otto('lib/scripts/seed.js'); await otto('lib/scripts/ottoctl.js', 'engine', 'v2'); }
    /** A new code that signs the kiosk's page in, as an operator makes one. */
    const kioskCode = () => otto('-e', "const e=require('./lib/lib/device-enrollment');e.issueDeviceEnrollment(require('firebase-admin/firestore').getFirestore(require('firebase-admin/app').initializeApp({projectId:process.env.GCLOUD_PROJECT}))).then((r)=>console.log(e.formatEnrollmentCode(r.code)))");

    await bigquery;
    // One round of the jobs that only read, so the pages have something to show. None of them asks a model.
    const first = { life: ['pollEnvironment', 'pollUltrahuman', 'scheduledDataRefresh', 'signalProcessor', 'dailySignalRollups'], pm: ['syncClickUpTasks'], home: ['weatherRefresh'], otto: ['postRiddle'] };
    await Promise.all(Object.entries(first).filter(([name]) => on(name)).map(async ([name, list]) => { for (const fn of list) await job(name, fn).catch(() => {}); }));
    // One at a time: Life can lose one of two reports that arrive together, and it uses Otto only once it has his.
    for (const name of ['life', 'pm', 'home', 'otto']) if (jobs.has(`${name}/${name}StatusHeartbeat`)) await job(name, `${name}StatusHeartbeat`).catch(() => {});

    /** The phone's own step records after a night's sleep: what tells Rupert the operator is up. */
    const wake = () => must('life', 'ingestHealth', steps(Date.now(), 40), bridge);

    // The web apps, with only their addresses changed so they talk to this computer. The browser refuses any other address
    // they try to send data to. The pages still load Google's Firebase library and fonts, as the real ones do.
    const site = (name, webPort, authPort) => {
      const folder_ = join(packages, name, 'hosting.local');
      const file = join(folder_, 'app.js'), text = readFileSync(file, 'utf8'), line = 'firebase.initializeApp(FIREBASE_CONFIG);';
      if (!text.includes(line)) throw new Error(`${name}'s web app no longer starts Firebase with "${line}"`);
      const local = [`firebase.auth().useEmulator('http://127.0.0.1:${authPort}', { disableWarnings: true });`,
        // The sign-in button signs the invented operator in, with no Google account to pick.
        `firebase.auth().signInWithPopup = () => firebase.auth().signInWithCredential(firebase.auth.GoogleAuthProvider.credential(${JSON.stringify(JSON.stringify(person(name === 'pm' ? setup.operator.work : setup.operator.personal)))}));`,
        `firebase.firestore().useEmulator('127.0.0.1', ${ports.database});`,
        `firebase.app().functions('us-central1').useEmulator('127.0.0.1', ${ports[name]});`, `firebase.functions().useEmulator('127.0.0.1', ${ports[name]});`];
      writeFileSync(file, text.replace(line, `${line}\n${local.join('\n')}`));
      const own = Object.fromEntries([['https://pm.rupert.test/dashboard', `http://127.0.0.1:${ports.pmWeb}`]].concat(NAMES.map((n) => [`https://${n}.rupert.test`, `http://127.0.0.1:${ports[n]}`])));
      const server = http.createServer((req, res) => {
        const { pathname } = new URL(req.url, 'http://local');
        if (name === 'pm' && pathname.startsWith('/api')) return req.pipe(http.request({ host: '127.0.0.1', port: ports.pm, method: req.method, path: `/api${req.url}`, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); })).on('error', () => res.writeHead(502).end());
        const found = wanted(folder_, req.url);
        let body = readFileSync(found);
        if (/\.(js|html)$/.test(found)) body = Object.entries(own).reduce((s, [from, to]) => s.replaceAll(from, to), body.toString('utf8'));
        res.writeHead(200, { ...WEB, 'content-type': TYPES[extname(found)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin-allow-popups' });
        return res.end(body);
      });
      servers.push(server);
      return listen(server, webPort);
    };
    // The kiosk's page takes its addresses from its settings, so only those change.
    const kioskSite = () => {
      const { fillPage, kioskSettings } = require('../../agents/otto/functions/lib/profile/kiosk');
      const kioskPage = fillPage(readFileSync(join(root, 'agents/otto/kiosk/dist/index.html'), 'utf8'), {
        ...kioskSettings(JSON.parse(readFileSync(setup.config.agents.otto.profile, 'utf8'))), emulators: { firestore: ports.database, auth: ports.ottoAuth, functions: ports.otto },
      });
      const kiosk = http.createServer((req, res) => {
        const found = wanted(join(packages, 'otto/kiosk/dist'), req.url);
        res.writeHead(200, { ...WEB, 'content-type': TYPES[extname(found)] ?? 'text/plain' }).end(found.endsWith('/dist/index.html') ? kioskPage : readFileSync(found));
      });
      servers.push(kiosk);
      return listen(kiosk, ports.kiosk);
    };
    await Promise.all([on('life') && site('life', ports.web, ports.lifeAuth), on('pm') && site('pm', ports.pmWeb, ports.pmAuth), on('otto') && kioskSite()]);

    const local = { agents, call, calls, day, folder, job, jobs, kioskCode, logs, model, operator: setup.operator, ports, post, receive, record, records, setup, stop, wake, world, bridge, asOperator, idle: () => busy === 0 };
    local.store = async (name, path) => {
      const reply = await fetch(`http://127.0.0.1:${ports.database}/v1/projects/${project(name)}/databases/(default)/documents/${path}`, { headers: { authorization: 'Bearer owner' } });
      return reply.status === 404 ? null : reply.json();
    };
    /** Every document an agent holds. */
    local.dump = async (name) => (await fetch(`http://127.0.0.1:${ports.database}/v1/projects/${project(name)}/databases/(default)/documents:runQuery`, { method: 'POST', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ structuredQuery: { from: [{ allDescendants: true }] } }) })).json();
    /** Pushes go to a collection of Life's own, which is how it captures them when PUSH_SINK is set. */
    local.pushes = async () => ((await local.store('life', '_capturedPush?pageSize=100'))?.documents ?? []).map((d) => {
      const flat = (v) => (v?.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, flat(x)])) : v?.arrayValue ? (v.arrayValue.values ?? []).map(flat) : v && Object.values(v)[0]);
      const message = flat(d.fields.message);
      return { at: d.createTime, title: message.notification?.title ?? message.data?.title ?? message.data?.type ?? 'Message to the phone', body: message.notification?.body ?? message.data?.body ?? JSON.stringify(message.data ?? {}) };
    });
    servers.push(await control.serve(local, ports.control));

    if (clock) {
      let minute = Math.floor(Date.now() / 60_000);
      clockTimer = setInterval(() => {
        const now = Math.floor(Date.now() / 60_000);
        if (now === minute) return;
        minute = now;
        for (const j of jobs.values()) if (j.kind === 'schedule' && due(j.schedule, j.zone, now * 60_000)) job(j.agent, j.name).catch(() => {});
      }, 1000);
    }
    return local;
  } catch (err) {
    await stop();
    throw err;
  }
}

async function main() {
  const chosen = options(process.argv.slice(2));
  if (!chosen) { console.log(HELP); return; }
  const local = await start(chosen);
  const end = async () => { console.log('\nStopping…'); await local.stop(); process.exit(0); };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
  console.log(`
Rupert is running on this computer. Nothing it sends leaves it.

  Control page   http://127.0.0.1:${local.ports.control}
${[local.agents.life && `  Rupert's app   http://127.0.0.1:${local.ports.web}      sign in as ${local.operator.personal}`, local.agents.pm && `  PM dashboard   http://127.0.0.1:${local.ports.pmWeb}      sign in as ${local.operator.work}`, local.agents.otto && `  Otto's kiosk   http://127.0.0.1:${local.ports.kiosk}      get a setup code on the control page`].filter(Boolean).join('\n')}

  Model: ${chosen.model.kind}${chosen.model.kind === 'pretend' ? ' (free)' : ' (each answer costs money)'}. Scheduled jobs: ${chosen.clock ? 'on' : 'off'}.
  Press Ctrl+C to stop. Everything is then deleted.
`);
}
if (require.main === module) main().catch((err) => { console.error(`\nThe local run did not start.\n${err.message}`); process.exit(1); });
module.exports = { BIGQUERY, main, options, start };
