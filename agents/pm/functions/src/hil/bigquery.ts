import { BigQuery } from '@google-cloud/bigquery';
import * as logger from 'firebase-functions/logger';
import { generateEmbedding, buildPairEmbedText } from './embeddings';
import { GCLOUD_PROJECT_ID } from '../config';
import type { HilTrainingPair } from './training';

const BQ_DATASET = 'rupert_hil';
const BQ_TABLE   = 'training_pairs';

const TABLE_SCHEMA = [
  { name: 'pair_id',        type: 'STRING',    mode: 'REQUIRED' },
  { name: 'thread_id',      type: 'STRING',    mode: 'NULLABLE' },
  { name: 'task_id',        type: 'STRING',    mode: 'NULLABLE' },
  { name: 'brand_id',       type: 'STRING',    mode: 'NULLABLE' },
  { name: 'subject',        type: 'STRING',    mode: 'NULLABLE' },
  { name: 'to_email',       type: 'STRING',    mode: 'NULLABLE' },
  { name: 'original_draft', type: 'STRING',    mode: 'NULLABLE' },
  { name: 'sent_body',      type: 'STRING',    mode: 'NULLABLE' },
  { name: 'was_edited',     type: 'BOOL',      mode: 'NULLABLE' },
  { name: 'edit_ratio',     type: 'FLOAT64',   mode: 'NULLABLE' },
  { name: 'edit_weight',    type: 'FLOAT64',   mode: 'NULLABLE' },
  { name: 'source',         type: 'STRING',    mode: 'NULLABLE' },
  { name: 'captured_at',    type: 'TIMESTAMP', mode: 'NULLABLE' },
  { name: 'embedding',      type: 'FLOAT64',   mode: 'REPEATED' },
];

let _bq: BigQuery | null = null;

function getBq(): BigQuery {
  if (!_bq) _bq = new BigQuery();
  return _bq;
}

export async function setupBigQueryDataset(): Promise<void> {
  const bq = getBq();

  const [datasets] = await bq.getDatasets();
  if (!datasets.some(d => d.id === BQ_DATASET)) {
    await bq.createDataset(BQ_DATASET, { location: 'US' });
    logger.info('bq: dataset created', { dataset: BQ_DATASET });
  } else {
    logger.info('bq: dataset already exists', { dataset: BQ_DATASET });
  }

  const dataset = bq.dataset(BQ_DATASET);
  const [tables] = await dataset.getTables();
  if (!tables.some(t => t.id === BQ_TABLE)) {
    await dataset.createTable(BQ_TABLE, {
      schema:       TABLE_SCHEMA,
      location:     'US',
      timePartitioning: {
        type:  'DAY',
        field: 'captured_at',
      },
    });
    logger.info('bq: table created', { table: BQ_TABLE });
  } else {
    logger.info('bq: table already exists', { table: BQ_TABLE });
  }

  const projectId = GCLOUD_PROJECT_ID;
  try {
    await bq.query({
      query: `
        CREATE VECTOR INDEX IF NOT EXISTS hil_embedding_idx
        ON \`${projectId}.${BQ_DATASET}.${BQ_TABLE}\`(embedding)
        OPTIONS (
          index_type = 'IVF',
          distance_type = 'COSINE',
          ivf_options = '{"num_lists": 10}'
        )
      `,
    });
    logger.info('bq: vector index created (or already exists)');
  } catch (err: any) {
    logger.warn('bq: vector index creation skipped', { err: err?.message });
  }
}

export async function writePairToBigQuery(
  pair:           Omit<HilTrainingPair, 'id'>,
  firestoreDocId: string,
): Promise<void> {
  try {
    const embedText = buildPairEmbedText(pair.subject, pair.sentBody);
    const embedding = await generateEmbedding(embedText, 'RETRIEVAL_DOCUMENT');

    const row = {
      pair_id:        firestoreDocId,
      thread_id:      pair.threadId    ?? null,
      task_id:        pair.taskId      ?? null,
      brand_id:       pair.brandId     ?? null,
      subject:        pair.subject     ?? null,
      to_email:       pair.toEmail     ?? null,
      original_draft: pair.originalDraft ?? null,
      sent_body:      pair.sentBody    ?? null,
      was_edited:     pair.wasEdited,
      edit_ratio:     pair.editRatio,
      edit_weight:    pair.editWeight,
      source:         pair.source      ?? null,
      captured_at:    pair.capturedAt  ? new Date(pair.capturedAt.toMillis()).toISOString() : null,
      embedding,
    };

    await getBq().dataset(BQ_DATASET).table(BQ_TABLE).insert([row]);

    logger.debug('bq: pair inserted', { firestoreDocId, brandId: pair.brandId });
  } catch (err: any) {
    logger.warn('bq: writePairToBigQuery failed', {
      firestoreDocId,
      err: err?.message ?? String(err),
    });
  }
}

export interface BqFewShotExample {
  subject:       string;
  originalDraft: string;
  sentBody:      string;
  wasEdited:     boolean;
  editRatio:     number;
  distance:      number;
}

export async function fetchFewShotExamplesBQ(
  brandId:   string,
  queryText: string,
  n = 3,
): Promise<BqFewShotExample[]> {
  try {
    const queryEmbedding = await generateEmbedding(queryText, 'RETRIEVAL_QUERY');
    const projectId      = GCLOUD_PROJECT_ID;

    const topK = n * 3;

    const [rows] = await getBq().query({
      query: `
        SELECT
          base.subject,
          base.original_draft AS originalDraft,
          base.sent_body      AS sentBody,
          base.was_edited     AS wasEdited,
          base.edit_ratio     AS editRatio,
          distance
        FROM VECTOR_SEARCH(
          (SELECT * FROM \`${projectId}.${BQ_DATASET}.${BQ_TABLE}\`
           WHERE brand_id = @brandId),
          'embedding',
          (SELECT @embedding AS embedding),
          top_k         => ${topK},
          distance_type => 'COSINE'
        )
        ORDER BY distance ASC
        LIMIT ${n}
      `,
      params: {
        brandId,
        embedding: queryEmbedding,
      },
      types: {
        embedding: ['FLOAT64'],
      },
    });

    return (rows as any[]).map(r => ({
      subject:       r.subject       ?? '',
      originalDraft: r.originalDraft ?? '',
      sentBody:      r.sentBody      ?? '',
      wasEdited:     Boolean(r.wasEdited),
      editRatio:     Number(r.editRatio ?? 0),
      distance:      Number(r.distance  ?? 1),
    }));

  } catch (err: any) {
    logger.warn('bq: fetchFewShotExamplesBQ failed', { brandId, err: err?.message });
    return [];
  }
}
