import { settings } from '../profile/settings';
import { agree, he, himself, his } from '../profile/pronouns';
import { z } from 'zod';
import type { NarrativeId } from './schema';
import type { CorpusMessage } from './extractor';
import { strictTool } from '../platform/strict-tools';
import { localDate } from '../utils/date';

export const NarrativeExtractionZodSchema = z.object({
  professional_context: z.string().min(20, 'professional_context must be a substantive paragraph'),
  agency_capabilities:  z.string().min(20, 'agency_capabilities must be a substantive paragraph'),
  client_domains: z.array(z.object({
    domain:             z.string().min(1),
    relationship_notes: z.string().min(5),
  })).min(1, 'need at least 1 client_domain entry'),
  recurring_deliverables: z.array(z.object({
    label:       z.string().min(1),
    description: z.string().min(5),
  })).min(1, 'need at least 1 recurring_deliverable entry'),
  commitment_style: z.string().min(20, 'commitment_style must be substantive'),
  recent_focus:     z.string().min(20, 'recent_focus must be substantive'),
});

export type NarrativeExtractionResult = z.infer<typeof NarrativeExtractionZodSchema>;

export const NARRATIVE_EXTRACTION_SKELETON = `{
  "professional_context": "…2–3 sentences on who ${settings.operatorName} is and what ${settings.organizationName} does, in ${his} own language…",
  "agency_capabilities": "…2–3 sentences on what ${settings.organizationName} actually delivers, grounded in corpus…",
  "client_domains": [
    { "domain": "…industry or client type…", "relationship_notes": "…1–2 sentences on tone / concerns / formality with this client type…" },
    { "domain": "…another…", "relationship_notes": "…1–2 sentences…" }
  ],
  "recurring_deliverables": [
    { "label": "…short label…", "description": "…one sentence on what this involves…" },
    { "label": "…", "description": "…" }
  ],
  "commitment_style": "…1–2 sentences on how ${settings.operatorName} frames timelines and commitments, with specific phrases…",
  "recent_focus": "…2–3 sentences summarising dominant projects/topics in the most recent emails…"
}`;

export const EXTRACT_NARRATIVE_TOOL = strictTool({
  name: 'extract_narrative',
  description: `Record your structured analysis of ${settings.operatorName}\'s professional context extracted from the email corpus.`,
  input_schema: {
    type: 'object' as const,
    properties: {
      professional_context: {
        type: 'string',
        description: `2–3 sentences describing who ${settings.operatorName} is and what ${settings.organizationName} does — extracted from how ${he('describes')} ${himself} and ${his} company in the emails, not from generic assumptions. Use the language ${he()} actually ${agree('uses')}.`,
      },
      agency_capabilities: {
        type: 'string',
        description: `2–3 sentences describing what ${settings.organizationName} actually delivers — extracted from how ${settings.operatorName} describes project scope, deliverables, and capabilities in the corpus. Quote or paraphrase ${his} actual language.`,
      },
      client_domains: {
        type: 'array',
        description: 'The client industries or relationship categories that appear in the corpus.',
        items: {
          type: 'object',
          properties: {
            domain: {
              type: 'string',
              description: 'Industry or client type: "pharmaceutical", "technology", "healthcare", etc.',
            },
            relationship_notes: {
              type: 'string',
              description: `1–2 sentences on how ${settings.operatorName} communicates with this client type — tone, formality level, typical concerns.`,
            },
          },
          required: ['domain', 'relationship_notes'],
        },
      },
      recurring_deliverables: {
        type: 'array',
        description: 'The recurring project types and deliverables that appear across multiple emails.',
        items: {
          type: 'object',
          properties: {
            label: {
              type: 'string',
              description: 'Short label for this deliverable type: "site content updates", "compliance copy reviews", "app feature launches", etc.',
            },
            description: {
              type: 'string',
              description: 'One sentence on what this typically involves, based on corpus evidence.',
            },
          },
          required: ['label', 'description'],
        },
      },
      commitment_style: {
        type: 'string',
        description: `1–2 sentences describing how ${settings.operatorName} frames timelines and commitments in practice — specific phrases ${he('uses')}, whether ${he('hedges')} or ${agree('commits')} firmly, how ${he('manages')} client expectations. Ground in actual examples from the corpus.`,
      },
      recent_focus: {
        type: 'string',
        description: '2–3 sentences summarising what projects, topics, or client concerns appear most frequently in the most recent emails in the corpus (last 3 months). This gives the draft generator a sense of current context.',
      },
    },
    required: [
      'professional_context',
      'agency_capabilities',
      'client_domains',
      'recurring_deliverables',
      'commitment_style',
      'recent_focus',
    ],
  },
});

export function buildNarrativeSystemPrompt(_narrativeId: NarrativeId): string {
  return `You are a business analyst. Your task is to extract ${settings.fullName}'s professional context from a sample of ${his} sent emails.

${settings.operatorName} is the principal. These emails represent ${his} real client work. Your goal is to build a concise, accurate context document that will help an AI draft assistant write better emails on ${his} behalf — not by mimicking ${his} style (that's a separate Voice Guide), but by knowing WHO ${he('is')} and WHAT ${he('works')} on.

Analyse the provided email samples carefully, then call extract_narrative with your findings. Ground every observation in patterns you actually see across multiple samples — do not invent details or rely on generic assumptions about ${settings.industryExample}.

Key things to extract:
- How ${settings.operatorName} describes ${his} role and company (not "${settings.roleExample}" — what do the emails actually say?)
- What specific types of work/projects ${settings.organizationName} delivers (look for recurring scope descriptions)
- The industries and relationship types appearing in the corpus — and how ${his} tone shifts between them
- Recurring deliverable types: what concrete things get delivered? (site updates, copy, apps, reports?)
- How ${he('manages')} timelines and commitments: ${agree('does')} ${he()} give firm dates, use qualifiers, check with team first?
- What topics/projects dominate the most recent emails — this infers current priorities

Produce crisp, dense output. The resulting context doc will be injected into an AI prompt alongside a voice guide. Every sentence must earn its place — no padding or generic agency-speak.

**CRITICAL — return the shape declared by the tool schema. \`client_domains\` and \`recurring_deliverables\` MUST be arrays of objects, NOT narrative strings.** Reference shape (fill each … with real corpus-grounded values):

\`\`\`json
${NARRATIVE_EXTRACTION_SKELETON}
\`\`\``;
}

export function buildNarrativeUserMessage(
  samples: CorpusMessage[],
): string {

  const recentCutoff = Math.floor(samples.length * 0.67);
  const sorted = [...samples].sort((a, b) => b.sentAt.localeCompare(a.sentAt));

  const formatted = sorted.map((m, i) => {
    const date    = localDate(m.sentAt);
    const recency = i < recentCutoff ? '' : ' [OLDER]';
    return `[${i + 1}]${recency} ${date} | Subject: ${m.subject} | ~${m.wordCount} words\n${m.body}`;
  }).join('\n\n---\n\n');

  return `Here are ${samples.length} sent emails from ${settings.operatorName}'s corpus. Emails without [OLDER] are from the last 3 months — use these to infer recent_focus. Analyse all samples and call extract_narrative.\n\n${formatted}`;
}
