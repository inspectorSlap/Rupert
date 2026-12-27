// Nonsecret deployment inputs must live in functions/, not a developer's root .env.
const fs = require('node:fs');
const path = require('node:path');
const { deployedProject } = require('./profile.cjs');
const PLAIN_HTTPS = /^https:\/\/[^\s/?#@]+(\/[^\s?#@]*)?$/;
function parseEnv(text) {
  const result = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (Object.hasOwn(result, match[1])) throw new Error(`Duplicate deployment setting: ${match[1]}`);
    result[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return result;
}
function validate(env) {
  const errors = [];
  if ('RUPERT_PM_PROFILE' in env) errors.push('RUPERT_PM_PROFILE must not be set for a deployment');
  if (env.GCHAT_AUTH_MODE !== 'workspace-addon') errors.push('GCHAT_AUTH_MODE must be workspace-addon');
  let url;
  try { url = new URL(env.GCHAT_AUTH_AUDIENCE); } catch { /* report the setting, never its contents */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) errors.push('GCHAT_AUTH_AUDIENCE must be the configured HTTPS callback URL');
  if (!/^service-\d+@gcp-sa-gsuiteaddons\.iam\.gserviceaccount\.com$/.test(env.GCHAT_SERVICE_ACCOUNT_EMAIL ?? '')) errors.push('GCHAT_SERVICE_ACCOUNT_EMAIL must be the add-on Authorization Resource account');
  for (const [key, pattern] of [['GCHAT_ALLOWED_SPACE_NAMES', /^spaces\/[A-Za-z0-9_-]+$/], ['GCHAT_OPERATOR_USER_NAMES', /^users\/\d+$/]]) {
    const values = (env[key] ?? '').split(',').map(v => v.trim()).filter(Boolean);
    if (!values.length || values.some(v => !pattern.test(v))) errors.push(`${key} must contain approved resource names`);
  }
  if (env.PM_EXCHANGE_INVOKER) {
    if (!/^[a-z][a-z0-9-]+@[a-z][a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(env.PM_EXCHANGE_INVOKER)) errors.push('PM_EXCHANGE_INVOKER must be the Exchange service account');
    const object = key => {
      let value;
      try { value = JSON.parse(env[key]); } catch { /* report the setting, never its contents */ }
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
      errors.push(`${key} must be a JSON object when client reports are on`);
    };
    const policy = object('PM_QUERY_POLICY');
    if (policy && policy.tables !== 'all' && !(Array.isArray(policy.tables) && policy.tables.length)) errors.push('PM_QUERY_POLICY must name the tables PM may read, or "all"');
  } else if (env.PM_QUERY_POLICY) errors.push('PM_EXCHANGE_INVOKER is needed to turn on client reports');
  if (env.PM_PYTHON_EXCHANGE_URL && !PLAIN_HTTPS.test(env.PM_PYTHON_EXCHANGE_URL)) errors.push('PM_PYTHON_EXCHANGE_URL must be an HTTPS address');
  return errors;
}
if (require.main === module) {
  try {
    const file = path.join(__dirname, `../functions/.env.${deployedProject()}`);
    const errors = validate(parseEnv(fs.readFileSync(file, 'utf8')));
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('PM deployment configuration is structurally valid. Live Chat verification remains a release check.');
  } catch (error) {
    console.error('PM deploy blocked: ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { parseEnv, validate };
