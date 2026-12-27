import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { settings } from '../src/profile/settings';
import { type CallerAuth, isOperator, operatorOverHttp, requireOperator } from '../src/platform/operator-auth';

const before = settings.operatorEmail;
beforeAll(() => { settings.operatorEmail = 'operator@example.invalid'; });
afterAll(() => { settings.operatorEmail = before; });

const google = { email: 'operator@example.invalid', email_verified: true, firebase: { sign_in_provider: 'google.com' } };

async function overHttp(token: CallerAuth['token'], authorization: string | undefined = 'Bearer synthetic') {
  const json = vi.fn(), status = vi.fn(() => ({ json }));
  const allowed = await operatorOverHttp({ get: () => authorization }, { status }, async () => token);
  return { allowed, status: status.mock.calls[0]?.[0 as never] };
}

it('lets the operator in through Google', async () => {
  expect(() => requireOperator({ token: google })).not.toThrow();
  expect(await overHttp(google)).toEqual({ allowed: true, status: undefined });
});

it.each<[string, CallerAuth['token']]>([
  ['a verified password sign-in with the operator\'s address', { ...google, firebase: { sign_in_provider: 'password' } }],
  ['a token with no sign-in provider', { email: google.email, email_verified: true }],
  ['an unverified address', { ...google, email_verified: false }],
  ['another Google account', { ...google, email: 'other@example.invalid' }],
  ['no token', undefined],
])('refuses %s', async (_, token) => {
  expect(() => requireOperator({ token })).toThrow('Not authorized');
  expect(await overHttp(token)).toEqual({ allowed: false, status: 401 });
});

it('refuses everyone when no operator is set', () => {
  settings.operatorEmail = '';
  expect(isOperator({ token: { ...google, email: '' } })).toBe(false);
  settings.operatorEmail = google.email;
});
