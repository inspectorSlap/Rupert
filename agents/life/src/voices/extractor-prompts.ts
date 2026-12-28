import { settings } from '../profile/settings';
import { agree, capital, he, himself, his } from '../profile/pronouns';
import { z } from 'zod';
import type { VoiceId } from './schema';
import { strictTool } from '../platform/strict-tools';
import { localDate } from '../utils/date';

export const VoiceExtractionZodSchema = z.object({
  tone:    z.string().min(20, 'tone must be a substantive paragraph'),
  posture: z.string().min(20, 'posture must be a substantive paragraph'),
  vocabulary: z.object({
    preferred_terms: z.array(z.string().min(1)).min(3, 'need at least 3 preferred terms'),
    avoided_terms:   z.array(z.string().min(1)).min(2, 'need at least 2 avoided terms'),
    register:        z.enum(['casual', 'professional', 'mixed']),
  }),
  structure: z.object({
    typical_length_words: z.object({
      min:    z.number(),
      max:    z.number(),
      median: z.number(),
    }),
    opener_patterns: z.array(z.string().min(1)).min(2, 'need at least 2 opener patterns'),
    closer_patterns: z.array(z.string().min(1)).min(2, 'need at least 2 closer patterns'),
    formatting: z.object({
      uses_bullets:   z.enum(['rarely', 'sometimes', 'often']),
      uses_emphasis:  z.enum(['rarely', 'sometimes', 'often']),
      paragraph_norm: z.enum(['short', 'medium', 'long']),
    }),
  }),
  lenses: z.object({
    delivering_bad_news: z.string().min(5),
    asking_for_things:   z.string().min(5),
    declining:           z.string().min(5),
    acknowledging:       z.string().min(5),
    pushing_back:        z.string().min(5),
  }),
  markers: z.object({
    semicolon_rate:           z.number(),
    em_dash_rate:             z.number(),
    en_dash_rate:             z.number(),
    rhetorical_question_rate: z.number(),
    self_reference_rate:      z.number(),
  }),
  syntactic_quirks: z.array(z.object({
    name:              z.string().min(1),
    description:       z.string().min(1),
    pattern:           z.string().min(1),
    reproduction_note: z.string().min(1),
    example:           z.string().min(1),
  })),
});

export type VoiceExtractionResult = z.infer<typeof VoiceExtractionZodSchema>;

const VOICE_CONTEXT: Record<VoiceId, string> = {
  [settings.personalVoiceId]: settings.personalVoiceContext,

  [settings.professionalVoiceId]: settings.professionalVoiceContext,
};

