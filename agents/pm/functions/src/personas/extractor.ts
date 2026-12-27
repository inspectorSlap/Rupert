import * as logger from 'firebase-functions/logger';
import { getGmailApi } from '../gmail/auth';
import type Anthropic from '@anthropic-ai/sdk';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { createHash } from 'crypto';
import {
  type PersonaDoc, type PersonaConfidence,
  personaIdFromEmail, savePersonaDoc, getPersonaDoc,
} from './schema';
import {
  EXTRACT_PERSONA_TOOL,
  buildPersonaSystemPrompt,
  buildPersonaUserMessage,
  type InboundSummaryEntry,
  type SentReplyEntry,
} from './extractor-prompts';

const CACHE_TTL_DAYS   = 30;
const MAX_INBOUND      = 50;
const MAX_SENT_REPLIES = 20;
const MODEL            = 'claude-haiku-5-5';

export async function extractPersona(
  recipientEmail: string,
  brandId:        string,
  db:             FirebaseFirestore.Firestore,
): Promise<PersonaDoc> {
  logger.info('persona-extractor: start', { recipientEmail, brandId });

  const existing = await getPersonaDoc(db, recipientEmail);
  if (existing?.lastUpdatedAt) {
    const ageMs = Date.now() - new Date(existing.lastUpdatedAt).getTime();
    const ageDays = Math.floor(ageMs / 86_400_000);
    if (ageDays < CACHE_TTL_DAYS) {
      logger.info('persona-extractor: cache hit', { recipientEmail, ageDays });
      return existing;
    }
  }

  const classSnap = await db.collection('classifications')
    .where('fromEmail', '==', recipientEmail)
    .limit(MAX_INBOUND)
    .get();

  logger.info('persona-extractor: classifications query', {
    recipientEmail,
    found: classSnap.size,
    empty: classSnap.empty,
  });

  const inboundSummary: InboundSummaryEntry[] = classSnap.docs.map(d => {
    const r = d.data();
    return {
      subject: r.subject ?? '(no subject)',
      action:  r.action  ?? 'skip',
      urgency: r.urgencyTier,
      date:    (r.emailDate ?? '').toString().slice(0, 10),
      snippet: r.snippet,
    };
  });

  const sentReplies = await fetchSentTo(recipientEmail, MAX_SENT_REPLIES);

  const totalMessages = inboundSummary.length + sentReplies.length;
  logger.info('persona-extractor: corpus assembled', {
    recipientEmail,
    inbound: inboundSummary.length,
    sent:    sentReplies.length,
  });

  if (totalMessages === 0) {
    logger.warn('persona-extractor: no data found — skipping', {
      recipientEmail,
      inbound: inboundSummary.length,
      sent:    sentReplies.length,
    });
    throw new Error(`no data found for ${recipientEmail}`);
  }

  const firstClassification = classSnap.docs[0]?.data();
  const recipientName = _nameFromFrom(firstClassification?.from ?? '') || recipientEmail.split('@')[0];

  logger.info('persona-extractor: running Haiku extraction', { recipientEmail, model: MODEL });
  const extracted = await runHaikuExtraction(recipientEmail, recipientName, inboundSummary, sentReplies);

  const confidence: PersonaConfidence =
    totalMessages >= 15 ? 'high'   :
    totalMessages >= 5  ? 'medium' : 'low';

  const nowIso = new Date().toISOString();
  const doc: PersonaDoc = {
    id:                  personaIdFromEmail(recipientEmail),
    recipientEmail,
    recipientName,
    brandId,
    formality:           extracted.formality,
    prefersStructure:    extracted.prefersStructure,
    responseExpectation: extracted.responseExpectation,
    detectedPatterns:    extracted.detectedPatterns,
    manualNotes:         existing?.manualNotes ?? '',
    extractedAt:         existing?.extractedAt ?? nowIso,
    lastUpdatedAt:       nowIso,
    sourceMessageCount:  totalMessages,
    confidence,
  };

  await savePersonaDoc(db, doc);
  logger.info('persona-extractor: saved', {
    id:         doc.id,
    confidence,
    sourceCount: totalMessages,
  });

  return doc;
}

