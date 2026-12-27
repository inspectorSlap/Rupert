import type { ParsedEmail } from '../gmail/reader';
import { getTaskState } from '../clickup/webhook';
import { logger } from 'firebase-functions/v2';
import { isOperatorEmail } from './operator-identity';

export { isOperatorEmail } from './operator-identity';

const TEAM_PRONOUN_RE = /\b(we|we're|we've|we'd|we'll|us|our|ours)\b/i;

export interface StateConditionalSubstrate {
  ticket_status_at_call_time: string;

  sender_is_operator: string;

  team_pronoun_present: string;

  [key: string]: string;
}

export async function computeStateConditionalSubstrate(
  email:          ParsedEmail,
  existingTaskId: string | null | undefined,
): Promise<StateConditionalSubstrate> {
  const senderIsOperator   = isOperatorEmail(email.fromEmail);
  const teamPronounPresent = TEAM_PRONOUN_RE.test(email.body ?? '');

  let ticketStatus = 'none';
  if (existingTaskId) {
    try {
      const state = await getTaskState(existingTaskId);
      if (state?.status) {
        ticketStatus = state.status.toLowerCase().replace(/\s+/g, '_');
      } else {
        ticketStatus = 'unknown';
      }
    } catch (e: any) {
      logger.warn('state-conditional-substrate: getTaskState failed', {
        existingTaskId, err: (e?.message ?? String(e)).slice(0, 200),
      });
      ticketStatus = 'unknown';
    }
  }

  return {
    ticket_status_at_call_time: ticketStatus,
    sender_is_operator:         senderIsOperator ? 'true' : 'false',
    team_pronoun_present:       teamPronounPresent ? 'true' : 'false',
  };
}
