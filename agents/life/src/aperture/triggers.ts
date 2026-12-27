import * as logger from 'firebase-functions/logger';
import { onCall } from 'firebase-functions/v2/https';
import { jobFailed, scheduledJob } from '../platform/jobs';
import { defineSecret } from 'firebase-functions/params';
import { requireOperator } from '../platform/operator-auth';
import { renderContract } from './contract-renderer';
import { publishContract } from './contract-publisher';
import { publishStructuralInventory } from './structural-inventory';

// Declared only when contracts are published: Firebase asks for every declared secret, used or not.
const secrets = process.env.RUPERT_PUBLISH_CONTRACT === 'true' ? [defineSecret('APERTURE_TOKEN')] : [];

const REGION = 'us-central1';
const RUNTIME_OPTIONS = {
  region:         REGION,
  timeoutSeconds: 60,
  secrets,
};

async function _renderAndPublish(triggerLabel: string): Promise<void> {
  let publishFailure: string | undefined;
  try {
    const rendered = renderContract();
    const result   = await publishContract(rendered);
    if (result.remoteSync.attempted && !result.remoteSync.ok) publishFailure = `lens refused the contract: ${result.remoteSync.error}`;
    logger.info('aperture-swarm: contract publish finished', {
      triggerLabel,
      changed:     result.changed,
      version:     result.version,
      contentHash: result.contentHash.slice(0, 12),
      remoteOk:    result.remoteSync.ok,
    });
  } catch (err: any) {
    publishFailure = err?.message ?? String(err);
    logger.error('aperture-swarm: publish failed', { triggerLabel, err: publishFailure });
  }

  try {
    const inv = await publishStructuralInventory(triggerLabel);
    logger.info('aperture-swarm: structural inventory publish complete', {
      triggerLabel,
      changed:     inv.changed,
      entryCount:  inv.entryCount,
      capturedAt:  inv.capturedAt,
      contentHash: inv.contentHash.slice(0, 12),
      remoteOk:    inv.remote.ok,
      created:     inv.remote.created,
    });
  } catch (err: any) {
    jobFailed('structural inventory', err);
    logger.error('aperture-swarm: structural inventory publish failed', {
      triggerLabel, err: err?.message ?? String(err),
    });
  }

  if (publishFailure) throw new Error(`contract not published: ${publishFailure}`);
}

export const apertureSeedSwarmContract = process.env.RUPERT_PUBLISH_CONTRACT !== 'true' ? undefined : onCall(
  RUNTIME_OPTIONS,
  async (request) => {
    requireOperator(request.auth);
    await _renderAndPublish('manual-seed');
    return { ok: true };
  },
);

export const apertureRefreshSwarmContract = process.env.RUPERT_PUBLISH_CONTRACT !== 'true' ? undefined : scheduledJob(
  'apertureRefreshSwarmContract',
  {
    schedule:       '0 * * * *',  // top of every hour
    timeZone:       'Etc/UTC',
    region:         REGION,
    timeoutSeconds: 60,
    secrets,
  },
  async (_event) => {
    await _renderAndPublish('hourly-refresh');
  },
);
