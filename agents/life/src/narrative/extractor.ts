import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { createHash, randomUUID } from 'crypto';
import { getGmailApi } from '../gmail/auth';
import { lensCall } from '../platform/lens-call';
import {
  type NarrativeId, type NarrativeDoc,
  type ClientDomain, type RecurringDeliverable,
  saveNarrativeDoc,
} from './schema';
import { publishNarrative } from './publisher';
import {
  EXTRACT_NARRATIVE_TOOL,
  NarrativeExtractionZodSchema,
  NARRATIVE_EXTRACTION_SKELETON,
  buildNarrativeSystemPrompt,
  buildNarrativeUserMessage,
} from './extractor-prompts';
import type { ZodError } from 'zod';

export type CorpusMessage = {
  messageId: string;
  subject:   string;
  body:      string;
  sentAt:    string;
  wordCount: number;
};

const TRAINING_EXCLUDED_ADDRESSES = new Set(settings.trainingExcludedAddresses);

export async function extractNarrative(
  narrativeId: NarrativeId,
  db: FirebaseFirestore.Firestore,
): Promise<NarrativeDoc> {
  logger.info('narrative-extractor: starting bootstrap', { narrativeId });

  if (narrativeId === settings.personalVoiceId) {
    throw new Error(`narrative-extractor: ${settings.personalVoiceId} not yet configured — add gmail.readonly scope to personal OAuth`);
  }

  logger.info('narrative-extractor: fetching sent message list');
  const messageIds = await fetchSentMessageIds(1000);
  logger.info('narrative-extractor: message IDs fetched', { count: messageIds.length });

  const metadata = await fetchMessageMetadata(messageIds);
  const filtered = filterOutbound(metadata);
  logger.info('narrative-extractor: after filtering', { total: metadata.length, filtered: filtered.length });

  const sampleIds = stratifiedSample(filtered, 50);

  logger.info('narrative-extractor: fetching full bodies for sample', { count: sampleIds.length });
  const corpus = await fetchMessageBodies(sampleIds);

  logger.info('narrative-extractor: running LLM extraction', { sampleSize: corpus.length });
  const extracted = await runLlmExtraction(narrativeId, corpus);

  const now = new Date().toISOString();
  const doc: NarrativeDoc = {
    id:           narrativeId,
    display_name: narrativeId === settings.professionalVoiceId
      ? `${settings.fullName} — Professional Context`
      : `${settings.fullName} — Personal Context`,
    status:       'approved',
    version:      1,
    professional_context:   extracted.professional_context as string,
    agency_capabilities:    extracted.agency_capabilities as string,
    client_domains:         (extracted.client_domains ?? []) as ClientDomain[],
    recurring_deliverables: (extracted.recurring_deliverables ?? []) as RecurringDeliverable[],
    commitment_style:       extracted.commitment_style as string,
    recent_focus:           extracted.recent_focus as string,
    source_corpus_size: corpus.length,
    extracted_at:       now,
    last_modified_at:   now,
  };

  await saveNarrativeDoc(db, doc);
  logger.info('narrative-extractor: saved to Firestore', { narrativeId });

  const gcsUri = await publishNarrative(doc);
  logger.info('narrative-extractor: published to skills bucket', { narrativeId, gcsUri });

  const published: NarrativeDoc = { ...doc, skills_bucket_path: gcsUri, last_published_at: now };
  await saveNarrativeDoc(db, published);

  return published;
}

async function fetchSentMessageIds(maxCount: number): Promise<string[]> {
  const gmail = getGmailApi();
  const ids: string[] = [];
  let pageToken: string | undefined;

  while (ids.length < maxCount) {
    const res = await gmail.users.messages.list({
      userId:     'me',
      labelIds:   ['SENT'],
      maxResults: Math.min(500, maxCount - ids.length),
      ...(pageToken ? { pageToken } : {}),
    });

    const messages = res.data.messages ?? [];
    ids.push(...messages.map(m => m.id!).filter(Boolean));

    pageToken = res.data.nextPageToken ?? undefined;
    if (!pageToken) break;
  }

  return ids;
}

type MessageMeta = {
  messageId:   string;
  subject:     string;
  sentAt:      string;
  snippet:     string;
  sizeBytes:   number;
  toAddresses: string;
};

async function fetchMessageMetadata(ids: string[]): Promise<MessageMeta[]> {
  const gmail = getGmailApi();
  const BATCH = 50;
  const results: MessageMeta[] = [];

  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(id => gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['Subject', 'Date', 'To'],
      }))
    );

    for (const result of fetched) {
      if (result.status !== 'fulfilled') continue;
      const msg = result.value.data;
      if (!msg.id) continue;

      const headers = msg.payload?.headers ?? [];
      const get = (name: string) =>
        headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';

      results.push({
        messageId:   msg.id,
        subject:     get('Subject') || '(no subject)',
        sentAt:      normaliseDate(get('Date')),
        snippet:     msg.snippet ?? '',
        sizeBytes:   msg.sizeEstimate ?? 0,
        toAddresses: get('To'),
      });
    }
  }

  return results;
}

