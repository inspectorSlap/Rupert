// Local artifact preparation only. Never use a cloud client or invoke a function here.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const { join } = path;
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const save = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n', { mode: 0o600 });
const cp = (a, b) => fs.cpSync(a, b, { recursive: true });

/** Packages every agent, or only the one named. What is left to settle is worked out for all of them either way. */
function stage(file, dir, only) {
  process.umask(0o077);
  const base = path.dirname(path.resolve(file));
  const input = (f) => path.resolve(base, f);
  const cfg = read(file);
  const out = join(fs.realpathSync(path.dirname(path.resolve(dir))), path.basename(path.resolve(dir)));
  assert(!out.startsWith(root + '/') && out !== root, 'Use an external private output directory');
  assert(!fs.existsSync(out), `${out} is already there, perhaps from an earlier try. Name a new folder`);
  fs.mkdirSync(out, { mode: 0o700 });
  // What is left to settle, and the agents that must not be deployed until it is. None: worth reading, stops nothing.
  const pending = [];
  const hold = (blocks, what) => pending.push({ blocks, what });
  const { agents = {} } = cfg;
  // Every agent is optional: the ones named are the installation.
  const names = ['life', 'exchange', 'home', 'pm', 'otto'].filter((n) => agents[n]);
  assert(names.length, 'Name at least one agent: life, pm, home, otto or exchange');
  if (only !== undefined) assert(names.includes(only), 'No agent named ' + only);
  const packaged = only ? [only] : names;
  // The Exchange is one of these agents, or it runs elsewhere and only its address is here. With neither, each agent works
  // alone, and nothing about an Exchange is asked for.
  const linked = !!(agents.exchange || cfg.exchangeUrl), exchangeUrl = cfg.exchangeUrl ?? '';
  // The account that may call lifePmCompute and pmAnalytics.
  const invoker = agents.exchange?.account ?? cfg.exchangeAccount;
  assert(linked || !cfg.exchangeAccount, 'exchangeAccount needs exchangeUrl');
  assert(!agents.exchange || (cfg.exchangeAccount ?? invoker) === invoker, 'exchangeAccount differs from agents.exchange.account');
  // Client data for Life and Python for PM take both of them. One staged from another file is known by his address.
  const work = !!invoker && !!(agents.life || cfg.computeUrl) && !!(agents.pm || cfg.analyticsUrl);
  if (linked && !invoker && (agents.life || agents.pm))
    hold([], 'exchangeAccount is not set, so client data questions and Python for PM are off');
  if (agents.exchange && !agents.life && !cfg.computeUrl)
    hold([], 'No Life: the Exchange passes alerts to him, so nobody would get them. PM alone tells you himself, without an Exchange');
  for (const [key, value, needed, blocks] of [
    ['exchangeUrl', exchangeUrl, linked && names.some((n) => n !== 'exchange'), names],
    ['computeUrl', cfg.computeUrl, work, ['life', 'exchange']],
    ['analyticsUrl', cfg.analyticsUrl, work, ['pm', 'exchange']],
    ['workerUrl', cfg.workerUrl, agents.life && cfg.workerUrl, ['life']],
  ]) {
    if (needed && !/^https:\/\/[^\s@?#]+$/.test(value ?? '')) hold(blocks.filter((n) => names.includes(n)), 'Review HTTPS setting ' + key);
  }
  if (agents.life && !cfg.workerUrl) hold([], 'No workerUrl: Life runs, but the calculations he does in Python fail');
  if (agents.life && /^https:\/\//.test(cfg.workerUrl ?? '') && new URL(cfg.workerUrl).origin !== cfg.workerUrl)
    hold(['life'], 'Use worker origin without path');
  const identities = names.map((n) => agents[n].account);
  assert.equal(new Set(identities).size, names.length, 'Check agent runtime identities');
  const pm = agents.pm && read(input(agents.pm.profile));
  const life = agents.life && read(input(agents.life.profile));
  if (pm) assert.equal(pm.deployment.projectId, agents.pm.project, 'PM target differs from profile');
  if (linked && ((pm && pm.deployment.exchangeUrl !== exchangeUrl) || (life && life.exchangeUrl !== exchangeUrl)))
    hold([], 'Profile Exchange URLs overridden for staging');
  if (pm) pm.deployment.exchangeUrl = exchangeUrl;
  if (life) life.exchangeUrl = exchangeUrl;
  const otto = agents.otto && read(input(agents.otto.profile));
  if (otto) {
    assert.equal(otto.projectId, agents.otto.project, 'Otto target differs from profile');
    if (linked && otto.exchangeUrl !== exchangeUrl) hold([], 'Otto profile Exchange URL overridden for staging');
    otto.exchangeUrl = exchangeUrl;
  }
  const run = (cwd, script, env = {}) =>
    execFileSync(process.execPath, [script], {
      cwd,
      env: { ...env, PATH: process.env.PATH },
      stdio: 'pipe',
    });
  const policy = cfg.policy;
  const reads = work && !!agents.pm;
  if (
    reads &&
    (!policy?.reader ||
      !policy?.project ||
      !policy?.tables ||
      (policy.maximumBytesBilled !== undefined && !Number.isSafeInteger(policy.maximumBytesBilled)))
  )
    hold(['pm'], 'PM query policy incomplete');
  if (reads && identities.includes(policy?.reader)) hold(['pm'], 'Check dedicated PM reader');
  const approved = cfg.approvals ? read(input(cfg.approvals)) : {};
  const forPm = (grant) =>
    /^[a-f0-9]{64}$/.test(grant?.sha256) &&
    Array.isArray(grant?.pm?.inputs) &&
    Array.isArray(grant?.pm?.fields) &&
    grant.pm.fields.length > 0;
  const bindings = {
    life: {
      ...(work && { LIFE_PM_ANALYTICS: 'true' }),
      ...(invoker && { LIFE_COMPUTE_EXCHANGE_INVOKER: invoker }),
      ...(work && { LIFE_COMPUTE_URL: cfg.computeUrl }),
      ...(cfg.workerUrl && { SANDBOX_URL: cfg.workerUrl }),
      ...(work && { PM_REPORTS_BUCKET: cfg.reportBucket }),
      RUPERT_LIFE_PROFILE: './installation.json',
    },
    exchange: work ? { LIFE_COMPUTE_URL: cfg.computeUrl, PM_ANALYTICS_URL: cfg.analyticsUrl } : {},
    pm: work && {
      PM_EXCHANGE_INVOKER: invoker,
      // PM offers its Python tool when this is set. Life runs only approved scripts, so without one the tool can't work.
      ...(Object.values(approved).some(forPm) && { PM_PYTHON_EXCHANGE_URL: exchangeUrl }),
      PM_QUERY_POLICY: JSON.stringify(policy),
    },
    home: linked && { HOME_EXCHANGE_URL: exchangeUrl },
    otto: {},
  };
  for (const name of packaged) {
    const source = join(root, 'agents', name),
      dest = join(out, name),
      target = join(dest, 'functions');
    const from = name === 'life' ? source : join(source, 'functions');
    const { project, account, env = {} } = agents[name];
    assert(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project));
    assert(/^([\w-]+@[\w-]+\.iam|\d+-compute@developer)\.gserviceaccount\.com$/.test(account));
    const vars = { ...env, ...bindings[name], RUPERT_RUNTIME_ACCOUNT: account };
    const firebase = read(join(source, 'firebase.json'));
    const main = [firebase.functions].flat()[0];
    main.source = 'functions';
    delete main.predeploy;
    for (const section of [firebase.firestore, firebase.hosting]) if (section) delete section.predeploy;
    fs.mkdirSync(target, { recursive: true });
    for (const f of ['lib', 'package.json', 'package-lock.json'])
      if (fs.existsSync(join(from, f))) cp(join(from, f), join(target, f));
    // Staged packages already contain the build. Never re-run source-only package scripts.
    const pkg = read(join(target, 'package.json'));
    delete pkg.scripts;
    // The Firebase CLI reads which functions there are without giving the code its settings, and those decide the account,
    // the callers and even whether a function exists. It sets FUNCTIONS_CONTROL_API then, and only then.
    fs.writeFileSync(
      join(target, 'start.js'),
      `if (process.env.FUNCTIONS_CONTROL_API === 'true') process.loadEnvFile(__dirname + '/.env.${project}');\n` +
        `module.exports = require('./${pkg.main}');\n`,
    );
    pkg.main = 'start.js';
    save(join(target, 'package.json'), pkg);
    cp(join(source, 'firestore.indexes.json'), join(dest, 'firestore.indexes.json'));
    if (name === 'life') {
      const key = vars.RUPERT_LIFE_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN';
      if (!life.secretNames.includes(key)) life.secretNames.push(key);
      require('../agents/life/lib/profile/validate').validateProfile(life);
      save(join(target, 'installation.json'), life);
      for (const f of ['render-rules.cjs', 'firestore.rules.template'])
        cp(join(source, f), join(dest, f));
      const dashboardEnv = { RUPERT_LIFE_PROFILE: join(target, 'installation.json') };
      if (agents.life.dashboardAddon) {
        if (!agents.life.web) throw Error('Life dashboard add-on requires web settings');
        dashboardEnv.RUPERT_LIFE_DASHBOARD_ADDON = input(agents.life.dashboardAddon);
      }
      run(dest, 'render-rules.cjs', dashboardEnv);
      if (agents.life.addon)
        require('../agents/life/scripts/package-addon.cjs').packageAddon(input(agents.life.addon), target);
      if (agents.life.web) {
        for (const f of ['hosting', 'scripts/render-hosting.cjs', 'scripts/stamp-cache-bust.cjs'])
          cp(join(source, f), join(dest, f));
        run(dest, 'scripts/render-hosting.cjs', {
          ...dashboardEnv, RUPERT_LIFE_WEB: input(agents.life.web), GCLOUD_PROJECT: project,
        });
      } else delete firebase.hosting;
      for (const grant of Object.values(approved)) if (!forPm(grant)) hold(['life'], 'Review Life script grant');
      if (work && !Object.keys(approved).length) hold([], 'No approved Life scripts for PM, so PM has no Python tool');
      save(join(target, 'lib/platform/approved-scripts.json'), approved);
      // Always packaged: Life's public status counts its surfaces from it, whether or not it is published to a lens.
      if (vars.RUPERT_PUBLISH_CONTRACT === 'true' && !cfg.contract)
        hold(['life'], 'Publishing the contract: set `contract`, or the generic one replaces yours on the lens');
      const template = cfg.contract ? input(cfg.contract) : join(root, 'agents/aperture/contract.template.json');
      require('../agents/life/lib/aperture/contract-renderer').renderContract(template);
      cp(template, join(target, 'lib/aperture/contract.template.json'));
    } else if (name === 'pm') {
      save(join(target, 'pm-profile.private.json'), pm);
      for (const f of [
        'hosting',
        'firestore.rules.template',
        'scripts/profile.cjs',
        'scripts/render-installation.cjs',
        'scripts/check-deploy-config.cjs',
        'scripts/wait-pm-indexes.cjs', // reads the profile beside it, so it must run from the package
      ])
        cp(join(source, f), join(dest, f));
      run(dest, 'scripts/render-installation.cjs');
      for (const what of require('../agents/pm/scripts/check-deploy-config.cjs').validate(vars)) hold(['pm'], what);
    } else {
      cp(join(source, 'firestore.rules'), join(dest, 'firestore.rules'));
      if (name === 'home') {
        if (agents.home.store) {
          const store = input(agents.home.store);
          assert(fs.existsSync(join(store, 'index.js')), 'The Home store folder has no index.js');
          fs.cpSync(store, join(target, 'installation.store'), { recursive: true });
        }
        const warehouse = vars.HOME_WAREHOUSE_PROJECT;
        if (!warehouse) hold(['home'], 'Home warehouse project missing');
        for (const f of ['requirements.txt', 'main.py', 'weekly_needs.py'])
          cp(join(source, 'analysis', f), join(dest, 'analysis', f));
        // As start.js above, for the Python function.
        const entry = join(dest, 'analysis/main.py');
        fs.writeFileSync(entry, `import os\nos.environ.setdefault("RUPERT_RUNTIME_ACCOUNT", "${account}")\n` + fs.readFileSync(entry, 'utf8'));
        fs.writeFileSync(
          join(dest, 'analysis', '.env.' + project),
          'RUPERT_RUNTIME_ACCOUNT=' +
            account +
            '\n' +
            (warehouse ? 'HOME_WAREHOUSE_PROJECT=' + warehouse + '\n' : ''),
        );
      } else if (name === 'otto') {
        require('../agents/otto/functions/lib/profile/settings').parseProfile(otto);
        save(join(target, 'otto-profile.private.json'), otto);
        const page = join(dest, firebase.hosting.public);
        cp(join(source, firebase.hosting.public), page);
        if (agents.otto.kioskFiles) // pictures for the family's own themes; none may replace a file of the page
          fs.cpSync(input(agents.otto.kioskFiles), page, { recursive: true, force: false, errorOnExist: true });
        const { fillPage, kioskSettings } = require('../agents/otto/functions/lib/profile/kiosk');
        const index = join(page, 'index.html');
        fs.writeFileSync(index, fillPage(fs.readFileSync(index, 'utf8'), kioskSettings(otto)));
      } else {
        const inventory = read(join(target, 'lib/credentials.json'));
        inventory.projects = cfg.credentials ? read(input(cfg.credentials)) : {};
        if (!Object.keys(inventory.projects).length)
          hold([], 'No credential list: nothing warns you about old keys');
        if (cfg.credentialSteps !== undefined) {
          // The alert names it in full, and alerts.ts allows 200 characters in all.
          assert(/^\S{1,40}$/.test(cfg.credentialSteps), 'credentialSteps must be a path of at most 40 characters');
          inventory.steps = cfg.credentialSteps;
        }
        save(join(target, 'lib/credentials.json'), inventory);
        const pins = cfg.peers ? read(input(cfg.peers)) : {};
        const { AGENTS } = require('../agents/exchange/functions/lib/sealed/sse');
        const seen = new Set();
        for (const [id, pin] of Object.entries(pins)) {
          assert(AGENTS.includes(id), 'Unknown sealed agent');
          assert.deepEqual(Object.keys(pin).sort(), ['ed25519', 'x25519']);
          for (const key of Object.values(pin)) {
            assert(
              typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key) && !seen.has(key),
              'Invalid or duplicate public pin',
            );
            seen.add(key);
          }
        }
        if (!seen.size) hold([], 'No public keys: sealed messages are off');
        else if (AGENTS.some((id) => !pins[id])) hold(['exchange'], 'Sealed channel pins incomplete');
        save(join(target, 'lib/sealed/installation.json'), pins);
        fs.writeFileSync(
          join(target, 'lib/sealed/peers.js'),
          "exports.PEERS = require('./installation.json');\n",
        );
        cp(join(source, 'sdk/sse/sse.ts'), join(dest, 'sdk/sse/sse.ts'));
        fs.writeFileSync(
          join(dest, 'sdk/sse/peers.ts'),
          'export const PEERS = ' + JSON.stringify(pins) + ';\n',
        );
      }
    }
    const lines = [];
    for (const [k, v] of Object.entries(vars)) {
      assert(
        /^[A-Z][A-Z_0-9]*$/.test(k) && !/(_TOKEN|_SECRET|_API_KEY|_PASSWORD|_PRIVATE_KEY)$/.test(k),
        'Supply nonsecret settings only',
      );
      if (!v) {
        hold([name], name + ' missing ' + k);
        continue;
      }
      assert(typeof v === 'string' && !/[\r\n']/.test(v), 'Invalid deployment setting ' + k);
      lines.push(k + "='" + v + "'");
    }
    fs.writeFileSync(join(target, '.env.' + project), lines.join('\n') + '\n');
    save(join(dest, 'firebase.json'), firebase);
    // Deliberately leave the Firebase CLI without a default target.
    save(join(dest, 'target.json'), { project, account });
  }
  const registrations = [];
  for (const name of linked ? names.filter((n) => n !== 'exchange') : []) {
    const agentId = 'rupert-' + name;
    const entry = cfg.registrations?.[agentId];
    if (!entry?.trustLevel || !entry?.accessScopes?.length)
      hold([name], 'Review Exchange registration for ' + agentId);
    registrations.push({
      agentId,
      name: entry?.name || name,
      trustLevel: entry?.trustLevel,
      accessScopes: entry?.accessScopes,
      webhookUrl: entry?.webhookUrl,
      keySecret: name === 'life' ? 'RUPERT_LIFE_SWARM_KEY' : 'SWARM_API_KEY',
      webhookSecretName: entry?.webhookUrl ? 'SWARM_WEBHOOK_SECRET' : undefined,
      project: agents[name].project,
    });
  }
  save(join(out, 'registrations.json'), registrations);
  save(join(out, 'review.json'), { pending, liveIAMVerified: false, exchangeAccount: invoker ?? null });
  if (!linked) console.log('No Exchange: ' + (names.length > 1 ? 'these agents work alone, and none knows of another.' : 'this agent works alone.'));
  console.log('Staged ' + packaged.length + ' local packages. Pending configuration items:', pending.length);
  return pending;
}
if (require.main === module) stage(...process.argv.slice(2));
module.exports = { stage };
