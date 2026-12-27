import { db, admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import { writeQualityFailure } from './schema';
import { getCorpusStats, BIGQUERY_READY_THRESHOLD } from '../hil/retriever';
import type { ClassificationRecord } from '../firestore/db';
import { op } from '../profile/settings';

const FN_LOOKBACK_DAYS = 7;

export async function scanClickupFn(): Promise<void> {
  const cutoff = admin.firestore.Timestamp.fromMillis(
    Date.now() - FN_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  );

  const alertsSnap = await db.collection('classifications')
    .where('action', 'in', ['monitor', 'alert'])
    .where('dryRun', '==', false)
    .where('timestamp', '>=', cutoff)
    .limit(100)
    .get();

  if (alertsSnap.empty) {
    logger.info('quality/clickup-fn: no alert classifications in lookback window');
    return;
  }

  logger.info(`quality/clickup-fn: evaluating ${alertsSnap.docs.length} alert(s)`);

  let written = 0;

  for (const doc of alertsSnap.docs) {
    const alert = { id: doc.id, ...doc.data() } as ClassificationRecord & { id: string };

    try {
      const corpusSnap = await db.collection('trainingCorpus')
        .where('threadId', '==', alert.threadId)
        .limit(1)
        .get();

      if (corpusSnap.empty) continue;

      const sentEntry = corpusSnap.docs[0].data();

      const existingSnap = await db.collection('qualityFailures')
        .where('type', '==', 'clickup-fn')
        .where('classificationId', '==', alert.id)
        .limit(1)
        .get();

      if (!existingSnap.empty) continue;

      const verdict = await _judgeAlertFn(alert, sentEntry.body ?? '');

      if (!verdict.isFalseNegative) {
        logger.debug('quality/clickup-fn: alert judged as legitimate', {
          classificationId: alert.id, reasoning: verdict.reasoning,
        });
        continue;
      }

      await writeQualityFailure({
        type:             'clickup-fn',
        severity:         'medium',
        threadId:         alert.threadId,
        messageId:        alert.messageId,
        subject:          alert.subject,
        brandId:          alert.brand,
        evidence:         `Alert classification on "${alert.subject}" — ${op.name} later sent an ` +
                          `outbound reply on the same thread (suggesting the email was actionable). ` +
                          `Judge reasoning: ${verdict.reasoning}`,
        classificationId: alert.id,
      });

      written++;
      logger.info('quality/clickup-fn: false-negative failure written', {
        classificationId: alert.id,
        subject:          alert.subject,
        reasoning:        verdict.reasoning,
      });

    } catch (err: any) {
      logger.warn('quality/clickup-fn: error evaluating alert', {
        classificationId: alert.id, err: err?.message,
      });
    }
  }

  logger.info(`quality/clickup-fn: wrote ${written} false-negative failure(s)`);
}

interface FnVerdict {
  isFalseNegative: boolean;
  reasoning:       string;
}

const JUDGE_MODEL = 'claude-haiku-5-5';

async function _judgeAlertFn(
  alert:    ClassificationRecord & { id: string },
  sentBody: string,
): Promise<FnVerdict> {
  const { swarmLLM, anthropicModelToCanonical } = await import('../platform/swarm-llm');

  const system = `You are a quality assessor for an AI email assistant called Rupert.

Rupert classified an email as an ALERT, meaning it decided it could not handle the email and flagged it for manual review. Later, the human (${op.name}) sent a reply on the same thread, which was captured as an untracked outbound email — meaning no ClickUp task was ever created.

Your job: determine if Rupert's ALERT was a **false negative** — i.e., the email was actually actionable and Rupert should have created a ClickUp task instead of alerting.

Answer with a JSON object:
{ "isFalseNegative": true or false, "reasoning": "1-2 sentence explanation" }

Return ONLY the JSON object. A false negative is when Rupert should have created a task or edited an existing task but chose to alert instead. If ${op.name}'s reply is social/FYI with no work required, it is NOT a false negative.`;

  const user = `ORIGINAL EMAIL SUBJECT: ${alert.subject}
FROM: ${alert.fromEmail}
RUPERT'S REASONING FOR ALERT: ${alert.reasoning}
RUPERT'S CONFIDENCE: ${alert.confidence}

${op.label}'S REPLY (what ${op.he} eventually sent):
${sentBody.slice(0, 600)}`;

  const res = await swarmLLM({
    intent:    'quality-judge',
    surfaceId: 'pm.quality-scan-v1',
    system,
    user,
    model:     anthropicModelToCanonical(JUDGE_MODEL),
    maxTokens: 256,
    substrate: {
      'classification_model_anthropic': JUDGE_MODEL,
      'quality_scan.kind':              'false-negative-detector',
      'alert_confidence':               String(alert.confidence ?? 'unknown'),
    },
  });

  const firstBlock = res.content[0];
  const text = firstBlock && firstBlock.type === 'text' && 'text' in firstBlock ? firstBlock.text.trim() : '';

  try {
    const cleaned = text.replace(/```json?\n?/g, '').replace(/```/g, '').trim();
    const parsed  = JSON.parse(cleaned);
    return {
      isFalseNegative: Boolean(parsed.isFalseNegative),
      reasoning:       String(parsed.reasoning ?? ''),
    };
  } catch {
    logger.warn('quality/clickup-fn: failed to parse judge response', { text: text.slice(0, 200) });
    return { isFalseNegative: false, reasoning: 'parse error' };
  }
}

const CORPUS_ALERTS_COLLECTION = 'corpusThresholdAlerts';

export async function scanCorpusThreshold(): Promise<void> {
  const { getClickUpListsMap } = await import('../firestore/db');
  const listsMap = await getClickUpListsMap();
  const brandIds = [...new Set(
    Object.values(listsMap).map(l => l.brandId).filter(Boolean)
  )];

  if (!brandIds.length) {
    logger.info('quality/corpus: no brands configured — skipping');
    return;
  }

  const stats = await getCorpusStats(brandIds);
  const readyBrands = stats.filter(s => s.bigQueryReady);

  if (!readyBrands.length) {
    logger.info('quality/corpus: no brands at BigQuery threshold yet', {
      counts: stats.map(s => `${s.brandId}:${s.totalPairs}`).join(', '),
    });
    return;
  }

  const alertDocs = await Promise.all(
    readyBrands.map(s => db.collection(CORPUS_ALERTS_COLLECTION).doc(s.brandId).get())
  );

  const unnotified = readyBrands.filter((_, i) => !alertDocs[i].exists);

  if (!unnotified.length) {
    logger.info('quality/corpus: all ready brands already notified');
    return;
  }

  const { sendProactiveChatMessage } = await import('../gchat/proactive');

  const lines = [
    `🧠 *HIL Corpus Update — BigQuery Threshold Reached*`,
    '',
    ...unnotified.map(s =>
      `• *${s.brandId}*: ${s.totalPairs} training pairs (${s.editedPairs} edited) — ready for semantic few-shot search`
    ),
    '',
    `The current few-shot retriever uses brand-filter + edit-ratio ranking. At ${BIGQUERY_READY_THRESHOLD}+ pairs per brand, BigQuery approximate nearest-neighbour search will surface more relevant examples by topic similarity.`,
    `When you're ready to upgrade, the retriever is in \`functions/src/hil/retriever.ts\`.`,
  ];

  await sendProactiveChatMessage(lines.join('\n'));

  await Promise.all(
    unnotified.map(s =>
      db.collection(CORPUS_ALERTS_COLLECTION).doc(s.brandId).set({
        brandId:     s.brandId,
        totalPairs:  s.totalPairs,
        editedPairs: s.editedPairs,
        notifiedAt:  admin.firestore.Timestamp.now(),
      })
    )
  );

  logger.info('quality/corpus: BigQuery-ready alert sent', {
    brands: unnotified.map(s => s.brandId),
  });
}
