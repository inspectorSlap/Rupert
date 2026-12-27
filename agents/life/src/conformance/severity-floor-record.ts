import { db } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import type { ItemFloorVerdict } from './severity-routing-floor';

import { COL } from '../firestore/collections';

export async function recordSeverityFloor(params: {
  surfaceId:       string;
  itemId:          string;
  correlationId?:  string;
  severity:        string | undefined;
  verdict:         ItemFloorVerdict;
  clampedCritical: boolean;
}): Promise<void> {
  const w = params.verdict.worst;
  try {
    await db.collection(COL.conformanceFloor).add({
      surfaceId:       params.surfaceId,
      itemId:          params.itemId,
      correlationId:   params.correlationId ?? null,
      severity:        params.severity ?? null,
      fired:           params.verdict.fired,
      verdict:         params.verdict.verdict,
      reason:          w?.reason ?? null,
      floorPriority:   w?.floorPriority ?? null,
      floorChannels:   w?.floorChannels ?? null,
      insightCount:    params.verdict.results.length,
      violationCount:  params.verdict.results.filter(r => !r.ok).length,
      clampedCritical: params.clampedCritical,
      ts:              new Date().toISOString(),
    });
  } catch (e) {
    logger.warn('recordSeverityFloor failed', { err: (e as Error).message });
  }
}
