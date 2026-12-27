const { join } = require('node:path');

process.env.GCLOUD_PROJECT ??= 'demo-rupert-pm';
process.env.FIREBASE_CONFIG ??= JSON.stringify({ projectId: process.env.GCLOUD_PROJECT });

const handlers = require(join(__dirname, '..', 'lib', 'index.js'));
const count = Object.values(handlers).filter(handler => handler?.__endpoint).length;
if (!count) throw new Error('The build exports no functions');
console.log(`PM starts with ${count} functions`);
process.exit(0);
