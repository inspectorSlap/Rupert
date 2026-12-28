import { settings } from '../profile/settings';
import { Storage } from '@google-cloud/storage';
import { announceSkillUpdate } from '../voices/publisher';
import * as logger from 'firebase-functions/logger';
import type { NarrativeDoc } from './schema';
import { localDate } from '../utils/date';

const SKILLS_BUCKET    = settings.skillsBucket;
const NARRATIVE_PREFIX = 'narrative';

export function narrativeDocToMarkdown(doc: NarrativeDoc): string {
  const clientDomains = doc.client_domains
    .map(d => `**${d.domain}:** ${d.relationship_notes}`)
    .join('\n');

  const deliverables = doc.recurring_deliverables
    .slice(0, 6)
    .map(d => `- **${d.label}:** ${d.description}`)
    .join('\n');

  return `# Professional Context: ${doc.display_name}
Version: ${doc.version} | Status: ${doc.status} | Updated: ${localDate(doc.last_modified_at)}
Corpus: ${doc.source_corpus_size} sent messages

## Who ${settings.operatorName} Is
${doc.professional_context}

## What ${settings.organizationShort} Delivers
${doc.agency_capabilities}

## Client Landscape
${clientDomains || '(not yet extracted)'}

## Recurring Project Types
${deliverables || '(not yet extracted)'}

## Commitment Style
${doc.commitment_style}

## Current Focus (last 3 months)
${doc.recent_focus}

---
*Published by RupertLife. Do not edit directly — re-run extraction or edit in the Life settings.*
`;
}

export async function publishNarrative(doc: NarrativeDoc): Promise<string> {
  logger.info('narrative-publisher: starting publish', {
    narrativeId: doc.id, version: doc.version,
  });

  const markdown = narrativeDocToMarkdown(doc);
  const gcsPath  = `${NARRATIVE_PREFIX}/${doc.id}.md`;
  const gcsUri   = `gs://${SKILLS_BUCKET}/${gcsPath}`;

  const storage = new Storage();
  await storage.bucket(SKILLS_BUCKET).file(gcsPath).save(markdown, {
    contentType: 'text/markdown',
    metadata: {
      narrativeId: doc.id,
      version:     String(doc.version),
      publishedAt: new Date().toISOString(),
    },
  });

  logger.info('narrative-publisher: published to GCS', {
    narrativeId: doc.id, gcsUri, bytes: Buffer.byteLength(markdown, 'utf8'),
  });

  await announceSkillUpdate('narrative', doc.id, gcsUri);
  return gcsUri;
}