function normaliseDate(raw: string): string {
  try { return new Date(raw).toISOString(); }
  catch { return new Date().toISOString(); }
}

function filterOutbound(messages: MessageMeta[]): MessageMeta[] {
  return messages.filter(m => {
    const sub    = m.subject.toLowerCase();
    const toNorm = m.toAddresses.toLowerCase();

    if ([...TRAINING_EXCLUDED_ADDRESSES].some(addr => toNorm.includes(addr))) return false;
    if (/^(re:|fwd:|fw:|auto:|out of office|automatic reply)/i.test(m.subject)) return false;
    if (/\b(calendar invite|zoom invite|meeting request|has invited you)\b/i.test(sub)) return false;
    if (m.snippet.trim().length < 30) return false;
    if (m.sizeBytes > 80_000) return false;
    return true;
  });
}

function stratifiedSample(messages: MessageMeta[], targetCount: number): string[] {
  if (messages.length <= targetCount) return messages.map(m => m.messageId);

  const now  = Date.now();
  const mo3  = now - 90  * 24 * 3600 * 1000;
  const mo12 = now - 365 * 24 * 3600 * 1000;

  const recent   = messages.filter(m => new Date(m.sentAt).getTime() > mo3);
  const midRange = messages.filter(m => {
    const t = new Date(m.sentAt).getTime();
    return t <= mo3 && t > mo12;
  });
  const older    = messages.filter(m => new Date(m.sentAt).getTime() <= mo12);

  const perBucket = Math.ceil(targetCount / 3);
  const pick = (arr: MessageMeta[], n: number) =>
    [...arr].sort(() => Math.random() - 0.5).slice(0, n);

  const sampled = [
    ...pick(recent,   Math.min(perBucket, recent.length)),
    ...pick(midRange, Math.min(perBucket, midRange.length)),
    ...pick(older,    Math.min(perBucket, older.length)),
  ];

  if (sampled.length < targetCount) {
    const seen      = new Set(sampled.map(m => m.messageId));
    const remaining = messages.filter(m => !seen.has(m.messageId));
    sampled.push(...pick(remaining, targetCount - sampled.length));
  }

  return sampled.slice(0, targetCount).map(m => m.messageId);
}

async function fetchMessageBodies(ids: string[]): Promise<CorpusMessage[]> {
  const gmail = getGmailApi();
  const BATCH = 10;
  const results: CorpusMessage[] = [];

  for (let i = 0; i < ids.length; i += BATCH) {
    const batch   = ids.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(id => gmail.users.messages.get({ userId: 'me', id, format: 'full' }))
    );

    for (const result of fetched) {
      if (result.status !== 'fulfilled') continue;
      const msg = result.value.data;
      if (!msg.id || !msg.payload) continue;

      const headers = msg.payload.headers ?? [];
      const get = (name: string) =>
        headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';

      const body      = extractPlainText(msg.payload);
      const cleaned   = cleanEmailBody(body);
      const wordCount = cleaned.split(/\s+/).filter(Boolean).length;

      if (wordCount < 10) continue;

      results.push({
        messageId: msg.id,
        subject:   get('Subject') || '(no subject)',
        sentAt:    normaliseDate(get('Date')),
        body:      cleaned.slice(0, 2000),
        wordCount,
      });
    }
  }

  return results;
}

function extractPlainText(payload: any): string {
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64').toString('utf-8');
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const text = extractPlainText(part);
      if (text) return text;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    const html = Buffer.from(payload.body.data, 'base64').toString('utf-8');
    return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }
  return '';
}

