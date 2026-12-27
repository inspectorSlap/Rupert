// RupertHome's Firestore and the BigQuery warehouse, for the scripts operator runs: as the personal gcloud configuration, or
// the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
'use strict';
const { execFileSync } = require('node:child_process');
const { BigQuery } = require('@google-cloud/bigquery');
const { Firestore } = require('firebase-admin/firestore');
const { OAuth2Client } = require('google-auth-library');
const { PROJECT_ID } = require('../lib/platform/runtime.js');
const { WAREHOUSE } = require('../lib/warehouse/purchases.js');

const personal = () => {
  const authClient = new OAuth2Client();
  authClient.setCredentials({ access_token: execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim() });
  return authClient;
};
exports.database = () => new Firestore(process.env.FIRESTORE_EMULATOR_HOST ? { projectId: PROJECT_ID } : { projectId: PROJECT_ID, authClient: personal() });
exports.warehouse = () => {
  // Made-up orders from the emulator must never replace the real copy.
  if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error('the emulator has no warehouse');
  return new BigQuery({ projectId: WAREHOUSE.project, authClient: personal() });
};
