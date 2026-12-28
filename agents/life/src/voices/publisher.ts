import { settings } from '../profile/settings';
import { Storage } from '@google-cloud/storage';
import { sendCommand } from '../exchange/se-client';
import { hasExchange } from '../exchange/url';
import * as logger from 'firebase-functions/logger';
import type { VoiceDoc } from './schema';
import { localDate } from '../utils/date';

const SKILLS_BUCKET = settings.skillsBucket;
const VOICES_PREFIX = 'voices';

export function voiceDocToMarkdown(doc: VoiceDoc): string {

  const preferred = doc.vocabulary.preferred_terms.slice(0, 8).map(t => `"${t}"`).join(', ');
  const avoided   = doc.vocabulary.avoided_terms.slice(0, 6).map(t => `"${t}"`).join(', ');

  const openers = doc.structure.opener_patterns.slice(0, 5).map(p => `- ${p}`).join('\n');
  const closers = doc.structure.closer_patterns.slice(0, 5).map(p => `- ${p}`).join('\n');

  const quirks = doc.syntactic_quirks ?? [];
  const quirksSection = quirks.length === 0 ? '' : `
## ⚠ Syntactic quirks — reproduce exactly, do not correct
These are intentional idiosyncrasies. A grammar checker would flag them; a good draft generator won't.

${quirks.map(q => `### ${q.name}
${q.description}
**Pattern:** \`${q.pattern}\`
**Reproduction rule:** ${q.reproduction_note}
**Example from corpus:** "${q.example}"`).join('\n\n')}
`;

  const { min, max, median } = doc.structure.typical_length_words;
  const { uses_bullets, uses_emphasis, paragraph_norm } = doc.structure.formatting;

  return `# Voice: ${doc.display_name}
Version: ${doc.version} | Status: ${doc.status} | Updated: ${localDate(doc.last_modified_at)}
Corpus: ${doc.source_corpus_size} sent messages

## Description
${doc.description}

## Tone
${doc.tone}

## Posture
${doc.posture}

## Vocabulary
**Use:** ${preferred || '(not yet extracted)'}
**Avoid:** ${avoided || '(not yet extracted)'}

## Message Structure
- Length: ${min}–${max} words (median ${median})
- Paragraph style: ${paragraph_norm}
- Bullet lists: ${uses_bullets}
- Bold/italic: ${uses_emphasis}

## Opening patterns (most common first)
${openers || '- (not yet extracted)'}

## Closing patterns (most common first)
${closers || '- (not yet extracted)'}

## Context lenses
**Delivering bad news:** ${doc.lenses.delivering_bad_news}
**Asking for things:** ${doc.lenses.asking_for_things}
**Declining:** ${doc.lenses.declining}
**Acknowledging:** ${doc.lenses.acknowledging}
**Pushing back:** ${doc.lenses.pushing_back}

## Style markers (per 100 words)
- Em-dash (—): ${doc.markers.em_dash_rate.toFixed(1)}
- En-dash (–): ${(doc.markers.en_dash_rate ?? 0).toFixed(1)}
- Semicolons: ${doc.markers.semicolon_rate.toFixed(1)}
- Rhetorical questions: ${doc.markers.rhetorical_question_rate.toFixed(1)}
- Self-references (I/me/my): ${doc.markers.self_reference_rate.toFixed(1)}
${quirksSection}
---
*Published by RupertLife. Do not edit directly — changes must go through the Voice tab.*
`;
}

export async function publishVoice(doc: VoiceDoc): Promise<string> {
  logger.info('voice-publisher: starting publish', { voiceId: doc.id, version: doc.version });

  const markdown = voiceDocToMarkdown(doc);
  const gcsPath  = `${VOICES_PREFIX}/${doc.id}.md`;
  const gcsUri   = `gs://${SKILLS_BUCKET}/${gcsPath}`;

  const storage = new Storage();
  await storage.bucket(SKILLS_BUCKET).file(gcsPath).save(markdown, {
    contentType: 'text/markdown',
    metadata: {
      voiceId:     doc.id,
      version:     String(doc.version),
      publishedAt: new Date().toISOString(),
    },
  });

  logger.info('voice-publisher: published to GCS', {
    voiceId: doc.id, gcsUri, bytes: Buffer.byteLength(markdown, 'utf8'),
  });

  await announceSkillUpdate('voice', doc.id, gcsUri);
  return gcsUri;
}

export async function announceSkillUpdate(kind: 'voice' | 'narrative', id: string, path: string): Promise<void> {
  if (!hasExchange) return;
  try {
    await sendCommand('VOICE_UPDATED', { kind, id, path, updatedAt: new Date().toISOString() }, { to: 'rupert-pm', idempotencyKey: `voice-updated-${kind}-${id}-${Date.now()}`, timeoutMs: 15_000 });
  } catch (e: any) {
    logger.warn('skills update not announced to PM (it reloads on its next read)', { kind, id, err: e?.message });
  }
}
