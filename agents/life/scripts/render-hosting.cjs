const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const profile = read(process.env.RUPERT_LIFE_PROFILE);
const { web, pmUrl, stateUrl, syncUrl, operatorLabel = 'Operator', childLabel = 'Child' } =
  read(process.env.RUPERT_LIFE_WEB);
const required = value => {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing Life dashboard setting');
  return value;
};
const url = value => {
  const u = new URL(required(value));
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('Expected an HTTPS dashboard URL');
  return u.href;
};
const config = Object.fromEntries(
  ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId']
    .map(key => [key, required(web[key])])
);
if (process.env.GCLOUD_PROJECT && config.projectId !== process.env.GCLOUD_PROJECT)
  throw Error('Life dashboard project differs from deployment');
// Labels appear inside HTML in JS strings and template literals.
const label = value => JSON.stringify(required(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll("'", '&#39;').replaceAll('"', '&quot;'))
  .slice(1, -1).replaceAll('$', '&#36;').replaceAll(String.fromCharCode(96), '&#96;');
const timezone = required(profile.static.timezone);
new Intl.DateTimeFormat('en', { timeZone: timezone });
const tokens = {
  WEB_CONFIG: JSON.stringify(config),
  OPERATOR_EMAIL: JSON.stringify(required(profile.operatorEmail)),
  PROFESSIONAL: JSON.stringify(required(profile.professionalVoiceId)),
  PERSONAL: JSON.stringify(required(profile.personalVoiceId)),
  REPORT_MODE: JSON.stringify([required(profile.reportMode), required(profile.skillLabels[profile.reportMode])]),
  ...(pmUrl && { PM_URL: url(pmUrl).replaceAll('&', '&amp;') }),
  SYNC_URL: JSON.stringify(url(syncUrl)),
  STATE_URL: JSON.stringify(url(stateUrl)),
  DISPLAY: label(operatorLabel),
  DISPLAY_CAPS: label(operatorLabel.toUpperCase()),
  CHILD: label(childLabel),
};
const out = path.join(root, 'hosting.local');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'hosting'), out, { recursive: true });
const addOn = process.env.RUPERT_LIFE_DASHBOARD_ADDON;
if (addOn) {
  execFileSync('git', ['apply', '--directory=hosting.local', path.resolve(addOn, 'dashboard.patch')], {cwd: root});
  fs.cpSync(path.join(addOn, 'modules'), path.join(out, 'modules'), { recursive: true });
}
if (!pmUrl) { // no PM here, so the menu has no link to him
  const page = path.join(out, 'index.html'), text = fs.readFileSync(page, 'utf8'), link = /\s*<a [^>]*id="link-rupertpm"[\s\S]*?<\/a>/;
  if (!link.test(text)) throw Error('The menu no longer has the PM link');
  fs.writeFileSync(page, text.replace(link, ''));
}
for (const file of fs.readdirSync(out, {recursive: true})) {
  if (!/\.(js|html)$/.test(file)) continue;
  const dest = path.join(out, file);
  const text = fs.readFileSync(dest, 'utf8')
    .replaceAll("'America/New_York'", JSON.stringify(timezone))
    .replace(/__([A-Z_]+)__/g, (_, key) => required(tokens[key]));
  fs.writeFileSync(dest, text);
}
require('./stamp-cache-bust.cjs');
