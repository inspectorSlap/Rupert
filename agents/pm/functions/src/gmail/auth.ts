import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { op } from '../profile/settings';

let _client: OAuth2Client | null = null;

export function getGmailClient(): OAuth2Client {
  if (_client) return _client;
  if (!op.email) throw new Error('Add a PM profile before connecting a mailbox.');

  const clientId     = process.env.GMAIL_CLIENT_ID?.trim();
  const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Missing Gmail OAuth credentials. Run `npm run setup:oauth` to generate them.'
    );
  }

  _client = new google.auth.OAuth2(clientId, clientSecret);
  _client.setCredentials({ refresh_token: refreshToken });

  return _client;
}

export function getGmailApi() {
  return google.gmail({ version: 'v1', auth: getGmailClient() });
}

export function getCalendarApi() {
  return google.calendar({ version: 'v3', auth: getGmailClient() });
}
