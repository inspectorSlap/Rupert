import { settings } from '../profile/settings';
import { HttpsError } from 'firebase-functions/v2/https';

export interface CallerAuth { token?: { email?: string; email_verified?: boolean; firebase?: { sign_in_provider?: string } } }

export function isOperator(auth: CallerAuth | null | undefined): boolean {
  const token = auth?.token;
  return !!settings.operatorEmail && token?.email === settings.operatorEmail && token.email_verified === true &&
    token.firebase?.sign_in_provider === 'google.com';
}

export function requireOperator(auth: CallerAuth | null | undefined): void {
  if (!isOperator(auth)) throw new HttpsError('unauthenticated', 'Not authorized');
}

export async function operatorOverHttp(
  req: { get(name: string): string | undefined },
  res: { status(code: number): { json(body: unknown): unknown } },
  verify: (token: string) => Promise<CallerAuth['token']> = defaultVerify,
): Promise<boolean> {
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '');
  const token = m ? await verify(m[1]!).catch(() => undefined) : undefined;
  if (token && isOperator({ token })) return true;
  res.status(401).json({ ok: false, error: 'Not authorized' });
  return false;
}

async function defaultVerify(idToken: string): Promise<CallerAuth['token']> {
  const { admin } = await import('../firestore/admin');
  return admin.auth().verifyIdToken(idToken);
}