async function fetchSentTo(toEmail: string, maxCount: number): Promise<SentReplyEntry[]> {
  const results: SentReplyEntry[] = [];

  try {
    const gmail = getGmailApi();
    const listRes = await gmail.users.messages.list({
      userId:     'me',
      q:          `to:${toEmail} in:sent`,
      maxResults: maxCount,
    });

    const messages = listRes.data.messages ?? [];
    if (messages.length === 0) return [];

    const fetched = await Promise.allSettled(
      messages.map(m => gmail.users.messages.get({
        userId:          'me',
        id:              m.id!,
        format:          'metadata',
        metadataHeaders: ['Subject', 'Date'],
      }))
    );

    for (const result of fetched) {
      if (result.status !== 'fulfilled') continue;
      const msg = result.value.data;
      if (!msg.id) continue;

      const headers  = msg.payload?.headers ?? [];
      const getH     = (n: string) => headers.find(h => h.name?.toLowerCase() === n.toLowerCase())?.value ?? '';
      const subject  = getH('Subject') || '(no subject)';
      const rawDate  = getH('Date');
      const date     = _normaliseDate(rawDate).slice(0, 10);
      const snippet  = msg.snippet ?? '';
      const wordCount = snippet.split(/\s+/).filter(Boolean).length;

      if (snippet.trim().length < 10) continue;

      results.push({ subject, date, wordCount, snippet });
    }
  } catch (err) {
    logger.warn('persona-extractor: fetchSentTo failed', { toEmail, err: String(err) });
  }

  return results;
}

async function runHaikuExtraction(
  recipientEmail: string,
  recipientName:  string,
  inbound:  InboundSummaryEntry[],
  sent:     SentReplyEntry[],
): Promise<{
  formality:           'formal' | 'semi-formal' | 'casual';
  prefersStructure:    boolean;
  responseExpectation: 'immediate' | 'same-day' | 'flexible';
  detectedPatterns:    string[];
}> {
  const system = buildPersonaSystemPrompt();
  const user   = buildPersonaUserMessage(recipientEmail, recipientName, inbound, sent);
  const response = await swarmLLM({
    intent:     'persona-extract',
    surfaceId:  'pm.persona-extractor-v1',
    system,
    user,
    model:      anthropicModelToCanonical(MODEL),
    maxTokens:  1024,
    tools:      [EXTRACT_PERSONA_TOOL] as unknown as Anthropic.Tool[],
    toolChoice: { type: 'tool', name: 'extract_persona' } as Anthropic.ToolChoice,
    substrate: {
      'classification_model_anthropic':   MODEL,
      'inbound_count':                    inbound.length,
      'sent_count':                       sent.length,
      'persona.corpus_inbound_count':     inbound.length,
      'persona.corpus_outbound_count':    sent.length,
      'prompt_versions.persona_extractor': createHash('sha1').update(system + user).digest('hex'),
    },
  });

  const toolUse = response.content.find(b => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    throw new Error('persona-extractor: Haiku did not call extract_persona tool');
  }

  if (response.stop_reason === 'max_tokens') {
    throw new Error(`persona-extractor: hit max_tokens (${response.usage.output_tokens})`);
  }

  logger.info('persona-extractor: Haiku extraction complete', {
    recipientEmail,
    inputTokens:  response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  });

  return toolUse.input as ReturnType<typeof runHaikuExtraction> extends Promise<infer T> ? T : never;
}

function _nameFromFrom(from: string): string {
  const match = from.match(/^([^<]+)</);
  return match ? match[1].trim() : '';
}

function _normaliseDate(raw: string): string {
  try { return new Date(raw).toISOString(); } catch { return new Date().toISOString(); }
}
