import { strictTool } from '../platform/strict-tools';
import { op, org } from '../profile/settings';

export const EXTRACT_PERSONA_TOOL = strictTool({
  name: 'extract_persona',
  description: 'Record your structured analysis of communication preferences for this specific recipient.',
  input_schema: {
    type: 'object' as const,
    properties: {
      formality: {
        type: 'string',
        enum: ['formal', 'semi-formal', 'casual'],
        description: `Formality register observed in their emails and ${op.name}'s replies to them. formal = Dear/Regards, structured corporate language. semi-formal = professional but conversational. casual = first-name-only greetings, contractions, informal sign-offs.`,
      },
      prefersStructure: {
        type: 'boolean',
        description: 'True if replies to this person tend to use bullet points, numbered lists, or explicit section headers — and that structure is appropriate/expected. False if flowing prose is more typical and appropriate.',
      },
      responseExpectation: {
        type: 'string',
        enum: ['immediate', 'same-day', 'flexible'],
        description: 'Inferred response timing expectation. immediate = urgent language, short windows, multiple follow-ups in same day. same-day = expects reply within business hours. flexible = multi-day response cycles are normal.',
      },
      detectedPatterns: {
        type: 'array',
        items: { type: 'string' },
        description: `3–6 specific, actionable communication patterns. Ground each in something you actually observed. Examples: "Sends brief emails expecting concise replies — 2–3 sentences max", "Regularly CCs the whole team — keep replies professional in tone", "Uses formal salutations ('Dear ${op.name}') — match the register", "Emails arrive Monday mornings suggesting batch-review style", "Follow-up emails come within 2h if no reply — prioritise promptly".`,
      },
    },
    required: ['formality', 'prefersStructure', 'responseExpectation', 'detectedPatterns'],
  },
});

export function buildPersonaSystemPrompt(): string {
  return `You are a communication analyst. Your task is to infer how a specific email correspondent prefers to communicate, based on evidence from their email history with ${op.fullName}.

${op.name} manages client relationships at ${org.name}, ${org.personaDescription}.

Analyse the provided data carefully:
- INBOUND EMAILS: emails received FROM this person (shows their style, urgency, expectations)
- SENT REPLIES: ${op.name}'s sent replies TO this person (shows the register ${op.name} has found works with them)

Call extract_persona with your findings. Ground every inference in specific patterns you actually see — avoid generic defaults. If data is sparse, lean toward lower-confidence, simpler inferences.`;
}

export type InboundSummaryEntry = {
  subject:   string;
  action:    string;
  urgency?:  string;
  date:      string;
  snippet?:  string;
};

export type SentReplyEntry = {
  subject:  string;
  date:     string;
  wordCount: number;
  snippet:  string;
};

export function buildPersonaUserMessage(
  recipientEmail: string,
  recipientName:  string,
  inbound:  InboundSummaryEntry[],
  sent:     SentReplyEntry[],
): string {
  const inboundBlock = inbound.length > 0
    ? inbound.map(m => {
        const urgency = m.urgency ? ` [${m.urgency}]` : '';
        const snippet = m.snippet ? `\n  "${m.snippet.slice(0, 120)}"` : '';
        return `${m.date} | ${m.action}${urgency} | ${m.subject}${snippet}`;
      }).join('\n')
    : '(no inbound emails found in the last 6 months)';

  const sentBlock = sent.length > 0
    ? sent.map(m =>
        `${m.date} | ~${m.wordCount}w | Re: ${m.subject}\n  "${m.snippet.slice(0, 150)}"`
      ).join('\n')
    : '(no sent replies found)';

  return `Recipient: ${recipientName} <${recipientEmail}>

─── INBOUND EMAILS FROM THIS PERSON (${inbound.length}) ───
${inboundBlock}

─── ${op.label}'S SENT REPLIES TO THIS PERSON (${sent.length}) ───
${sentBlock}

Analyse these patterns and call extract_persona.`;
}