export const EXTRACT_VOICE_TOOL = strictTool({
  name: 'extract_voice',
  description: `Record your structured analysis of ${settings.operatorName}\'s writing voice extracted from the email corpus.`,
  input_schema: {
    type: 'object' as const,
    properties: {
      tone: {
        type: 'string',
        description: '3–5 sentence narrative describing the overall tone and emotional register. Ground in observed patterns from the samples.',
      },
      posture: {
        type: 'string',
        description: `2–3 sentences on how ${settings.operatorName} positions ${himself}: directness, formality level, confidence, hedging tendency.`,
      },
      vocabulary: {
        type: 'object',
        properties: {
          preferred_terms: {
            type: 'array',
            items: { type: 'string' },
            description: `Phrases ${settings.operatorName} actually uses (e.g. "Let me know if you have any questions", "Happy to help"). Extract verbatim from samples. 5–12 items.`,
          },
          avoided_terms: {
            type: 'array',
            items: { type: 'string' },
            description: `Phrases that would sound unlike ${settings.operatorName} — overly formal, filler phrases, corporate jargon absent from ${his} writing. 4–8 items.`,
          },
          register: {
            type: 'string',
            enum: ['casual', 'professional', 'mixed'],
            description: 'Overall register for this voice.',
          },
        },
        required: ['preferred_terms', 'avoided_terms', 'register'],
      },
      structure: {
        type: 'object',
        properties: {
          typical_length_words: {
            type: 'object',
            properties: {
              min:    { type: 'number', description: '10th-percentile word count' },
              max:    { type: 'number', description: '90th-percentile word count' },
              median: { type: 'number', description: 'Median word count' },
            },
            required: ['min', 'max', 'median'],
          },
          opener_patterns: {
            type: 'array',
            items: { type: 'string' },
            description: 'Most common opening lines, most frequent first. Include frequency hint if clear (e.g. "Hi {FirstName}," or "Hi {Name}, Hope you\'re well."). 3–8 items.',
          },
          closer_patterns: {
            type: 'array',
            items: { type: 'string' },
            description: 'Most common closing lines before signature, most frequent first. 3–6 items.',
          },
          formatting: {
            type: 'object',
            properties: {
              uses_bullets:   { type: 'string', enum: ['rarely', 'sometimes', 'often'] },
              uses_emphasis:  { type: 'string', enum: ['rarely', 'sometimes', 'often'] },
              paragraph_norm: { type: 'string', enum: ['short', 'medium', 'long'], description: 'Typical paragraph length: short=1–2 sentences, medium=3–4, long=5+' },
            },
            required: ['uses_bullets', 'uses_emphasis', 'paragraph_norm'],
          },
        },
        required: ['typical_length_words', 'opener_patterns', 'closer_patterns', 'formatting'],
      },
      lenses: {
        type: 'object',
        description: `How ${settings.operatorName}\'s tone shifts in specific contexts. Each lens is 1–2 sentences of guidance for draft generation.`,
        properties: {
          delivering_bad_news: { type: 'string' },
          asking_for_things:   { type: 'string' },
          declining:           { type: 'string' },
          acknowledging:       { type: 'string' },
          pushing_back:        { type: 'string' },
        },
        required: ['delivering_bad_news', 'asking_for_things', 'declining', 'acknowledging', 'pushing_back'],
      },
      markers: {
        type: 'object',
        description: 'Statistical style markers. Estimate rates per 100 words from the samples. Count em-dash (—, U+2014) and en-dash (–, U+2013) separately — they are different characters.',
        properties: {
          semicolon_rate:           { type: 'number', description: 'Semicolons per 100 words (0.0–2.0 typical)' },
          em_dash_rate:             { type: 'number', description: 'Em-dashes (—, U+2014) per 100 words (0.0–2.0 typical)' },
          en_dash_rate:             { type: 'number', description: 'En-dashes (–, U+2013) per 100 words (0.0–2.0 typical). Distinct from em-dash.' },
          rhetorical_question_rate: { type: 'number', description: 'Rhetorical questions per 100 words (0.0–1.0 typical)' },
          self_reference_rate:      { type: 'number', description: 'I/me/my per 100 words (2.0–8.0 typical)' },
        },
        required: ['semicolon_rate', 'em_dash_rate', 'en_dash_rate', 'rhetorical_question_rate', 'self_reference_rate'],
      },
      syntactic_quirks: {
        type: 'array',
        description: `Intentional idiosyncrasies that must be reproduced exactly by the draft generator.
Look specifically for:
- Exact punctuation characters in greetings: ${agree('does')} ${he()} use comma, en-dash (–), em-dash (—), or something else? Is there a space before or after the dash?
- Spacing around dashes: "Hi April– " (no space before, space after) vs "Hi April – " vs "Hi April — "
- Non-standard capitalisation patterns (e.g. lowercase after a dash, "hi" not "Hi" in certain contexts)
- Contraction/apostrophe choices
- Any other pattern that is consistently present and would be "corrected" by standard grammar tools but is distinctively ${settings.operatorName}'s

For each quirk: provide the exact literal pattern (with {placeholder} for variable names), a character-precise reproduction note, and a verbatim example from the corpus. If you see no quirks, return an empty array.`,
        items: {
          type: 'object',
          properties: {
            name:              { type: 'string', description: 'camelCase identifier: "greetingDash", "noSpaceBeforeDash", etc.' },
            description:       { type: 'string', description: 'One sentence: what this quirk is.' },
            pattern:           { type: 'string', description: 'Exact literal pattern with {placeholder} for variables, e.g. "Hi {Name}– "' },
            reproduction_note: { type: 'string', description: 'Character-precise instruction: exact Unicode character, spacing, casing. E.g. "Use en-dash (–, U+2013), NEVER em-dash (—). Zero space before, one space after."' },
            example:           { type: 'string', description: 'Verbatim snippet from corpus showing this quirk in context.' },
          },
          required: ['name', 'description', 'pattern', 'reproduction_note', 'example'],
        },
      },
    },
    required: ['tone', 'posture', 'vocabulary', 'structure', 'lenses', 'markers', 'syntactic_quirks'],
  },
});

