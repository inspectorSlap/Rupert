const fs = require('node:fs');
const path = require('node:path');
const { DEPLOYED_PROFILE, readProfile, deployedProject } = require('./profile.cjs');

const root = path.join(__dirname, '..');
const EMAIL = /^[^\s@,'"\\]+@[^\s@,'"\\]+\.[^\s@,'"\\]+$/;
const TEXT_FILES = new Set(['.html', '.js', '.json']);

const escapes = {
  '.html': value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  '.js': value => JSON.stringify(value).slice(1, -1).replace(/'/g, "\\'").replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/</g, '\\x3c'),
  '.json': value => JSON.stringify(value).slice(1, -1),
};

/** The same names PM accepts at start (src/profile/settings.ts). */
function timeZone(profile) {
  const { timezone = 'America/New_York' } = profile.schedule;
  try {
    if (!/^[A-Za-z]/.test(timezone)) throw new RangeError();
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortGeneric' }).formatToParts(new Date());
    return { timezone, zoneLabel: parts.find(part => part.type === 'timeZoneName').value };
  } catch {
    throw new Error(`The PM profile's schedule.timezone is not a time zone: ${timezone}`);
  }
}

function view(profile) {
  const brands = profile.clients.brands.filter(brand => brand.id !== 'test');
  return {
    ...profile,
    dashboard: {
      ...timeZone(profile),
      workingDays: profile.schedule.workingDays ?? ['mon', 'tue', 'wed', 'thu', 'fri'],
      brandLabels: Object.fromEntries(brands.map(brand => [brand.id, brand.displayName])),
      brandBadges: Object.fromEntries(brands.map(brand => [brand.id, brand.badgeClass])),
    },
  };
}

function render(text, extension, profile) {
  const values = view(profile);
  const lookup = name => {
    const value = name.split('.').reduce((at, key) => at?.[key], values);
    if (value === undefined) throw new Error(`The PM profile has no ${name}`);
    return value;
  };
  return text
    .replace(/\{\{json ([\w.]+)\}\}/g, (_, name) => JSON.stringify(lookup(name)).replace(/</g, '\\u003c'))
    .replace(/\{\{([\w.]+)\}\}/g, (_, name) => escapes[extension](String(lookup(name))));
}

function renderRules(profile) {
  const emails = profile.operator.signInEmails.map(email => email.toLowerCase());
  if (!emails.length || !emails.every(email => EMAIL.test(email))) throw new Error('The PM profile needs operator.signInEmails');
  const rules = fs.readFileSync(path.join(root, 'firestore.rules.template'), 'utf8');
  return rules.replace('__OPERATOR_EMAILS__', () => emails.map(email => `'${email}'`).join(', '));
}

function renderHosting(name, profile) {
  return render(fs.readFileSync(path.join(root, 'hosting', name), 'utf8'), path.extname(name), profile);
}

function writeInstallation(profile) {
  const output = path.join(root, 'hosting.local');
  fs.rmSync(output, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'hosting'), output, { recursive: true });
  for (const entry of fs.readdirSync(output, { recursive: true })) {
    if (TEXT_FILES.has(path.extname(entry))) fs.writeFileSync(path.join(output, entry), renderHosting(entry, profile));
  }
  fs.writeFileSync(path.join(root, 'firestore.rules.local'), renderRules(profile), { mode: 0o600 });
}

if (require.main === module) {
  try {
    const deploying = process.argv.includes('--deploy');
    const profile = readProfile(deploying ? DEPLOYED_PROFILE : undefined);
    if (deploying) deployedProject(profile);
    writeInstallation(profile);
    console.log('Rendered hosting.local and firestore.rules.local');
  } catch (error) {
    console.error('PM render blocked: ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { render, renderHosting, renderRules, writeInstallation };
