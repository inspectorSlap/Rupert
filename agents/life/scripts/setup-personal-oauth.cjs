// Signs Life in to a personal Google account once, to read its calendar and mail, and saves the token in Secret Manager.
//   npm run setup:personal-oauth -- --project your-life-project
// It needs PERSONAL_GMAIL_CLIENT_ID and PERSONAL_GMAIL_CLIENT_SECRET, from the environment or agents/life/.env. The
// token is never shown. docs/google-cloud.md says how to make the client.
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const http = require('node:http');
const { join } = require('node:path');

const PORT = 4243, REDIRECT = `http://localhost:${PORT}/callback`, SECRET = 'PERSONAL_GMAIL_REFRESH_TOKEN';
// Read only: Life never sends or changes anything with this token.
const SCOPES = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/gmail.readonly'];

/** A code to exchange, what went wrong, or null for a request that isn't Google's answer to this sign-in. */
function readCallback(url, state) {
  const { pathname, searchParams: q } = new URL(url, REDIRECT);
  if (pathname !== '/callback' || q.get('state') !== state) return null;
  return q.get('code') ? { code: q.get('code') } : { error: `Google said: ${q.get('error') ?? 'no code'}` };
}

function save(project, token, run = execFileSync) {
  const gcloud = (args, input) => run('gcloud', ['secrets', ...args, `--project=${project}`], { input, stdio: ['pipe', 'ignore', 'pipe'] });
  try { gcloud(['describe', SECRET]); } catch { gcloud(['create', SECRET, '--replication-policy=automatic']); }
  gcloud(['versions', 'add', SECRET, '--data-file=-'], token);
}

async function main(argv) {
  const at = argv.indexOf('--project'), project = at < 0 ? '' : argv[at + 1];
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? '')) throw new Error('Name Life\'s project: --project your-life-project');
  const env = join(__dirname, '..', '.env');
  if (existsSync(env)) process.loadEnvFile(env);
  const { PERSONAL_GMAIL_CLIENT_ID: id, PERSONAL_GMAIL_CLIENT_SECRET: secret } = process.env;
  if (!id || !secret) throw new Error('Set PERSONAL_GMAIL_CLIENT_ID and PERSONAL_GMAIL_CLIENT_SECRET in agents/life/.env');
  const { google } = require('googleapis');
  const client = new google.auth.OAuth2(id, secret, REDIRECT), state = randomBytes(24).toString('base64url');
  await new Promise((done, failed) => {
    const server = http.createServer(async (req, res) => {
      const back = readCallback(req.url, state);
      if (!back) { res.writeHead(404).end(); return; }
      const end = (error) => {
        res.writeHead(error ? 400 : 200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
        res.end(error ? 'It didn\'t work. The terminal says why.' : 'Signed in. You can close this page.');
        server.close(); error ? failed(error) : done();
      };
      if (back.error) return end(new Error(back.error));
      try {
        const { tokens } = await client.getToken(back.code);
        if (!tokens.refresh_token) throw new Error('Google gave no lasting token. Remove the app at myaccount.google.com/permissions, then try again.');
        save(project, tokens.refresh_token);
        end();
      } catch (error) { end(error); }
    });
    server.on('error', failed);
    server.listen(PORT, '127.0.0.1', () => {
      console.log('Open this address, and sign in with the personal account:\n');
      console.log(client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state }) + '\n');
    });
  });
  console.log(`Saved as ${SECRET} in ${project}. Deploy Life for it to take effect.`);
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { readCallback, save };
