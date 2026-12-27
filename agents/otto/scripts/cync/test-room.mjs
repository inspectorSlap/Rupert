#!/usr/bin/env node
// Drive the chosen room from this computer, using the stored session.
//
//   node scripts/cync/test-room.mjs purple | red | blue | green | warm | cool | off | on | demo
//
// Install Functions dependencies first (cd functions && npm ci).
// Targets the group saved by discover.mjs (scripts/cync/.room.json).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadSecret, openSession, comboPacket, powerPacket, colorTempPacket } from './cync.mjs';

const room = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.room.json'), 'utf8'));
const creds = loadSecret();
const arg = process.argv[2] ?? 'purple';

const COLORS = { purple: [140, 0, 255], red: [255, 0, 0], blue: [0, 60, 255], green: [0, 255, 60] };

let session;
const run = (build) => session.command(build);

const actions = {
  on: () => run((c, s) => powerPacket(c, s, room.groupId, true)),
  off: () => run((c, s) => powerPacket(c, s, room.groupId, false)),
  warm: async () => { await actions.on(); return run((c, s) => colorTempPacket(c, s, room.groupId, 10)); },
  cool: async () => { await actions.on(); return run((c, s) => colorTempPacket(c, s, room.groupId, 90)); },
};
for (const [name, rgb] of Object.entries(COLORS)) {
  actions[name] = () => run((c, s) => comboPacket(c, s, room.groupId, { brightness: 100, rgb }));
}
actions.demo = async () => {
  let last = null;
  for (const step of ['red', 'green', 'blue', 'purple', 'warm']) {
    last = await actions[step]();
    console.log(`  ${step}: ${last ? 'acked' : 'no ack'}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last;
};

if (!Object.hasOwn(actions, arg)) { console.error(`unknown action "${arg}"`); process.exit(1); }
session = await openSession(creds, room);
console.log(`connected over verified TLS — room "${room.name}"`);
try {
  const ok = await actions[arg]();
  console.log(ok ? `✓ ${arg}: acked by controller ${ok}` : `✗ ${arg}: no controller acknowledged`);
  process.exitCode = ok ? 0 : 2;
} finally {
  session.close();
}
