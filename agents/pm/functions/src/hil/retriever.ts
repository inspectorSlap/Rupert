import { db } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import { fetchFewShotExamplesBQ } from './bigquery';
import { EDITED_MAX } from '../gmail/draft-outcome';
import { op } from '../profile/settings';

export interface FewShotExample {
  subject:       string;
  originalDraft: string;
  sentBody:      string;
  wasEdited:     boolean;
  editRatio:     number;
}

const MIN_CORPUS_SIZE = 2;

const FETCH_LIMIT = 60;

const MAX_BODY_CHARS = 350;

export async function fetchFewShotExamples(
  brandId:    string,
  queryText?: string,
  n = 3,
): Promise<FewShotExample[]> {
  if (!brandId) return [];

  if (queryText) {
    try {
      const bqResults = await fetchFewShotExamplesBQ(brandId, queryText, n);
      const usable = bqResults.filter(r => (r.editRatio ?? 0) <= EDITED_MAX);
      if (usable.length >= MIN_CORPUS_SIZE) {
        logger.debug('hil/retriever: using BigQuery semantic results', {
          brandId, count: usable.length,
        });
        return usable.map(r => ({
          subject:       r.subject,
          originalDraft: r.originalDraft,
          sentBody:      r.sentBody,
          wasEdited:     r.wasEdited,
          editRatio:     r.editRatio,
        }));
      }
    } catch {
    }
  }

  try {
    const snap = await db.collection('hilTrainingPairs')
      .where('brandId', '==', brandId)
      .limit(FETCH_LIMIT)
      .get();

    const all = snap.docs.filter(d => (d.get('editRatio') ?? 0) <= EDITED_MAX).map(d => d.data() as {
      subject:       string;
      originalDraft: string;
      sentBody:      string;
      wasEdited:     boolean;
      editRatio:     number;
      editWeight:    number;
    });

    if (all.length < MIN_CORPUS_SIZE) {
      logger.debug('hil/retriever: corpus too thin — skipping few-shot injection', {
        brandId, count: all.length,
      });
      return [];
    }

    const edited   = all.filter(p => p.wasEdited)
                        .sort((a, b) => b.editRatio - a.editRatio);
    const accepted = all.filter(p => !p.wasEdited);

    const ranked = [...edited, ...accepted].slice(0, n);

    logger.debug('hil/retriever: examples fetched', {
      brandId,
      total:    snap.size,
      edited:   edited.length,
      accepted: accepted.length,
      selected: ranked.length,
    });

    return ranked.map(p => ({
      subject:       p.subject ?? '',
      originalDraft: (p.originalDraft ?? '').slice(0, MAX_BODY_CHARS),
      sentBody:      (p.sentBody ?? '').slice(0, MAX_BODY_CHARS),
      wasEdited:     p.wasEdited,
      editRatio:     p.editRatio ?? 0,
    }));

  } catch (err: any) {
    logger.warn('hil/retriever: fetch failed', { brandId, err: err?.message });
    return [];
  }
}

export const BIGQUERY_READY_THRESHOLD = 50;

export interface BrandCorpusStat {
  brandId:       string;
  totalPairs:    number;
  editedPairs:   number;
  bigQueryReady: boolean;
}

export async function getCorpusStats(brandIds: string[]): Promise<BrandCorpusStat[]> {
  if (!brandIds.length) return [];

  const stats = await Promise.all(
    brandIds.map(async (brandId): Promise<BrandCorpusStat> => {
      try {
        const [totalSnap, editedSnap] = await Promise.all([
          db.collection('hilTrainingPairs').where('brandId', '==', brandId).count().get(),
          db.collection('hilTrainingPairs').where('brandId', '==', brandId).where('wasEdited', '==', true).count().get(),
        ]);
        const totalPairs  = totalSnap.data().count;
        const editedPairs = editedSnap.data().count;
        return { brandId, totalPairs, editedPairs, bigQueryReady: totalPairs >= BIGQUERY_READY_THRESHOLD };
      } catch {
        return { brandId, totalPairs: 0, editedPairs: 0, bigQueryReady: false };
      }
    })
  );

  return stats.sort((a, b) => b.totalPairs - a.totalPairs);
}

export function buildFewShotSection(examples: FewShotExample[]): string {
  if (!examples.length) return '';

  const rendered = examples.map((ex, i) => {
    const header = ex.wasEdited
      ? `Example ${i + 1} — ${op.name} edited (${Math.round(ex.editRatio * 100)}% changed):`
      : `Example ${i + 1} — ${op.name} sent as-is (Rupert got it right):`;

    if (ex.wasEdited) {
      return `${header}
Subject: ${ex.subject}
What Rupert drafted: ${ex.originalDraft}
What ${op.name} actually sent: ${ex.sentBody}`;
    } else {
      return `${header}
Subject: ${ex.subject}
Email: ${ex.sentBody}`;
    }
  }).join('\n\n');

  return `## Examples — ${op.name}'s actual sent emails to this client\nStudy these. ${op.name}'s sent emails are the ground truth for voice and tone.\n\n${rendered}`;
}
