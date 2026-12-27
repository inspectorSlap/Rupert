import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Response } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import { isOperatorToken } from './operator-auth';

export async function authorizeOperatorHttp(req: Request, res: Response): Promise<boolean> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(req.get('Authorization') ?? '');
  if (!bearer) {
    res.status(401).json({ error: 'Firebase ID token required.' });
    return false;
  }

  let token: DecodedIdToken;
  try {
    token = await getAuth().verifyIdToken(bearer[1], true);
  } catch {
    res.status(401).json({ error: 'Invalid Firebase ID token.' });
    return false;
  }

  if (!isOperatorToken(token)) {
    res.status(403).json({ error: 'Operator access required.' });
    return false;
  }
  return true;
}
