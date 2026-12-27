const fs = require('node:fs');
const path = require('node:path');

const functionsDir = path.join(__dirname, '..', 'functions');
const DEPLOYED_PROFILE = path.join(functionsDir, 'pm-profile.private.json');

function readProfile(file) {
  const named = process.env.RUPERT_PM_PROFILE?.trim();
  const source = file ?? (named ? path.resolve(functionsDir, named) : DEPLOYED_PROFILE);
  if (!fs.existsSync(source)) throw new Error('Add functions/pm-profile.private.json or set RUPERT_PM_PROFILE');
  return JSON.parse(fs.readFileSync(source, 'utf8'));
}

function deployedProject(profile = readProfile(DEPLOYED_PROFILE), target = process.env.GCLOUD_PROJECT) {
  const { projectId } = profile.deployment;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId ?? '')) throw new Error('The PM profile needs deployment.projectId');
  if (target && target !== projectId) throw new Error('The deploy target does not match deployment.projectId in the PM profile');
  return projectId;
}

module.exports = { DEPLOYED_PROFILE, readProfile, deployedProject };
