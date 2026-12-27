import { google } from 'googleapis';
import * as http from 'http';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { URL } from 'url';
import { settings, op } from '../profile/settings';

const envPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const match = line.match(/^([A-Z_0-9]+)=(.+)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

const CLIENT_ID     = process.env.GMAIL_CLIENT_ID;
const CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET;
const PORT          = 4242;
const REDIRECT_URI  = `http://localhost:${PORT}/callback`;

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts.readonly',
];

async function main() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.error('\n❌  GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set in .env\n');
    process.exit(1);
  }

  const oauth2Client = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt:      'consent',
    scope:       SCOPES,
  });

  console.log('\n─────────────────────────────────────────────────────');
  console.log(' Rupert — Gmail OAuth Setup');
  console.log('─────────────────────────────────────────────────────\n');
  console.log(`⏳  Starting local callback server on port ${PORT}...\n`);
  console.log(`👉  Open this URL in Chrome as ${op.email}:\n`);
  console.log('   ' + authUrl);
  console.log('\n   (Google will redirect back automatically)\n');

  const server = http.createServer(async (req, res) => {
    if (!req.url?.startsWith('/callback')) return;

    const params = new URL(req.url, `http://localhost:${PORT}`).searchParams;
    const code   = params.get('code');
    const error  = params.get('error');

    if (error || !code) {
      res.writeHead(400);
      res.end(`<h2>❌ Auth failed: ${error ?? 'no code returned'}</h2><p>Check the terminal.</p>`);
      server.close();
      console.error(`\n❌  OAuth error: ${error}\n`);
      process.exit(1);
    }

    try {
      const { tokens } = await oauth2Client.getToken(code);

      if (!tokens.refresh_token) {
        res.writeHead(400);
        res.end('<h2>⚠️ No refresh token</h2><p>Revoke access at myaccount.google.com/permissions and try again.</p>');
        server.close();
        console.error('\n❌  No refresh token returned. Revoke at https://myaccount.google.com/permissions and re-run.\n');
        process.exit(1);
      }

      const envContent = fs.readFileSync(envPath, 'utf-8');
      const updated = envContent.replace(
        /^GMAIL_REFRESH_TOKEN=.*$/m,
        `GMAIL_REFRESH_TOKEN=${tokens.refresh_token}`
      );
      fs.writeFileSync(envPath, updated);

      let secretVersion: string | null = null;
      try {
        const out = execFileSync(
          'gcloud',
          ['secrets', 'versions', 'add', 'GMAIL_REFRESH_TOKEN',
           `--project=${settings.deployment.projectId}`, '--data-file=-', '--format=value(name)'],
          { input: tokens.refresh_token, encoding: 'utf-8' },
        );
        secretVersion = out.trim();
      } catch (e: any) {
        console.error('\n⚠️   Secret Manager write FAILED:', e?.message);
        console.error('    The token is in .env but NOT in Secret Manager — production is still down.');
      }

      res.writeHead(200);
      res.end('<h2 style="font-family:sans-serif">✅ Rupert is authorized!</h2><p>You can close this tab and return to the terminal.</p>');
      server.close();

      console.log('\n✅  Success! GMAIL_REFRESH_TOKEN written to .env' +
        (secretVersion ? ` and to Secret Manager as version ${secretVersion}.` : '.'));
      console.log('\n🚨 NOT LIVE YET. The running functions are pinned to the OLD secret version.');
      console.log('   A new version does nothing until a deploy re-pins it:');
      console.log('     cd ' + process.cwd() + ` && firebase deploy --only functions --project ${settings.deployment.projectId}`);
      console.log('   Deploy the WHOLE codebase — gmail/auth.ts is co-imported by the Gmail,');
      console.log('   chat and calendar entry points, so a targeted deploy leaves some on the dead token.');
      console.log('   Then re-run setupWatch; Gmail watches lapse after 7 days.\n');
      process.exit(0);

    } catch (err: any) {
      res.writeHead(500);
      res.end(`<h2>❌ Token exchange failed</h2><pre>${err.message}</pre>`);
      server.close();
      console.error('\n❌  Token exchange failed:', err.message, '\n');
      process.exit(1);
    }
  });

  server.listen(PORT, () => {
    console.log(`   Local server listening on http://localhost:${PORT}\n`);
  });
}

main();