function cleanEmailBody(raw: string): string {
  return raw
    .replace(/^On .+wrote:[\s\S]*/im, '')
    .replace(/^>.*$/gm, '')
    .replace(/\n--\s*\n[\s\S]*/m, '')
    .replace(/^CONFIDENTIAL.*$/im, '')
    .replace(/^This email.*confidential[\s\S]*/im, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function runLlmExtraction(
  narrativeId: NarrativeId,
  corpus: CorpusMessage[],
): Promise<Record<string, any>> {
  const systemPrompt = buildNarrativeSystemPrompt(narrativeId);
  const userMsg      = buildNarrativeUserMessage(corpus);
  const promptHash   = createHash('sha1').update(systemPrompt).digest('hex');

  const firstResult = await _callNarrativeExtractor(
    narrativeId, corpus.length, promptHash,
    systemPrompt, userMsg,
    `narrative-${narrativeId}-${randomUUID().slice(0, 8)}`,
    'first',
  );

  const validated = NarrativeExtractionZodSchema.safeParse(firstResult);
  if (validated.success) {
    logger.info('narrative-extractor: first attempt validated', { narrativeId });
    return validated.data as Record<string, any>;
  }

  const missingPaths = _summarizeZodErrors(validated.error);
  logger.warn('narrative-extractor: first attempt incomplete, retrying', { narrativeId, missingPaths });

  const retryUserMsg = `Your previous extract_narrative call returned an INCOMPLETE or MALFORMED result. The following fields are missing, wrong-type, or empty:

${missingPaths.map(p => `  - ${p}`).join('\n')}

**Most common failure: returning a NARRATIVE STRING where the schema expects an ARRAY of objects.** For example, \`client_domains\` must be an ARRAY of {domain, relationship_notes} objects, NOT a paragraph describing the client domains.

Your previous output (for context, may include type errors):
${JSON.stringify(firstResult, null, 2)}

Re-run the extract_narrative tool. Every field must match this exact shape (use real corpus-grounded values in place of the …placeholders):

\`\`\`json
${NARRATIVE_EXTRACTION_SKELETON}
\`\`\`

Use your previous \`professional_context\`, \`agency_capabilities\`, \`commitment_style\`, \`recent_focus\` verbatim if those were populated; fill in every OTHER field as its declared array-of-objects type.`;

  const retryResult = await _callNarrativeExtractor(
    narrativeId, corpus.length, promptHash,
    systemPrompt, retryUserMsg,
    `narrative-${narrativeId}-${randomUUID().slice(0, 8)}-retry`,
    'retry',
  );

  const merged = _mergeDeep(firstResult, retryResult);
  const revalidated = NarrativeExtractionZodSchema.safeParse(merged);
  if (revalidated.success) {
    logger.info('narrative-extractor: retry-merged validated', { narrativeId });
    return revalidated.data as Record<string, any>;
  }

  const stillMissing = _summarizeZodErrors(revalidated.error);
  logger.error('narrative-extractor: retry still incomplete', { narrativeId, stillMissing });
  throw new Error(
    `narrative-extractor: LLM returned incomplete tool_use even after retry. Missing/invalid: ${stillMissing.slice(0, 5).join(', ')}${stillMissing.length > 5 ? ` (+${stillMissing.length - 5} more)` : ''}`,
  );
}

async function _callNarrativeExtractor(
  narrativeId:   NarrativeId,
  corpusSize:    number,
  promptHash:    string,
  systemPrompt:  string,
  userMsg:       string,
  correlationId: string,
  attempt:       'first' | 'retry',
): Promise<Record<string, any>> {
  const lensResult = await lensCall('life.narrative-extraction-v1', {
    intent:        'life-narrative-extraction',
    system:        systemPrompt,
    user:          userMsg,
    tools:         [EXTRACT_NARRATIVE_TOOL],
    toolChoice:    { type: 'tool', name: 'extract_narrative' },
    model:         'claude-sonnet-5-5',
    maxTokens:     8192,
    correlationId,
    substrate: {
      'prompt_versions.narrative_extraction': promptHash,
      'narrative.corpus_size':                corpusSize,
      'narrative.corpus_window_days':         30,
      'narrative.id':                         String(narrativeId),
      'narrative.extraction_attempt':         attempt,
      'swarm.trigger_kind':                   'manual',
    },
  });
  const response = {
    content:     lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage:       lensResult.usage,
  };

  const toolUse = response.content.find((b: any) => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    throw new Error(`narrative-extractor: LLM did not call extract_narrative tool on ${attempt} attempt`);
  }

  logger.info('narrative-extractor: LLM extraction complete', {
    narrativeId,
    attempt,
    stopReason:   response.stop_reason,
    inputTokens:  response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  });

  if (response.stop_reason === 'max_tokens') {
    throw new Error(
      `narrative-extractor: LLM hit max_tokens limit (${response.usage.output_tokens} tokens) — increase max_tokens`,
    );
  }

  return toolUse.input as Record<string, any>;
}

function _mergeDeep(base: Record<string, any>, overlay: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...base };
  for (const key of Object.keys(overlay ?? {})) {
    const b = base?.[key];
    const o = overlay[key];
    if (o == null) continue;
    if (Array.isArray(o)) {
      out[key] = o.length > 0 ? o : (Array.isArray(b) ? b : []);
    } else if (typeof o === 'object' && !Array.isArray(o)) {
      out[key] = (typeof b === 'object' && b !== null && !Array.isArray(b)) ? _mergeDeep(b, o) : o;
    } else {
      out[key] = o;
    }
  }
  return out;
}

function _summarizeZodErrors(err: ZodError): string[] {
  return err.issues.map(issue => {
    const path = issue.path.join('.') || '(root)';
    return `${path}: ${issue.message}`;
  });
}
