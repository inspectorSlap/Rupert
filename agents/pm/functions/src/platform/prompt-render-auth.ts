import { google } from 'googleapis';
import { settings } from '../profile/settings';

const DEFAULT_AUDIENCE = settings.deployment.promptRenderAudience;
const ALLOWED_CALLERS = new Set(settings.deployment.promptRenderCallers);
const client = new google.auth.OAuth2();

export async function verifyPromptRenderCaller(authorization: unknown): Promise<string | null> {
  if (typeof authorization !== 'string' || authorization.length > 16_384) return null;
  const bearer = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authorization);
  if (!bearer || bearer[0] !== authorization) return null;

  const audience = process.env.PM_RENDER_ID_TOKEN_AUDIENCE ?? DEFAULT_AUDIENCE;
  if (!URL.canParse(audience) || audience !== audience.trim()) return null;
  const url = new URL(audience);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;

  try {
    const ticket = await client.verifyIdToken({ idToken: bearer[1], audience });
    const claims = ticket.getPayload();
    if (!claims || !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000 ||
        claims.email_verified !== true || typeof claims.email !== 'string' || !ALLOWED_CALLERS.has(claims.email)) {
      return null;
    }
    return claims.email;
  } catch {
    return null;
  }
}
