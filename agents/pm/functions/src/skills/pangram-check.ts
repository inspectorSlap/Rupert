import * as logger from 'firebase-functions/logger';

export interface PangramWindow {
  segment:             string;
  classification:      string;
  confidence:          string;
  ai_assistance_score: number;
}

export interface PangramCheckResult {
  fraction_human:       number;
  fraction_ai_assisted: number;
  fraction_ai:          number;

  prediction: string;

  windows:    PangramWindow[];
  available:  boolean;
  error?:     string;
  model:      string;
  checked_at: string;
}

const PANGRAM_API_URL = 'https://text.api.pangram.com/v3';
const PANGRAM_MODEL   = 'pangram-3';

export async function pangramCheck(
  apiKey:  string,
  subject: string,
  body:    string,
): Promise<PangramCheckResult> {
  const checkedAt = new Date().toISOString();
  const text      = `Subject: ${subject}\n\n${body}`.trim();

  try {
    const res = await fetch(PANGRAM_API_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body:    JSON.stringify({ text }),
    });

    const statusCode = res.status;
    const json       = await res.json() as Record<string, unknown>;

    if (statusCode !== 200) {
      return _failOpen(checkedAt, `Pangram API error ${statusCode}: ${JSON.stringify(json).slice(0, 200)}`);
    }

    const rawWindows = (json.windows as Array<Record<string, unknown>>) ?? [];
    const windows: PangramWindow[] = rawWindows
      .filter(w => w && typeof w === 'object')
      .map(w => ({
        segment:             String(w.text       ?? w.segment       ?? ''),
        classification:      String(w.label      ?? w.classification ?? ''),
        confidence:          String(w.confidence ?? ''),
        ai_assistance_score: Number(w.ai_assistance_score ?? 0),
      }));

    return {
      fraction_human:       Number(json.fraction_human       ?? 0),
      fraction_ai_assisted: Number(json.fraction_ai_assisted ?? 0),
      fraction_ai:          Number(json.fraction_ai          ?? 0),
      prediction:           String(json.prediction ?? json.prediction_short ?? 'Unknown'),
      windows,
      available:  true,
      model:      PANGRAM_MODEL,
      checked_at: checkedAt,
    };
  } catch (err) {
    return _failOpen(checkedAt, `Pangram fetch failed: ${String(err)}`);
  }
}

function _failOpen(checkedAt: string, detail: string): PangramCheckResult {
  return {
    fraction_human: 0, fraction_ai_assisted: 0, fraction_ai: 0,
    prediction: 'Unavailable', windows: [], available: false,
    error: detail, model: PANGRAM_MODEL, checked_at: checkedAt,
  };
}

export async function scoreDraftAsync(
  docId:   string,
  subject: string,
  body:    string,
): Promise<void> {
  const apiKey = process.env.PANGRAM_API_KEY;
  if (!apiKey) {
    logger.warn('pangram: PANGRAM_API_KEY not set — skipping score', { docId });
    return;
  }

  try {
    const result = await pangramCheck(apiKey, subject, body);
    const { updateDraftPangramScore } = await import('../firestore/db');
    await updateDraftPangramScore(docId, {
      fraction_human:       result.fraction_human,
      fraction_ai_assisted: result.fraction_ai_assisted,
      fraction_ai:          result.fraction_ai,
      prediction:           result.prediction,
      available:            result.available,
      ...(result.error ? { error: result.error } : {}),
      checked_at: result.checked_at,
    });
    logger.info('pangram: draft scored', {
      docId,
      prediction:     result.prediction,
      fraction_human: result.fraction_human,
      available:      result.available,
    });
  } catch (err: any) {
    logger.warn('pangram: scoreDraftAsync failed', { docId, err: err?.message });
  }
}
