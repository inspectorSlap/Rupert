// What the Cync tools here share. None of it is deployed.
//
// GE Cync has no public API. This mirrors the reverse-engineered protocol used by
// the long-running Home Assistant integration (nikshriv/cync_lights):
//   - REST (api.gelighting.com) for login + home/room/bulb discovery
//   - a TLS socket (cm-sec.gelighting.com:23779) for commands, trusted by its pinned fingerprint
//     (functions/src/lib/cync/protocol.ts CYNC_TLS_PINS: its certificate names another host and has expired)
// Secrets never touch the repo: credentials live in Secret Manager
// (CYNC_CREDENTIALS in the project OTTO_PROJECT names) and are read through gcloud.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const SECRET = 'CYNC_CREDENTIALS';
const CORP_ID = '1007d2ad150c4000';
const API = 'https://api.gelighting.com/v2';

// ---------- REST ----------

function verifiedFetch(url, options) {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Enable Node TLS certificate verification before running Cync tools.');
  }
  return fetch(url, { ...options, redirect: 'error' });
}

export async function postJson(path, body) {
  const res = await verifiedFetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

export const auth = {
  password: (email, password) => postJson('/user_auth', { corp_id: CORP_ID, email, password }),
  requestCode: (email) => postJson('/two_factor/email/verifycode', { corp_id: CORP_ID, email, local_lang: 'en-us' }),
  refresh: (refreshToken) => postJson('/user/token/refresh', { refresh_token: refreshToken }),
  twoFactor: (email, password, code) =>
    postJson('/user_auth/two_factor', { corp_id: CORP_ID, email, password, two_factor: code, resource: 1 }),
};

async function getJson(path, accessToken) {
  const res = await verifiedFetch(`${API}${path}`, { headers: { 'Access-Token': accessToken } });
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return res.json();
}

const meshIndex = (shortId) => (shortId % 1000) + Math.floor(shortId / 1000) * 256;

/** Every room/group in every home, with the Wi-Fi bulbs that can relay commands for it. */
export async function discoverRooms(creds) {
  const entries = await getJson(`/user/${creds.user_id}/subscribe/devices`, creds.access_token);
  // The list mixes homes with individual devices; homes are source === 5 (as pycync filters).
  const homes = entries.filter((e) => e.source === 5);
  const rooms = [];
  for (const home of homes) {
    const props = await getJson(`/product/${home.product_id}/device/${home.id}/property`, creds.access_token);
    const bulbs = props.bulbsArray ?? [];
    const groups = props.groupsArray ?? [];
    const byIndex = new Map();
    for (const b of bulbs) {
      const rel = b.deviceID % home.id;
      byIndex.set(meshIndex(rel), { meshIndex: meshIndex(rel), name: b.displayName, switchId: b.switchID ?? 0, deviceType: b.deviceType });
    }
    const homeControllers = bulbs.filter((b) => (b.switchID ?? 0) > 0).map((b) => b.switchID);
    for (const g of groups) {
      const members = (g.deviceIDArray ?? []).map((id) => byIndex.get(meshIndex(id))).filter(Boolean);
      if (members.length === 0 && (g.subgroupIDArray ?? []).length === 0) continue;
      const roomControllers = members.filter((m) => m.switchId > 0).map((m) => m.switchId);
      rooms.push({
        homeId: home.id,
        homeName: home.name,
        groupId: g.groupID,
        name: g.displayName,
        isSubgroup: !!g.isSubgroup,
        bulbs: members.map((m) => ({ name: m.name, meshIndex: m.meshIndex })),
        // Prefer bulbs in the room; any Wi-Fi bulb in the home can relay as a fallback.
        controllers: [...new Set([...roomControllers, ...homeControllers])],
      });
    }
  }
  return rooms;
}

// ---------- Secret Manager (via gcloud, as whoever it is signed in as) ----------

function gcloud(args, input) {
  const project = process.env.OTTO_PROJECT ?? '';
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new Error("Set OTTO_PROJECT to Otto's Google Cloud project.");
  return spawnSync('gcloud', [`--project=${project}`, ...args], {
    input, encoding: 'utf8',
  });
}

export function saveSecret(value) {
  const exists = gcloud(['secrets', 'describe', SECRET]).status === 0;
  const r = exists
    ? gcloud(['secrets', 'versions', 'add', SECRET, '--data-file=-'], value)
    : gcloud(['secrets', 'create', SECRET, '--replication-policy=automatic', '--data-file=-'], value);
  if (r.status !== 0) throw new Error(`gcloud failed: ${r.stderr}`);
}

export function loadSecret() {
  const r = gcloud(['secrets', 'versions', 'access', 'latest', `--secret=${SECRET}`]);
  if (r.status !== 0) throw new Error(`Could not read ${SECRET}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// ---------- TCP command protocol ----------

const hex = (s) => Buffer.from(s, 'hex');
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const meshLE = (id) => { const b = Buffer.alloc(2); b.writeUInt16LE(id); return b; };

/** On + brightness (0-100) + RGB. tone 254 = RGB mode, 255 = plain white. */
export function comboPacket(switchId, seq, groupId, { on = true, brightness = 100, rgb = [255, 255, 255], tone = 254 }) {
  const mesh = meshLE(groupId);
  const sum = 496 + mesh[0] + mesh[1] + (on ? 1 : 0) + brightness + tone + rgb[0] + rgb[1] + rgb[2];
  return Buffer.concat([
    hex('7300000022'), u32(switchId), u16(seq), hex('007e00000000f8f010000000000000'), mesh, hex('f00000'),
    Buffer.from([on ? 1 : 0, brightness, tone, ...rgb, sum % 256]), hex('7e'),
  ]);
}

export function powerPacket(switchId, seq, groupId, on) {
  const mesh = meshLE(groupId);
  return Buffer.concat([
    hex('730000001f'), u32(switchId), u16(seq), hex('007e00000000f8d00d000000000000'), mesh,
    hex(on ? 'd00000010000' : 'd00000000000'), Buffer.from([((on ? 430 : 429) + mesh[0] + mesh[1]) % 256]), hex('7e'),
  ]);
}

/** Color temperature as Cync's 0-100 scale (0 = warm 2000K, 100 = cool 7000K). */
export function colorTempPacket(switchId, seq, groupId, pct) {
  const mesh = meshLE(groupId);
  return Buffer.concat([
    hex('730000001e'), u32(switchId), u16(seq), hex('007e00000000f8e20c000000000000'), mesh,
    hex('e2000005'), Buffer.from([pct, (469 + mesh[0] + mesh[1] + pct) % 256]), hex('7e'),
  ]);
}

/** Load the current reviewed Functions implementation, including the pinned TLS check and teardown. */
export async function openSession(creds, room = creds.room) {
  const require = createRequire(new URL('../../functions/package.json', import.meta.url));
  let compiler;
  try {
    compiler = require('ts-node');
  } catch {
    throw new Error('Install the Otto Functions dependencies before using the Cync room tool (cd functions && npm ci).');
  }
  compiler.register({ project: fileURLToPath(new URL('../../functions/tsconfig.json', import.meta.url)), transpileOnly: true });
  const { openCyncSession, parseCyncSecret } = require('./src/lib/cync/session.ts');
  return openCyncSession(parseCyncSecret(JSON.stringify({
    user_id: creds.user_id, authorize: creds.authorize, room, ...(creds.tlsPins ? { tlsPins: creds.tlsPins } : {}),
  })));
}
