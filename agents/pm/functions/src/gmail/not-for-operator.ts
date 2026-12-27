import { settings, op } from '../profile/settings';

const OPERATOR_NAMES = settings.operator.greetingNames;

const GROUP_WORDS = ['all', 'team', 'everyone', 'everybody', 'folks', 'hi', 'hey', 'hello', 'there', 'y\'all', 'guys'];

export function greetingWord(w: string): string {
  return w.trim().toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
}

export function detectNotForOperator(toEmails: string[], body: string, operatorAddress: string): string | null {
  if (toEmails.length > 0 && !toEmails.includes(operatorAddress)) {
    return `Email To: field does not include ${op.name} (To: ${toEmails.join(', ')}). Rupert does not create tickets for emails where ${op.name} is only CC'd or forwarded to.`;
  }

  const lines = body.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 5);
  for (const line of lines) {
    const greetMatch = line.match(
      /^(?:hi|hey|hello|dear|good\s+(?:morning|afternoon|evening|day))[,\s]+([A-Za-z][\w\s'-]{1,40}?)[,!]?\s*$/i
    );
    const salutationText = greetMatch?.[1]?.trim() ?? null;
    if (!salutationText) continue;

    const words = salutationText.split(/\s+and\s+|\s*,\s*/i).map(greetingWord).filter(Boolean);
    if (words.length === 0) continue;
    if (words.some(w => GROUP_WORDS.includes(w))) continue;
    if (words.some(w => OPERATOR_NAMES.includes(w))) continue;

    return `Email body opens with "${line.slice(0, 80)}" — addressed to "${salutationText}", not ${op.name}. Rupert does not create tickets for emails not intended for ${op.name}.`;
  }
  return null;
}
