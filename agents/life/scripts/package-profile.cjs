// Copies the private settings into the package Firebase uploads. Runs before each deployment, after the build.
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');

const root = join(__dirname, '..');

function packageProfile(source = process.env.RUPERT_LIFE_PROFILE, project = process.env.GCLOUD_PROJECT) {
  if (!source || !isAbsolute(source)) throw new Error('Set RUPERT_LIFE_PROFILE to the absolute path of your settings file');
  let profile;
  try { profile = JSON.parse(readFileSync(source, 'utf8')); }
  catch { throw new Error('Cannot read RUPERT_LIFE_PROFILE as JSON'); }
  require('../lib/profile/validate').validateProfile(profile);
  if (!profile.operatorEmail) throw new Error('The settings need operatorEmail. Without it Life refuses everyone');
  for (const name of ['.env', project && `.env.${project}`].filter(Boolean)) {
    const file = join(root, name);
    if (existsSync(file) && /^\s*(?:export\s+)?RUPERT_LIFE_PROFILE\s*=/m.test(readFileSync(file, 'utf8')))
      throw new Error(`Remove RUPERT_LIFE_PROFILE from ${name}. A path on this machine does not exist once deployed`);
  }
  const target = join(root, 'installation.local.json');
  writeFileSync(target, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
  return target;
}

if (require.main === module) {
  try {
    packageProfile();
    console.log('Packaged the private settings for this deployment');
  } catch (error) {
    console.error('Life deploy blocked: ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { packageProfile };
