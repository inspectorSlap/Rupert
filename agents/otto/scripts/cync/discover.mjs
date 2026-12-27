#!/usr/bin/env node
// List the rooms/groups on the Cync account and pick the ONE Otto may control.
//
//   node scripts/cync/discover.mjs
//
// Uses the session in Secret Manager (refreshing it if needed). Saves the pick
// to scripts/cync/.room.json (gitignored; ids and names only, no secrets).

import readline from 'node:readline';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { auth, discoverRooms, loadSecret, saveSecret } from './cync.mjs';

const ROOM_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.room.json');

let { room: _oldRoom, ...creds } = loadSecret();
let rooms;
try {
  rooms = await discoverRooms(creds);
} catch (e) {
  if (!/→ 40[13]/.test(String(e.message))) throw e;
  const r = await auth.refresh(creds.refresh_token);
  if (r.status !== 200) { console.error('Session expired — rerun login.mjs.'); process.exit(1); }
  creds = { ...creds, access_token: r.json.access_token, refresh_token: r.json.refresh_token, saved_at: new Date().toISOString() };
  saveSecret(JSON.stringify(creds));
  rooms = await discoverRooms(creds);
}

if (rooms.length === 0) { console.error('No rooms with Wi-Fi bulbs found on this account.'); process.exit(1); }
rooms.forEach((room, i) => {
  const kind = room.isSubgroup ? 'group' : 'room ';
  console.log(`  [${i + 1}] ${kind}  ${room.homeName} › ${room.name}  (${room.bulbs.length} bulbs: ${room.bulbs.map((b) => b.name).join(', ')})`);
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const pick = await new Promise((res) => rl.question('\nWhich one may Otto control? Number: ', (a) => { rl.close(); res(Number(a)); }));
const room = rooms[pick - 1];
if (!room) { console.error('No such room.'); process.exit(1); }

writeFileSync(ROOM_FILE, JSON.stringify(room, null, 2) + '\n');
// The target lives WITH the credentials: the Cloud Function reads both from one secret and
// accepts no target from callers, so only someone with Secret Manager access can retarget Otto.
// Left/right come from the bulb names ("… Light L" / "… Light R") so the kiosk can say "left" and
// never needs a mesh address.
const sideOf = (n) => (/(^|\W)(l|left)$/i.test(n.trim()) ? 'left' : /(^|\W)(r|right)$/i.test(n.trim()) ? 'right' : undefined);
room.bulbs = room.bulbs.map((b) => ({ ...b, side: sideOf(b.name) }));
writeFileSync(ROOM_FILE, JSON.stringify(room, null, 2) + '\n');
const { homeId, groupId, name, bulbs, controllers } = room;
saveSecret(JSON.stringify({ ...creds, room: { homeId, groupId, name, bulbs, controllers } }));
console.log(`✓ Otto is scoped to "${room.name}" only: ${room.bulbs.map((b) => `${b.name} → ${b.side ?? 'no side'}`).join(', ')}.`);
console.log('Next: node scripts/cync/test-room.mjs purple');
