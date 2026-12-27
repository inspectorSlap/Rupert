const fs = require('node:fs');
const path = require('node:path');
const email = JSON.parse(fs.readFileSync(process.env.RUPERT_LIFE_PROFILE, 'utf8')).operatorEmail;
if (typeof email !== 'string' || !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(email)) {
  throw new Error('Set a valid operatorEmail before rendering Life rules');
}
let rules = fs.readFileSync(path.join(__dirname, 'firestore.rules.template'), 'utf8');
const addOn = process.env.RUPERT_LIFE_DASHBOARD_ADDON;
if (addOn) {
  const extra = fs.readFileSync(path.join(addOn, 'rules.inc'), 'utf8');
  const slot = '    // __DASHBOARD_RULES__';
  if (!rules.includes(slot)) throw Error('Missing dashboard rules slot');
  rules = rules.replace(slot, () => extra.trimEnd());
}
fs.writeFileSync(path.join(__dirname, 'firestore.rules.local'), rules.replace('__OPERATOR_EMAIL__', email), {mode:0o600});
