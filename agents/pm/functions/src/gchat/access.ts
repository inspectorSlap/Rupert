import { google } from 'googleapis';
import type { Request } from 'firebase-functions/v2/https';

const client = new google.auth.OAuth2();
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]+$/;
const USER_NAME = /^users\/\d+$/;
type RecordValue = Record<string, unknown>;
export class ChatAccessError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

declare const verifiedEvent: unique symbol;
export interface VerifiedChatEvent {
  readonly [verifiedEvent]: true;
  format: 'classic' | 'addon';
  type: 'MESSAGE' | 'ADDED_TO_SPACE' | 'REMOVED_FROM_SPACE';
  spaceName: string;
  userName: string;
  text: string;
  threadName?: string;
}

function isRecord(value: unknown): value is RecordValue { return !!value && typeof value === 'object' && !Array.isArray(value); }
function record(value: unknown): RecordValue { return isRecord(value) ? value : {}; }

function allowlist(value: string | undefined, resource: RegExp): string[] | null {
  const entries = (value ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
  return entries.length && entries.every(entry => resource.test(entry)) ? entries : null;
}

export function isApprovedChatSpace(value: unknown): value is string {
  const spaces = allowlist(process.env.GCHAT_ALLOWED_SPACE_NAMES, SPACE_NAME);
  return typeof value === 'string' && spaces?.includes(value) === true;
}

function configuration() {
  const audience = process.env.GCHAT_AUTH_AUDIENCE ?? '';
  const serviceAccount = process.env.GCHAT_SERVICE_ACCOUNT_EMAIL ?? '';
  const spaces = allowlist(process.env.GCHAT_ALLOWED_SPACE_NAMES, SPACE_NAME);
  const users = allowlist(process.env.GCHAT_OPERATOR_USER_NAMES, USER_NAME);
  const url = URL.canParse(audience) ? new URL(audience) : null;
  if (process.env.GCHAT_AUTH_MODE !== 'workspace-addon' ||
      !url || url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !/^service-\d+@gcp-sa-gsuiteaddons\.iam\.gserviceaccount\.com$/.test(serviceAccount) || !spaces || !users) {
    throw new ChatAccessError(503, 'Google Chat verification is not configured.');
  }
  return { audience, serviceAccount, spaces, users };
}

export async function authorizeChatRequest(req: Pick<Request, 'headers' | 'body'>): Promise<VerifiedChatEvent> {
  const config = configuration();
  const body = record(req.body);
  const header = req.headers.authorization;
  const headerToken = typeof header === 'string' ? /^Bearer ([^\s]+)$/i.exec(header)?.[1] : undefined;
  const authorization = body.authorizationEventObject;
  const bodyToken = record(authorization).systemIdToken;
  if ((header !== undefined && !headerToken) || (authorization !== undefined && !isRecord(authorization)) ||
      (bodyToken !== undefined && (typeof bodyToken !== 'string' || !bodyToken))) {
    throw new ChatAccessError(401, 'Invalid Google Chat credentials.');
  }
  const tokens = [headerToken, bodyToken].filter((token): token is string => typeof token === 'string');
  if (!tokens.length) throw new ChatAccessError(401, 'Google Chat credentials required.');
  if (tokens.some(token => token.length > 16_384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))) {
    throw new ChatAccessError(401, 'Invalid Google Chat credentials.');
  }
  try {
    for (const token of new Set(tokens)) {
      const ticket = await client.verifyIdToken({ idToken: token, audience: config.audience });
      const claims = ticket.getPayload();
      if (claims?.email_verified !== true || claims.email !== config.serviceAccount) throw new Error('Wrong service identity');
    }
  } catch {
    throw new ChatAccessError(401, 'Invalid Google Chat credentials.');
  }

  const chat = record(body.chat);
  const payloads = [
    ['messagePayload', 'MESSAGE'], ['addedToSpacePayload', 'ADDED_TO_SPACE'],
    ['addToSpacePayload', 'ADDED_TO_SPACE'], ['spaceSetupPayload', 'ADDED_TO_SPACE'],
    ['removedFromSpacePayload', 'REMOVED_FROM_SPACE'], ['removeFromSpacePayload', 'REMOVED_FROM_SPACE'],
  ] as const;
  const present = payloads.filter(([key]) => chat[key] !== undefined);
  if (present.length !== 1 || !isRecord(chat[present[0][0]]) || body.type !== undefined || body.user !== undefined || body.space !== undefined) {
    throw new ChatAccessError(400, 'Unsupported or ambiguous Chat event.');
  }
  const [key, type] = present[0];
  const payload = record(chat[key]);
  const user = record(chat.user);
  if (typeof user.name !== 'string' || !config.users.includes(user.name) ||
      (user.type !== undefined && user.type !== 'HUMAN') || user.isAnonymous === true) {
    throw new ChatAccessError(403, 'Chat operator access required.');
  }
  if (type === 'MESSAGE' && !isRecord(payload.message)) throw new ChatAccessError(400, 'Invalid Chat message.');
  const message = record(payload.message);
  const spaceCandidates = [chat.space, payload.space, message.space]
    .filter(value => value !== undefined).map(value => record(value).name);
  const spaceName = spaceCandidates[0];
  if (typeof spaceName !== 'string' || !config.spaces.includes(spaceName) ||
      spaceCandidates.some(name => name !== spaceName)) {
    throw new ChatAccessError(403, 'Chat space is not approved.');
  }
  if (type === 'MESSAGE' && message.sender !== undefined && record(message.sender).name !== user.name) {
    throw new ChatAccessError(403, 'Chat sender does not match the operator.');
  }
  const threadName = record(message.thread).name;
  if (threadName !== undefined && (typeof threadName !== 'string' ||
      !threadName.startsWith(`${spaceName}/threads/`) || !/^spaces\/[^/]+\/threads\/[A-Za-z0-9_.-]+$/.test(threadName))) {
    throw new ChatAccessError(400, 'Invalid Chat thread.');
  }
  const text = message.argumentText ?? message.text ?? '';
  if (typeof text !== 'string') throw new ChatAccessError(400, 'Invalid Chat message.');
  return { format: 'addon', type, spaceName, userName: user.name, text: text.trim(), threadName } as VerifiedChatEvent;
}
