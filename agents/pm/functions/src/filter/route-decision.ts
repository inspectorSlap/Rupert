import type { ParsedEmail } from '../gmail/reader';
import { isSpamExempt } from './spam-filter';
import { op } from '../profile/settings';

export type FilterRoute =
  | 'emergency-monitored'
  | 'employee-monitored'
  | 'employee-inbound-capture'
  | 'team-inbox'
  | 'deferred-team-alias'
  | 'staging-inbox-monitored'
  | 'spam-filter'
  | 'skip';

export interface RouteContext {
  emergencyEnabled: boolean;
  employeeEnabled:  boolean;
  spamEnabled:      boolean;
  emergencySet:     Set<string>;
  monitoredSet:     Set<string>;
  allowlist:        string[];
  operatorEmail:    string;
  stagingInboxTags: Set<string>;
}

export function recipientPlusTags(email: ParsedEmail): string[] {
  const tags: string[] = [];
  for (const addr of [...email.toEmails, ...email.ccEmails]) {
    const m = /\+([^@]+)@/.exec(addr);
    if (m) tags.push(m[1].toLowerCase());
  }
  return tags;
}

export function isAddressedToOperator(email: ParsedEmail, operatorEmail: string): boolean {
  return email.toEmails.includes(operatorEmail) || email.ccEmails.includes(operatorEmail);
}

export function matchedMonitoredRecipient(email: ParsedEmail, monitoredSet: Set<string>): string | null {
  return [...email.toEmails, ...email.ccEmails].find(a => monitoredSet.has(a)) ?? null;
}

export function classifyFilterRoute(email: ParsedEmail, ctx: RouteContext): FilterRoute {
  const from = (email.fromEmail ?? '').toLowerCase();

  if (from === ctx.operatorEmail) return 'skip';

  if (ctx.emergencyEnabled && ctx.emergencySet.has(from)) return 'emergency-monitored';

  if (ctx.employeeEnabled && ctx.monitoredSet.has(from)) return 'employee-monitored';

  if (
    ctx.employeeEnabled &&
    !isAddressedToOperator(email, ctx.operatorEmail) &&
    [...email.toEmails, ...email.ccEmails].some(a => ctx.monitoredSet.has(a))
  ) return 'employee-inbound-capture';

  if (isSpamExempt(from, ctx.allowlist)) return 'team-inbox';

  if (
    ctx.emergencyEnabled &&
    !isAddressedToOperator(email, ctx.operatorEmail) &&
    [...email.toEmails, ...email.ccEmails].some(a => ctx.emergencySet.has(a))
  ) {
    return 'deferred-team-alias';
  }

  if (
    ctx.spamEnabled &&
    ctx.stagingInboxTags.size > 0 &&
    recipientPlusTags(email).some(t => ctx.stagingInboxTags.has(t))
  ) return 'staging-inbox-monitored';

  if (ctx.spamEnabled) return 'spam-filter';

  return 'skip';
}

export function routingFacts(email: ParsedEmail, ctx: RouteContext): Record<string, string> {
  const from = (email.fromEmail ?? '').toLowerCase();
  return {
    sender_is_exempt:             isSpamExempt(from, ctx.allowlist) ? 'true' : 'false',
    [`${op.slug}_is_recipient`]:           isAddressedToOperator(email, ctx.operatorEmail) ? 'true' : 'false',
    addressed_to_monitored_alias: [...email.toEmails, ...email.ccEmails].some(a => ctx.emergencySet.has(a)) ? 'true' : 'false',
  };
}