export const VOICE_EXTRACTION_SKELETON = `{
  "tone": "…3–5 sentence description of overall tone and register…",
  "posture": "…2–3 sentences on directness, formality, confidence, hedging…",
  "vocabulary": {
    "preferred_terms": ["…phrase 1…", "…phrase 2…", "…phrase 3…"],
    "avoided_terms": ["…phrase 1…", "…phrase 2…"],
    "register": "professional"
  },
  "structure": {
    "typical_length_words": { "min": 20, "max": 300, "median": 80 },
    "opener_patterns": ["…pattern 1…", "…pattern 2…"],
    "closer_patterns": ["…pattern 1…", "…pattern 2…"],
    "formatting": {
      "uses_bullets": "sometimes",
      "uses_emphasis": "rarely",
      "paragraph_norm": "medium"
    }
  },
  "lenses": {
    "delivering_bad_news": "…1–2 sentence guidance grounded in corpus…",
    "asking_for_things": "…1–2 sentence guidance…",
    "declining": "…1–2 sentence guidance…",
    "acknowledging": "…1–2 sentence guidance…",
    "pushing_back": "…1–2 sentence guidance…"
  },
  "markers": {
    "semicolon_rate": 0.5,
    "em_dash_rate": 0.2,
    "en_dash_rate": 0.1,
    "rhetorical_question_rate": 0.3,
    "self_reference_rate": 4.0
  },
  "syntactic_quirks": [
    {
      "name": "greetingDash",
      "description": "…what this quirk is…",
      "pattern": "Hi {Name}– ",
      "reproduction_note": "…exact chars and spacing…",
      "example": "…verbatim example from corpus…"
    }
  ]
}`;

export function buildExtractionSystemPrompt(voiceId: VoiceId): string {
  const context = VOICE_CONTEXT[voiceId].trim();
  return `You are a writing-style analyst. Your task is to extract ${settings.fullName}'s writing voice from a sample of ${his} sent emails.

Context:
${context}

Analyse the provided email samples carefully, then call extract_voice with your findings. Ground every observation in patterns you actually see across multiple samples — avoid generic writing advice.

Key things to look for:
- How ${settings.operatorName} opens and closes messages (exact phrases, not paraphrases)
- ${capital(his)} vocabulary fingerprint: what ${he('says')} and what ${he()} conspicuously doesn't say
- How formal/informal ${his} register is in practice
- Whether tone shifts by context (apologising vs. requesting vs. pushing back)
- Statistical patterns: ${agree('does')} ${he()} use dashes, semicolons, bullet points?
- Paragraph length habits

**Critical — syntactic quirks (look carefully):**
Examine the exact characters used, not just the general pattern. Specifically:
- What punctuation follows the recipient's name in greetings? A comma? An en-dash (–)? An em-dash (—)? A hyphen (-)? Is there a space BEFORE the punctuation? After?
- En-dash (–, U+2013) and em-dash (—, U+2014) are different characters — count and report them separately. A pattern like "Hi April–" (no space, en-dash) is a distinct quirk from "Hi April —" (space, em-dash).
- Are there capitalisation choices that would be "corrected" by standard tools but are consistent in the corpus?
- Any other structural pattern that is consistently ${settings.operatorName}'s even if grammatically non-standard.

For each quirk found: capture the exact character, the exact spacing, a verbatim example, and a reproduction note precise enough that an LLM could reproduce it without guessing.

For lenses: if you see limited examples of a context type, extrapolate carefully from register and posture rather than inventing.

**CRITICAL — return NESTED OBJECTS, not summary strings.** The extract_voice tool expects:
- \`vocabulary\` as an object with keys \`preferred_terms\` (array), \`avoided_terms\` (array), \`register\` (string).
- \`structure\` as an object with keys \`typical_length_words\` (object of min/max/median), \`opener_patterns\` (array), \`closer_patterns\` (array), \`formatting\` (object of uses_bullets/uses_emphasis/paragraph_norm).
- \`lenses\` as an object with keys \`delivering_bad_news\`, \`asking_for_things\`, \`declining\`, \`acknowledging\`, \`pushing_back\` (each a string).
- \`markers\` as an object with 5 numeric rate fields.
- \`syntactic_quirks\` as an array of objects (may be empty).

Do NOT collapse these into narrative strings. Populate each field as its declared type.

Reference shape (fields marked with … must be filled with real corpus-grounded values):

\`\`\`json
${VOICE_EXTRACTION_SKELETON}
\`\`\``;
}

export function buildExtractionUserMessage(
  samples: Array<{ messageId: string; subject: string; body: string; sentAt: string; wordCount: number }>,
): string {
  const formatted = samples.map((m, i) => {
    const date = localDate(m.sentAt);
    return `[${i + 1}] ${date} | Subject: ${m.subject} | ~${m.wordCount} words\n${m.body}`;
  }).join('\n\n---\n\n');

  return `Here are ${samples.length} sent emails from ${settings.operatorName}'s corpus, spanning recent months. Analyse them and call extract_voice.\n\n${formatted}`;
}

export { VOICE_CONTEXT };
