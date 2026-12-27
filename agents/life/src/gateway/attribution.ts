import * as logger from 'firebase-functions/logger';
import { db }        from '../firestore/admin';

import { COL } from '../firestore/collections';
export interface LLMCallRecord {
  correlationId:  string;
  requestedBy:    string;
  intent:         string;
  model:          string;
  effort:         string;
  tokensUsed:     { input: number; output: number; cacheRead: number; cacheWrite: number };
  estimatedCost:  number;
  skillsUsed:     string[];
  durationMs:     number;
  ok:             boolean;
  keyUsed?:       string;
  error?:         string;
}

export async function logCall(record: LLMCallRecord): Promise<void> {
  try {
    await db.collection(COL.llmCalls).add({
      ...record,
      timestamp: new Date(),
    });
  } catch (err) {
    logger.warn('attribution.logCall failed (non-fatal):', err);
  }
}

export async function logFailure(data: {
  agentId:     string;
  failureType: string;
  correlationId?: string;
  context?:    any;
  error?:      string;
  model?:      string;
  tags?:       string[];
}): Promise<void> {
  try {
    await db.collection(COL.agentFailures).add({
      ...data,
      timestamp: new Date(),
    });
  } catch (err) {
    logger.warn('attribution.logFailure failed (non-fatal):', err);
  }
}
