#!/usr/bin/env node
// Mints one credential for the house and saves its token to a new private file. operator runs it, from functions/:
//   npm run mint:house -- --home home-1 --channel home-data --out ~/home-data.token
// The token is never printed and never stored on our side: Firestore gets its SHA-256. An existing credential is left
// alone, so old and new both work during a change-over; `notAfter` on the old record ends it.
// Writes as the personal gcloud configuration. With FIRESTORE_EMULATOR_HOST set it writes there instead.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { parseArgs } = require('node:util');
const { database } = require('./database.cjs');
const { mintHouseCredential } = require('../lib/house/credentials.js');
const { PROJECT_ID } = require('../lib/platform/runtime.js');

const REPO = path.resolve(__dirname, '..', '..');

async function main() {
  const { values } = parseArgs({ options: { home: { type: 'string' }, channel: { type: 'string' }, out: { type: 'string' } } });
  if (!values.home || !values.channel || !values.out) throw new Error('needs --home, --channel and --out');
  const out = path.resolve(values.out);
  if (!path.relative(REPO, out).startsWith('..')) throw new Error('--out must be outside the repository');
  // `wx`: the file must be new, so a token already saved is never overwritten.
  let saved = false;
  const save = (token) => { fs.writeFileSync(out, `${token}\n`, { flag: 'wx', mode: 0o600 }); saved = true; };
  const { id } = await mintHouseCredential(database(), values.home, values.channel, save).catch((err) => {
    throw saved ? new Error(`${err.message}\nThe token in ${out} may not work: use another --out to try again`) : err;
  });
  console.log(`saved the token to ${out}\nrecord: houseCredentials/${id} in ${PROJECT_ID}`);
}
main().catch((err) => { console.error(`not minted: ${err.message}`); process.exitCode = 1; });
