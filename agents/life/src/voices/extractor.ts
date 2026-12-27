import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { createHash, randomUUID } from 'crypto';
import { getGmailApi } from '../gmail/auth';
import { lensCall } from '../platform/lens-call';
import {
  type VoiceId, type VoiceDoc,
  type VoiceVocabulary, type VoiceStructure, type VoiceLenses, type VoiceMarkers,
  type VoiceSyntacticQuirk,
  saveVoiceDoc,
} from './schema';
import { publishVoice } from './publisher';
import {
  EXTRACT_VOICE_TOOL,
  VoiceExtractionZodSchema,
  VOICE_EXTRACTION_SKELETON,
  buildExtractionSystemPrompt,
  buildExtractionUserMessage,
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

const VOICE_DISPLAY: Record<VoiceId, { display_name: string; description: string }> = {
  [settings.personalVoiceId]: {
    display_name: `${settings.fullName} — Personal`,
    description:  settings.personalVoiceDescription,
  },
  [settings.professionalVoiceId]: {
    display_name: `${settings.fullName} — Professional`,
    description:  settings.professionalVoiceDescription,
  },
};

export async function extractVoice(voiceId: VoiceId, db: FirebaseFirestore.Firestore): Promise<VoiceDoc> {
  logger.info('voice-extractor: starting bootstrap', { voiceId });

  if (voiceId === settings.personalVoiceId) {

    throw new Error(`voice-extractor: ${settings.personalVoiceId} not yet configured — add gmail.readonly scope to personal OAuth`);
  }

  logger.info('voice-extractor: fetching sent message list', { voiceId });
  const messageIds = await fetchSentMessageIds(1000);
  logger.info('voice-extractor: message IDs fetched', { count: messageIds.length });

  const metadata = await fetchMessageMetadata(messageIds);
  const filtered = filterOutbound(metadata);
  logger.info('voice-extractor: after filtering', { total: metadata.length, filtered: filtered.length });

  const sampleIds = stratifiedSample(filtered, 50);

  logger.info('voice-extractor: fetching full bodies for sample', { count: sampleIds.length });
  const corpus = await fetchMessageBodies(sampleIds);

  logger.info('voice-extractor: running LLM extraction', { voiceId, sampleSize: corpus.length });
  const extracted = await runLlmExtraction(voiceId, corpus);

  const now = new Date().toISOString();
  const doc: VoiceDoc = {
    id:           voiceId,
    display_name: VOICE_DISPLAY[voiceId].display_name,
    description:  VOICE_DISPLAY[voiceId].description,
    status:       'draft',
    version:      1,
    tone:         extracted.tone,
    posture:      extracted.posture,
    vocabulary:       extracted.vocabulary as VoiceVocabulary,
    structure:        extracted.structure as VoiceStructure,
    lenses:           extracted.lenses as VoiceLenses,
    markers:          extracted.markers as VoiceMarkers,
    syntactic_quirks: (extracted.syntactic_quirks ?? []) as VoiceSyntacticQuirk[],
    source_corpus_size:    corpus.length,
    extracted_at:          now,
    last_modified_at:      now,
    last_modified_by:      'extractor',
    modification_history:  [{
      timestamp:   now,
      modified_by: 'extractor',
      summary:     `Bootstrap extraction from ${corpus.length} sent messages`,
    }],
  };

  await saveVoiceDoc(db, doc);
  logger.info('voice-extractor: saved to Firestore', { voiceId });

  const gcsUri = await publishVoice(doc);
  logger.info('voice-extractor: published to skills bucket', { voiceId, gcsUri });

  const published: VoiceDoc = { ...doc, skills_bucket_path: gcsUri, last_published_at: now };
  await saveVoiceDoc(db, published);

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
        metadataHeaders: ['Subject', 'Date', 'To', 'From'],
      }))
    );

    for (const result of fetched) {
      if (result.status !== 'fulfilled') continue;
      const msg = result.value.data;
      if (!msg.id) continue;

      const headers = msg.payload?.headers ?? [];
      const get = (name: string) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';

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
  try {
    return new Date(raw).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function filterOutbound(messages: MessageMeta[]): MessageMeta[] {
  return messages.filter(m => {
    const sub = m.subject.toLowerCase();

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

  const now    = Date.now();
  const mo3    = now - 90  * 24 * 3600 * 1000;
  const mo12   = now - 365 * 24 * 3600 * 1000;

  const recent    = messages.filter(m => new Date(m.sentAt).getTime() > mo3);
  const midRange  = messages.filter(m => { const t = new Date(m.sentAt).getTime(); return t <= mo3 && t > mo12; });
  const older     = messages.filter(m => new Date(m.sentAt).getTime() <= mo12);

  const perBucket = Math.ceil(targetCount / 3);

  function pickRandom(arr: MessageMeta[], n: number): MessageMeta[] {
    const shuffled = [...arr].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, n);
  }

  const sampled = [
    ...pickRandom(recent,   Math.min(perBucket, recent.length)),
    ...pickRandom(midRange, Math.min(perBucket, midRange.length)),
    ...pickRandom(older,    Math.min(perBucket, older.length)),
  ];

  if (sampled.length < targetCount) {
    const sampledIds = new Set(sampled.map(m => m.messageId));
    const remaining  = messages.filter(m => !sampledIds.has(m.messageId));
    sampled.push(...pickRandom(remaining, targetCount - sampled.length));
  }

  return sampled.slice(0, targetCount).map(m => m.messageId);
}

async function fetchMessageBodies(ids: string[]): Promise<CorpusMessage[]> {
  const gmail = getGmailApi();
  const BATCH = 10;
  const results: CorpusMessage[] = [];

  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(id => gmail.users.messages.get({ userId: 'me', id, format: 'full' }))
    );

    for (const result of fetched) {
      if (result.status !== 'fulfilled') continue;
      const msg = result.value.data;
      if (!msg.id || !msg.payload) continue;

      const headers = msg.payload.headers ?? [];
      const get = (name: string) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';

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

async function runLlmExtraction(voiceId: VoiceId, corpus: CorpusMessage[]): Promise<Record<string, any>> {
  const systemPrompt = buildExtractionSystemPrompt(voiceId);
  const userMsg      = buildExtractionUserMessage(corpus);
  const promptHash   = createHash('sha1').update(systemPrompt).digest('hex');

  const firstResult = await _callVoiceExtractor(
    voiceId, corpus.length, promptHash,
    systemPrompt, userMsg,
    `voice-${voiceId}-${randomUUID().slice(0, 8)}`,
    'first',
  );

  const validated = VoiceExtractionZodSchema.safeParse(firstResult);
  if (validated.success) {
    logger.info('voice-extractor: first attempt validated', { voiceId });
    return validated.data as Record<string, any>;
  }

  const missingPaths = _summarizeZodErrors(validated.error);
  logger.warn('voice-extractor: first attempt incomplete, retrying', { voiceId, missingPaths });

  const retryUserMsg = `Your previous extract_voice call returned an INCOMPLETE or MALFORMED result. The following fields are missing, wrong-type, or empty:

${missingPaths.map(p => `  - ${p}`).join('\n')}

**Most common failure mode: returning a NARRATIVE STRING where the schema expects a NESTED OBJECT.** For example, \`vocabulary\` must be an object with \`preferred_terms\` (array), \`avoided_terms\` (array), \`register\` (string). It is NOT a paragraph describing the vocabulary.

Your previous output (for context, may include type errors):
${JSON.stringify(firstResult, null, 2)}

Re-run the extract_voice tool. Every field must match this exact shape (use real corpus-grounded values in place of the …placeholders):

\`\`\`json
${VOICE_EXTRACTION_SKELETON}
\`\`\`

Use your previous \`tone\` and \`posture\` prose (which were correct) verbatim if they were populated; fill in every OTHER field as its declared object/array type. Do not leave any array empty or any nested object as a string.`;

  const retryResult = await _callVoiceExtractor(
    voiceId, corpus.length, promptHash,
    systemPrompt, retryUserMsg,
    `voice-${voiceId}-${randomUUID().slice(0, 8)}-retry`,
    'retry',
  );

  const merged = _mergeDeep(firstResult, retryResult);

  const revalidated = VoiceExtractionZodSchema.safeParse(merged);
  if (revalidated.success) {
    logger.info('voice-extractor: retry-merged validated', { voiceId });
    return revalidated.data as Record<string, any>;
  }

  const stillMissing = _summarizeZodErrors(revalidated.error);
  logger.error('voice-extractor: retry still incomplete', { voiceId, stillMissing });
  throw new Error(
    `voice-extractor: LLM returned incomplete tool_use even after retry. Missing/invalid: ${stillMissing.slice(0, 5).join(', ')}${stillMissing.length > 5 ? ` (+${stillMissing.length - 5} more)` : ''}`,
  );
}

async function _callVoiceExtractor(
  voiceId:       VoiceId,
  corpusSize:    number,
  promptHash:    string,
  systemPrompt:  string,
  userMsg:       string,
  correlationId: string,
  attempt:       'first' | 'retry',
): Promise<Record<string, any>> {
  const lensResult = await lensCall('life.voice-extraction-v1', {
    intent:        'life-voice-extraction',
    system:        systemPrompt,
    user:          userMsg,
    tools:         [EXTRACT_VOICE_TOOL],
    toolChoice:    { type: 'tool', name: 'extract_voice' },
    model:         'claude-sonnet-5-5',
    maxTokens:     8192,
    correlationId,
    substrate: {
      'prompt_versions.voice_extraction': promptHash,
      'voice.corpus_size':                corpusSize,
      'voice.corpus_window_days':         30,
      'voice.id':                         String(voiceId),
      'voice.extraction_attempt':         attempt,
      'swarm.trigger_kind':               'manual',
    },
  });
  const response = {
    content:     lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage:       lensResult.usage,
  };

  const toolUse = response.content.find((b: any) => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    throw new Error(`voice-extractor: LLM did not call extract_voice tool on ${attempt} attempt`);
  }

  logger.info('voice-extractor: LLM extraction complete', {
    voiceId,
    stopReason:   response.stop_reason,
    inputTokens:  response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  });

  if (response.stop_reason === 'max_tokens') {
    throw new Error(`voice-extractor: LLM hit max_tokens limit (${response.usage.output_tokens} tokens) — increase max_tokens`);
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
