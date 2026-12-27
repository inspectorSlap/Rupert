import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { RenderedContract } from './contract-renderer';

import { COL } from '../firestore/collections';
const DEFAULT_ID = 'rupert-swarm';

export interface PublishResult {
  changed:        boolean;
  version:        number;
  contractId:     string;
  contentHash:    string;
  remoteSync: {
    attempted:  boolean;
    ok?:        boolean;
    statusCode?: number;
    error?:     string;
  };
}

export async function publishContract(rendered: RenderedContract): Promise<PublishResult> {
  const contractId = process.env['APERTURE_CONTRACT_ID']?.trim() || DEFAULT_ID;
  const agentIdFromContract = rendered.contract['agentId'] as string | undefined;

  if (agentIdFromContract && agentIdFromContract !== contractId) {
    logger.warn('aperture-publisher: contractId mismatch with template agentId', {
      contractId, agentIdFromContract,
    });
  }

  const docRef = db.collection(COL.apertureContracts).doc(contractId);
  const snap   = await docRef.get();
  const latest = snap.exists ? snap.data() : null;

  if (latest && latest['contentHash'] === rendered.contentHash) {
    const remoteSync = await _postContractToAperture(rendered.contract);
    logger.info('aperture-publisher: re-POSTed unchanged contract', {
      contractId,
      version:    latest['version'] ?? 0,
      remoteOk:   remoteSync.ok,
    });
    return {
      changed:     false,
      version:     latest['version'] ?? 0,
      contractId,
      contentHash: rendered.contentHash,
      remoteSync,
    };
  }

  const nextVersion = ((latest?.['version'] ?? 0) as number) + 1;

  await docRef.set({
    contractId,
    version:        nextVersion,
    contentHash:    rendered.contentHash,
    contract:       rendered.contract,
    templatePath:   rendered.templatePath,
    registeredAt:   admin.firestore.Timestamp.now(),
    updatedAt:      admin.firestore.Timestamp.now(),
  }, { merge: false });

  logger.info('aperture-publisher: new version written to Firestore', {
    contractId,
    version:     nextVersion,
    contentHash: rendered.contentHash.slice(0, 12),
  });

  const remoteSync = await _postContractToAperture(rendered.contract);

  return {
    changed:     true,
    version:     nextVersion,
    contractId,
    contentHash: rendered.contentHash,
    remoteSync,
  };
}

async function _postContractToAperture(
  contract: Record<string, unknown>,
): Promise<PublishResult['remoteSync']> {
  const endpoint = process.env['APERTURE_ENDPOINT']?.trim();
  if (!endpoint) throw Error('APERTURE_ENDPOINT is required for publishing');
  const token    = process.env['APERTURE_TOKEN']?.trim();
  const runMode  = process.env['APERTURE_RUN_MODE']?.trim() || 'production';

  if (!token) {
    logger.warn('aperture-publisher: APERTURE_TOKEN unset — skipping remote sync');
    return { attempted: false };
  }

  const url = `${endpoint.replace(/\/$/, '')}/aperture/contract`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type':         'application/json',
        'Authorization':        `Bearer ${token}`,
        'x-aperture-run-mode':  runMode,
      },
      body: JSON.stringify(contract),
    });

    const bodyText = await res.text().catch(() => '<no body>');

    if (!res.ok) {
      logger.error('aperture-publisher: remote /aperture/contract POST failed', {
        statusCode: res.status,
        body:       bodyText.slice(0, 600),
        url,
      });
      return { attempted: true, ok: false, statusCode: res.status, error: bodyText.slice(0, 200) };
    }

    logger.info('aperture-publisher: /aperture/contract POST ok', {
      statusCode: res.status,
      body:       bodyText.slice(0, 200),
    });
    return { attempted: true, ok: true, statusCode: res.status };
  } catch (err: any) {
    logger.error('aperture-publisher: remote POST threw', {
      err: err?.message ?? String(err),
      url,
    });
    return { attempted: true, ok: false, error: err?.message ?? String(err) };
  }
}
