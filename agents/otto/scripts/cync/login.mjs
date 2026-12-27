#!/usr/bin/env node
// One-time Cync login → Secret Manager. Run it YOURSELF in a terminal:
//
//   node scripts/cync/login.mjs
//
// It prompts for the Cync email + password (hidden) and the emailed 2FA code,
// stores only the session credentials in Secret Manager (CYNC_CREDENTIALS)
// — never your password. Nothing secret is printed.
// Then run discover.mjs to pick the room.

import readline from 'node:readline';
import { auth, saveSecret } from './cync.mjs';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

const email = await ask('Cync email: ');
const password = await ask('Cync password (hidden): ', { hidden: true });

let r = await auth.password(email, password);
if (r.status === 400) {
  const sent = await auth.requestCode(email);
  if (sent.status !== 200) {
    console.error(`Login refused and no 2FA code could be sent (HTTP ${sent.status}). Check the email/password.`);
    process.exit(1);
  }
  const code = (await ask('Cync emailed you a code (use the NEWEST email). Code: ')).replace(/\s/g, '');
  r = await auth.twoFactor(email, password, code);
}
if (r.status !== 200 || !r.json.authorize) {
  // GE's error body is just a code + message (no secrets) — show it so we can debug.
  const { error, msg, message, code } = r.json ?? {};
  console.error(`Login failed (HTTP ${r.status}):`, JSON.stringify(error ?? { code, msg: msg ?? message } ?? r.json));
  process.exit(1);
}

const creds = {
  user_id: r.json.user_id,
  authorize: r.json.authorize,
  access_token: r.json.access_token,
  refresh_token: r.json.refresh_token,
  saved_at: new Date().toISOString(),
};
saveSecret(JSON.stringify(creds));
console.log('✓ Logged in. Session saved to Secret Manager (CYNC_CREDENTIALS).\n');

console.log('Next: node scripts/cync/discover.mjs   (pick the room)');
