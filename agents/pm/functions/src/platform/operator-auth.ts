import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { isOperatorEmail } from './operator-identity';

export function requireOperator(
  request: CallableRequest,
): asserts request is CallableRequest & { auth: NonNullable<CallableRequest['auth']> } {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');

  if (!isOperatorToken(request.auth.token)) {
    throw new HttpsError('permission-denied', 'Operator access required.');
  }
}

export function isOperatorToken(token: NonNullable<CallableRequest['auth']>['token'] | undefined): boolean {
  return token?.email_verified === true && typeof token.email === 'string' &&
    isOperatorEmail(token.email) && token.firebase?.sign_in_provider === 'google.com';
}
