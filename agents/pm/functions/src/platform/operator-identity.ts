import { settings } from '../profile/settings';

const OPERATOR_EMAILS = new Set(settings.operator.signInEmails.map(email => email.toLowerCase()));

export function isOperatorEmail(email: string | null | undefined): boolean {
  return OPERATOR_EMAILS.has((email ?? '').toLowerCase());
}
