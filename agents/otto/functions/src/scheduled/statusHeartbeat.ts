import { scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { PERIOD_MIN, emitOttoStatus, liveEmitDeps } from '../exchange/status';
import { hasExchange } from '../exchange/url';

/**
 * Every 15 minutes: Otto's AGENT_STATUS_SUMMARY to the Swarm Exchange, which routes it to Life
 * (exchange/status.ts). A failed post is logged; Life's silence alarm is what notices a stopped reporter.
 */
export const ottoStatusHeartbeat = hasExchange ? scheduledJob(
  'ottoStatusHeartbeat',
  { schedule: `every ${PERIOD_MIN} minutes`, region: REGION, timeoutSeconds: 120, secrets: [SECRETS.swarmExchange, SECRETS.lens] },
  async () => {
    try {
      await emitOttoStatus(liveEmitDeps(getDb()));
    } catch (err) {
      logger.error('otto-status: emit failed', err instanceof Error ? err.message : String(err));
    }
  },
) : undefined;
