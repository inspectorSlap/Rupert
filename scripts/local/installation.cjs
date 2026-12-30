// The invented installation a local run uses: one operator, one company, one child, every agent. scripts/stage-iam.cjs packages the
// agents from it exactly as it does for a real installation.
const { randomBytes } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const day = require('./day.cjs');

const root = resolve(__dirname, '../..');
const read = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));
const NAMES = ['exchange', 'life', 'pm', 'home', 'otto'];
const project = (name) => `demo-rupert-${name}`;
const account = (name) => `runtime@${project(name)}.iam.gserviceaccount.com`;
const at = (name, path = '') => `https://${name}.rupert.test${path}`;
const secret = () => randomBytes(24).toString('base64url');

/** `only`: the agents of this installation. Without the Exchange among them, each works alone. */
function installation(folder, model, ports, addon, only = NAMES) {
  const pm = read('agents/pm/functions/pm-profile.example.json');
  // With an add-on attached, Life keeps that installation's own settings, if it names them: private wording is written around them. The
  // addresses, accounts and places below are always this computer's.
  const own = addon && JSON.parse(readFileSync(addon, 'utf8')), path = (p) => p && resolve(dirname(addon), p);
  const ownProfile = path(own?.agents.life.profile);
  const life = ownProfile ? JSON.parse(readFileSync(ownProfile, 'utf8')) : read('agents/life/src/profile/defaults.json');
  const operator = { work: pm.operator.email, personal: 'robin.personal@example.com' };
  const lens = model.kind === 'lens', ticketSecret = secret(), linked = only.includes('exchange');
  const chosen = (byName) => Object.fromEntries(Object.entries(byName).filter(([name]) => only.includes(name)));
  Object.assign(pm.deployment, { projectId: project('pm'), exchangeUrl: linked ? at('exchange') : '', lensUrl: at('lens'), dashboardUrl: `http://127.0.0.1:${ports.pmWeb}`, clickupWebhookUrl: at('pm', '/clickupWebhook'), calendarWebhookUrl: at('pm', '/meetingCalendarWebhook') });
  if (lens) pm.deployment.lensKeyName = '';
  pm.meetings.provider = 'google-meet';
  if (!ownProfile) {
    Object.assign(life, { operatorName: pm.operator.name, fullName: pm.operator.fullName, organizationName: pm.organization.name, organizationShort: pm.organization.shortName, childName: 'Alex', childKey: 'alex' });
    life.static.familyMembers = [{ name: 'Sam', relation: 'partner' }, { name: 'Alex', relation: 'child' }];
    life.work.currentRoles = [{ title: pm.operator.title, company: pm.organization.name }];
  }
  Object.assign(life, {
    operatorEmail: operator.personal, exchangeUrl: linked ? at('exchange') : '', skillsBucket: 'rupert-local-skills', reportsBucket: 'rupert-local-reports', ringAccountEmail: operator.personal, timeZoneLabel: 'ET',
    homeLatitude: day.place.lat, homeLongitude: day.place.lon, weatherLatitude: day.place.lat, weatherLongitude: day.place.lon, cleanStart: '2026-01-01',
    dashboardOrigin: `http://127.0.0.1:${ports.web}`, calendarOrigins: [`http://127.0.0.1:${ports.web}`],
  });
  Object.assign(life.static, { homeCity: 'Beacon', homeArea: 'the Hudson Valley', timezone: day.zone });
  life.schedule.timezone = day.zone;
  const otto = read('agents/otto/functions/src/profile/example.json');
  Object.assign(otto, { projectId: project('otto'), exchangeUrl: linked ? at('exchange') : '', childName: life.childName, timezone: day.zone });
  otto.kiosk.sunset = { latitude: day.place.lat, longitude: day.place.lon };

  const keys = Object.fromEntries(['rupert-life', 'rupert-pm', 'rupert-home', 'rupert-otto'].map((id) => [id, { key: secret(), webhook: secret() }]));
  const admin = secret(), bridge = secret(), house = secret();
  const provider = lens ? { HOLONOGRAPH_AGENT_TOKEN: model.token } : { ANTHROPIC_API_KEY: 'local-run' };
  const google = (id) => ({ CLIENT_ID: id, CLIENT_SECRET: 'local', REFRESH_TOKEN: 'local' });
  const prefixed = (prefix, values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}_${k}`, v]));
  const secrets = {
    exchange: { SWARM_ADMIN_KEY: admin, HOLONOGRAPH_AGENT_TOKEN: lens ? model.token : 'local' },
    life: {
      ...provider, RUPERT_LIFE_SWARM_KEY: keys['rupert-life'].key, SWARM_WEBHOOK_SECRET: keys['rupert-life'].webhook, BRIDGE_APP_SECRET: bridge, ULTRAHUMAN_API_KEY: 'local', OPENWEATHER_API_KEY: 'local',
      ...prefixed('GMAIL', google('work')), ...prefixed('PERSONAL_GMAIL', google('personal')),
    },
    pm: {
      ...provider, SWARM_API_KEY: keys['rupert-pm'].key, SWARM_WEBHOOK_SECRET: keys['rupert-pm'].webhook, ...prefixed('GMAIL', google('work')), CLICKUP_API_TOKEN: 'local', CLICKUP_WEBHOOK_SECRET: ticketSecret,
      CLICKUP_WORKSPACE_ID: '100000001', ...Object.fromEntries(Object.entries(day.tickets).map(([name, list]) => [name, list.id])),
    },
    home: { ...provider, SWARM_API_KEY: keys['rupert-home'].key, SWARM_WEBHOOK_SECRET: keys['rupert-home'].webhook, OPENWEATHER_API_KEY: 'local', HOME_LOCATION: JSON.stringify(day.place), HOUSE_KEY: house },
    // No sign-in for the lights, as in an installation without Cync: the kiosk says they are offline.
    otto: {
      ...provider, SWARM_API_KEY: keys['rupert-otto'].key, SWARM_WEBHOOK_SECRET: keys['rupert-otto'].webhook, OTTO_ADMIN_KEY: secret(), CYNC_CREDENTIALS: 'none',
      GMAIL_USER: 'otto@example.com', GMAIL_APP_PASSWORD: 'local', OTTO_PARENTS: JSON.stringify(Object.fromEntries(otto.parents.map(({ id }, i) => [id, [operator.personal, 'sam@example.com'][i] ?? `${id}@example.com`]))),
    },
  };

  const mode = lens ? 'lens' : 'direct', endpoint = lens ? { APERTURE_ENDPOINT: at('lens') } : {};
  const write = (name, value) => { const file = join(folder, name); writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file; };
  const config = {
    ...(linked && { exchangeUrl: at('exchange') }), ...(only.includes('life') && { computeUrl: at('life', '/lifePmCompute') }), ...(only.includes('pm') && { analyticsUrl: at('pm', '/pmAnalytics') }),
    workerUrl: at('python'), reportBucket: 'rupert-local-reports',
    policy: { reader: `pm-reports@${project('pm')}.iam.gserviceaccount.com`, project: project('pm'), tables: [`${project('pm')}.reports.sales`], location: 'US', maximumBytesBilled: 1e8 },
    agents: chosen({
      exchange: { project: project('exchange'), account: account('exchange'), env: endpoint },
      life: {
        project: project('life'), account: account('life'), profile: write('life.json', life),
        env: { ...endpoint, RUPERT_LIFE_MODEL: mode, ...(lens ? { RUPERT_LIFE_LENS_SINGLE_KEY: 'true' } : {}) },
        web: write('web.json', { ...read('agents/life/web.example.json'), pmUrl: only.includes('pm') ? at('pm', '/dashboard') : undefined, stateUrl: at('life', '/getSwarmState'), syncUrl: at('life', '/requestDeviceSync'), operatorLabel: pm.operator.name, childLabel: 'Alex' }),
      },
      pm: {
        project: project('pm'), account: account('pm'), profile: write('pm.json', pm),
        env: { ...endpoint, RUPERT_PM_MODEL: mode, GCHAT_AUTH_MODE: 'workspace-addon', GCHAT_AUTH_AUDIENCE: at('pm', '/rupertChat'), GCHAT_SERVICE_ACCOUNT_EMAIL: 'service-100000000000@gcp-sa-gsuiteaddons.iam.gserviceaccount.com', GCHAT_ALLOWED_SPACE_NAMES: 'spaces/local', GCHAT_OPERATOR_USER_NAMES: 'users/1', GCHAT_SPACE_NAME: 'spaces/local' },
      },
      home: { project: project('home'), account: account('home'), env: { ...endpoint, RUPERT_HOME_MODEL: mode, HOME_WAREHOUSE_PROJECT: project('home') } },
      otto: { project: project('otto'), account: account('otto'), profile: write('otto.json', otto), env: { ...endpoint, RUPERT_OTTO_MODEL: mode } },
    }),
    registrations: Object.fromEntries([['rupert-life', 1, at('life', '/swarmSignal')], ['rupert-pm', 2, at('pm', '/swarmScheduling')], ['rupert-home', 2, at('home', '/swarmSignal')], ['rupert-otto', 2, at('otto', '/swarmSignal')]].map(([id, trustLevel, webhookUrl]) => [id, { name: id, trustLevel, accessScopes: ['commands:write', 'state:read'], webhookUrl }])),
  };
  // An agent alone is given no key and no webhook secret of an Exchange, as he would have none.
  if (!linked) for (const own_ of Object.values(secrets)) for (const name of ['RUPERT_LIFE_SWARM_KEY', 'SWARM_API_KEY', 'SWARM_WEBHOOK_SECRET']) delete own_[name];
  if (own) {
    Object.assign(config, { contract: path(own.contract) });
    Object.assign(config.agents.life, { addon: path(own.agents.life.addon), dashboardAddon: path(own.agents.life.dashboardAddon) });
  }
  return { ticketSecret, workspaces: pm.clickup.workspaces.map((w) => w.id), file: write('installation.json', config), config, secrets, keys, admin, bridge, operator };
}
module.exports = { NAMES, account, at, installation, project };
