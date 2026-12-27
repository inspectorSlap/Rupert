import { admin } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import type { ParsedEmail } from '../gmail/reader';
import type { EmailDraftDoc } from '../firestore/db';
import { writeQualityFailure } from '../quality/schema';
import { writePairToBigQuery } from './bigquery';
import { op } from '../profile/settings';

export type HilSource = `${string}-edited` | `${string}-accepted`;

export interface HilTrainingPair {
  id?:          string;

  threadId:     string;
  taskId:       string;
  draftDocId:   string;
  draftId:      string;

  originalDraft: string;
  sentBody:      string;

  subject:       string;
  toEmail:       string;
  brandId?:      string;

  wasEdited:     boolean;
  editRatio:     number;
  editWeight:    number;

  source:        HilSource;

  capturedAt:    admin.firestore.Timestamp;
  sentAt:        string;
}

const EDIT_THRESHOLD = 0.10;

const EDIT_WEIGHT_EDITED   = 3.0;
const EDIT_WEIGHT_ACCEPTED = 1.0;

const HIL_COLLECTION = 'hilTrainingPairs';

export async function captureHilSignal(
  draft:      EmailDraftDoc & { id: string },
  sentEmail:  ParsedEmail,
  opts:       { emitQualitySignal?: boolean } = {},
): Promise<void> {
  const { emitQualitySignal = true } = opts;
  if (!draft.body) {
    logger.debug('hil: skipping — draft has no stored body', { draftId: draft.draftId });
    return;
  }

  const sentBody = sentEmail.body ?? '';
  if (!sentBody) {
    logger.debug('hil: skipping — sent email has no body', { messageId: sentEmail.messageId });
    return;
  }

  const { editRatio } = computeEditMetrics(draft.body, sentBody);
  const wasEdited     = editRatio > EDIT_THRESHOLD;
  const editWeight    = wasEdited ? EDIT_WEIGHT_EDITED : EDIT_WEIGHT_ACCEPTED;
  const source: HilSource = wasEdited ? `${op.slug}-edited` : `${op.slug}-accepted`;

  const pair: Omit<HilTrainingPair, 'id'> = {
    threadId:      sentEmail.threadId,
    taskId:        draft.taskId,
    draftDocId:    draft.id,
    draftId:       draft.draftId,
    originalDraft: draft.body,
    sentBody,
    subject:       sentEmail.subject,
    toEmail:       draft.toEmail,
    brandId:       draft.brandId ?? draft.facets?.brandId ?? 'unknown',
    wasEdited,
    editRatio:     Math.round(editRatio * 1000) / 1000,
    editWeight,
    source,
    capturedAt:    admin.firestore.Timestamp.now(),
    sentAt:        sentEmail.date ?? new Date().toISOString(),
  };

  const hilRef = await admin.firestore().collection(HIL_COLLECTION).add(pair);

  writePairToBigQuery(pair, hilRef.id).catch(err =>
    logger.warn('bq: pair write failed', { hilDocId: hilRef.id, err: err?.message })
  );

  logger.info('hil: training pair captured', {
    threadId:   sentEmail.threadId,
    taskId:     draft.taskId,
    wasEdited,
    editRatio:  pair.editRatio,
    editWeight,
    source,
    subject:    sentEmail.subject,
  });

  if (emitQualitySignal && editRatio > 0.30) {
    writeQualityFailure({
      type:       'draft-heavy-edit',
      severity:   editRatio > 0.60 ? 'high' : 'medium',
      threadId:   sentEmail.threadId,
      messageId:  sentEmail.messageId,
      taskId:     draft.taskId,
      subject:    sentEmail.subject,
      brandId:    pair.brandId,
      evidence:   `${op.name} edited the draft by ${Math.round(editRatio * 100)}% ` +
                  `(threshold: 30%). editRatio=${pair.editRatio}, ` +
                  `subject="${sentEmail.subject}"`,
      hilPairId:  hilRef.id,
    }).catch(err =>
      logger.warn('hil: failed to write draft-heavy-edit quality failure', {
        messageId: sentEmail.messageId, err: err?.message,
      })
    );
  }
}

interface EditMetrics {
  wasEdited:  boolean;
  editRatio:  number;
}

export function computeEditMetrics(original: string, sent: string): EditMetrics {
  const a = normaliseBody(original);
  const b = normaliseBody(sent);

  if (a === b) return { wasEdited: false, editRatio: 0 };

  const distance = levenshtein(a, b);
  const maxLen   = Math.max(a.length, b.length);
  const editRatio = maxLen === 0 ? 0 : distance / maxLen;

  return { wasEdited: editRatio > EDIT_THRESHOLD, editRatio };
}

function normaliseBody(raw: string): string {
  return raw
    .replace(/^On .+wrote:[\s\S]*/im, '')
    .replace(/^>.*$/gm, '')
    .replace(/\n--\s*\n[\s\S]*/m, '')
    .replace(/\n(Best|Thanks|Cheers|Regards|Talk soon)[,.]?\s*\n[\w\s]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const MAX_COMPARE_CHARS = 2000;

function levenshtein(a: string, b: string): number {
  const s = a.slice(0, MAX_COMPARE_CHARS);
  const t = b.slice(0, MAX_COMPARE_CHARS);
  const m = s.length;
  const n = t.length;

  if (m === 0) return n;
  if (n === 0) return m;

  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array(n + 1).fill(0);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j]     + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
    }
    [prev, curr] = [curr, prev];
  }

  return prev[n];
}
