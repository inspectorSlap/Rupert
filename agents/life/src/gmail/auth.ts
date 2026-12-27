import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';

let _client: OAuth2Client | null = null;
let _personalClient: OAuth2Client | null = null;

export function getGmailClient(): OAuth2Client {
  if (_client) return _client;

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

function personalClient(): OAuth2Client {
  if (_personalClient) return _personalClient;

  const clientId     = process.env['PERSONAL_GMAIL_CLIENT_ID']?.trim();
  const clientSecret = process.env['PERSONAL_GMAIL_CLIENT_SECRET']?.trim();
  const refreshToken = process.env['PERSONAL_GMAIL_REFRESH_TOKEN']?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Personal Google account not configured. Run npm run setup:personal-oauth in agents/life.');
  }

  _personalClient = new google.auth.OAuth2(clientId, clientSecret);
  _personalClient.setCredentials({ refresh_token: refreshToken });
  return _personalClient;
}

export function getPersonalCalendarApi() {
  return google.calendar({ version: 'v3', auth: personalClient() });
}

export function getPersonalGmailApi() {
  return google.gmail({ version: 'v1', auth: personalClient() });
}
