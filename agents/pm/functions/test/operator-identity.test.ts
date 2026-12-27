import { expect, it } from 'vitest';
import { isOperatorEmail } from '../src/platform/operator-identity';
import { settings } from '../src/profile/settings';
import { firestoreRules } from './helpers/installation';

it('gives the runtime and the Firestore rules the same exact operator email allowlist', () => {
  const list = /email\.lower\(\)\s+in\s+\[([^\]]*)\]/.exec(firestoreRules())?.[1] ?? '';
  const rules = [...list.matchAll(/'([^'\s]+@[^'\s]+)'/g)].map(([, email]) => email).sort();
  expect(rules.length).toBeGreaterThan(0);
  expect(rules).toEqual(settings.operator.signInEmails.map(email => email.toLowerCase()).sort());
  for (const email of rules) expect(isOperatorEmail(email)).toBe(true);
  expect(isOperatorEmail('outsider@example.test')).toBe(false);
});
