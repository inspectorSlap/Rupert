import type { ModeDoc } from './schema';
import { op } from '../profile/settings';

const NOW = new Date().toISOString();

export const MODE_DEFINITIONS: ModeDoc[] = [
  {
    id:          'answer_question',
    displayName: 'Answer Question',
    whenToUse:   `Recipient asked a specific question and needs a direct answer. The primary value ${op.name} delivers is the answer itself.`,
    toneModifier: 'Be direct and factual. Lead with the answer. Support briefly if necessary. Do not hedge or over-explain.',
    structureHints: {
      targetWordCount:   50,
      paragraphGuidance: '1–2 sentences if answer is short; 1 paragraph if explanation is needed.',
      openerGuidance:    'Lead with the answer directly. Greeting optional depending on persona.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'schedule_meeting',
    displayName: 'Schedule Meeting',
    whenToUse:   'Meeting coordination — proposing, confirming, or arranging a call or in-person meeting. Options and logistics are the deliverable.',
    toneModifier: 'Be practical and options-forward. Propose specific times or ask for availability. Confirm logistics cleanly.',
    structureHints: {
      targetWordCount:   70,
      paragraphGuidance: '1–2 paragraphs: options/request + logistics or next step.',
      openerGuidance:    'Name the meeting purpose briefly before proposing times.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'decline_politely',
    displayName: 'Decline Politely',
    whenToUse:   `Saying no to a request — declining scope, declining a timeline, declining involvement. Warmth preserves the relationship; firmness protects ${op.name}.`,
    toneModifier: 'Be warm but firm. Acknowledge the ask. Decline clearly without over-apologising. Offer an alternative if one is genuinely available.',
    structureHints: {
      targetWordCount:   70,
      paragraphGuidance: '2 short paragraphs: acknowledgment + decline, then alternative or close.',
      openerGuidance:    'Open with acknowledgment of the request before declining.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'deliver_bad_news',
    displayName: 'Deliver Bad News',
    whenToUse:   'Communicating something the recipient won\'t like — a delay, a problem, a missed expectation, a "we can\'t do that." Honesty and accountability matter more than softening.',
    toneModifier: 'Be honest and accountable. Lead with the facts. Take ownership where warranted. Offer a path forward if one exists.',
    structureHints: {
      targetWordCount:   90,
      paragraphGuidance: '2 paragraphs: (1) the situation, (2) what happens next / path forward.',
      openerGuidance:    'Don\'t bury the news. State it clearly in the first sentence.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'acknowledge_receipt',
    displayName: 'Acknowledge Receipt',
    whenToUse:   `Confirming ${op.name} received something and it's being handled. No new information yet — just closing the loop so the recipient knows they're not waiting in silence.`,
    toneModifier: 'Be brief. Confirm receipt. Set expectations only if you have them. One short paragraph maximum.',
    structureHints: {
      targetWordCount:   35,
      paragraphGuidance: '1 short paragraph, 2 sentences max.',
      openerGuidance:    'Confirm receipt in the first sentence (e.g. "Got it" / "Thanks, [name]").',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'request_clarification',
    displayName: 'Request Clarification',
    whenToUse:   `${op.name} needs more information before work can proceed. Ask the one most important question — not multiple. Work is blocked until the answer arrives.`,
    toneModifier: 'Be specific about exactly what you need. Ask one focused question. Frame it as needing clarity to deliver the right result.',
    structureHints: {
      targetWordCount:   60,
      paragraphGuidance: '1 paragraph with exactly one question. Context optional but brief.',
      openerGuidance:    'Reference the request before asking. Don\'t open cold with a question.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'provide_update',
    displayName: 'Provide Update',
    whenToUse:   'Proactive status update on in-progress work. Client hasn\'t asked but deserves to know where things stand.',
    toneModifier: 'Be concise and action-forward. Name what\'s done, what\'s next, and any blockers. Skip pleasantries.',
    structureHints: {
      targetWordCount:   80,
      paragraphGuidance: '1–2 paragraphs, or a short bulleted list if multiple parallel items.',
      openerGuidance:    'Lead with status, not greeting.',
    },
    version:   1,
    updatedAt: NOW,
  },

  {
    id:          'confirm_decision',
    displayName: 'Confirm Decision',
    whenToUse:   'A decision was made or something is now definitely happening — confirming for the record. Closes ambiguity.',
    toneModifier: 'Be direct and declarative. State what was decided or what will happen. No hedging.',
    structureHints: {
      targetWordCount:   50,
      paragraphGuidance: '1 paragraph. State the decision; add follow-up only if action is needed from the recipient.',
      openerGuidance:    'Open with the confirmation (e.g. "Confirmed —" or "We\'re all set on X.").',
    },
    version:   1,
    updatedAt: NOW,
  },
];

export async function seedModes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
): Promise<void> {
  const batch = db.batch();
  for (const mode of MODE_DEFINITIONS) {
    const ref = db.collection('modes').doc(mode.id);
    batch.set(ref, mode, { merge: true });
  }
  await batch.commit();
}
