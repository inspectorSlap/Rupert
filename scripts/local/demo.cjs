// npm run demo: checks what a local run needs, installs what it can, and starts it. It takes the same options as npm run local.
const { spawnSync } = require('node:child_process');
const { existsSync, readdirSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '../..');
const PACKAGES = ['agents/life', 'agents/pm/functions', 'agents/home/functions', 'agents/otto/functions', 'agents/otto/kiosk', 'agents/exchange'];

/** What a program prints about itself, or null when it isn't there. Java prints to the second stream. */
const ask = (command, ...args) => { const r = spawnSync(command, args, { encoding: 'utf8' }); return r.error || r.status !== 0 ? null : `${r.stdout}${r.stderr}`; };
const major = (text) => Number(/(\d+)(?:\.\d+)*/.exec(text ?? '')?.[1] ?? 0);

/** What has to be installed by hand, with how. Each answer is a program's own version text, or null. Pure. */
function missing({ node, java, firebase }) {
  const out = [];
  if (major(node) < 22) out.push(`Node 22 or newer. This is ${node}. Get it from https://nodejs.org`);
  if (major(java) < 21) out.push(`Java 21 or newer, which runs the database. ${java ? `This is Java ${major(java)}. ` : ''}Get it from https://adoptium.net`);
  if (!firebase) out.push('The Firebase CLI, which runs the sign-in. Get it with: npm install -g firebase-tools');
  return out;
}

/** An agent's packages are in place when npm finished after his lock file last changed. */
function installed(folder) {
  const done = statSync(join(folder, 'node_modules/.package-lock.json'), { throwIfNoEntry: false }), lock = statSync(join(folder, 'package-lock.json'), { throwIfNoEntry: false });
  return Boolean(done && (!lock || done.mtimeMs >= lock.mtimeMs));
}

function step(what, command, args) {
  console.log(what);
  const r = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`"${command} ${args.join(' ')}" failed:\n${r.error?.message ?? `${r.stdout}${r.stderr}`.trim().split('\n').slice(-15).join('\n')}`);
}

async function main() {
  const help = process.argv.slice(2).some((a) => a === '--help' || a === '-h');
  if (!help) {
    const need = missing({ node: process.version, java: ask('java', '-version'), firebase: ask('firebase', '--version') });
    if (need.length) throw new Error(`Install ${need.length > 1 ? 'these' : 'this'} first, then run npm run demo again:\n\n${need.map((n) => `  - ${n}`).join('\n')}`);
    const bare = PACKAGES.filter((p) => !installed(join(root, p)));
    bare.forEach((p, i) => step(`Installing packages, ${i + 1} of ${bare.length}: ${p}`, 'npm', ['--prefix', join(root, p), 'ci', '--no-audit', '--no-fund']));
    const emulators = process.env.FIREBASE_EMULATORS_PATH ?? join(homedir(), '.cache/firebase/emulators');
    if (!existsSync(emulators) || !readdirSync(emulators).some((f) => /^cloud-firestore-emulator-v[\d.]+\.jar$/.test(f))) step('Downloading the database emulator', 'firebase', ['setup:emulators:firestore']);
  }
  await require('./run.cjs').main();
}
if (require.main === module) main().catch((err) => { console.error(`\nThe demo did not start.\n${err.message}`); process.exit(1); });
module.exports = { installed, missing };
