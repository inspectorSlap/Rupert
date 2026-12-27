import { randomUUID } from 'node:crypto';
import { getFunctions } from 'firebase-admin/functions';
import { admin } from '../firestore/admin';
import { settings } from '../profile/settings';

export const PM_TTL = 7 * 86400_000;
const prefix = 'pm-reports/';
function reports() {
  const name = process.env.PM_REPORTS_BUCKET;
  if (
    !name ||
    name === settings.reportsBucket
  )
    throw Error('Configure a separate private temporary report bucket');
  return admin.storage().bucket(name);
}

export async function deleteExpiredReport(name: string, now = Date.now(), bucket = reports()) {
  const match = /^pm-reports\/(\d{13})-[a-f0-9-]{36}\.html$/.exec(name);
  if (!match || Number(match[1]) > now) return;
  await bucket.file(name).delete({ ignoreNotFound: true });
}

export async function savePmReport(
  html: string,
  now = Date.now(),
  bucket = reports(),
  enqueue = async (name: string, expires: number) => {
    await getFunctions()
      .taskQueue('expirePmReport')
      .enqueue({ name }, { scheduleTime: new Date(expires) });
  },
) {
  const [meta] = await bucket.getMetadata();
  if (
    meta.versioning?.enabled ||
    meta.retentionPolicy ||
    meta.defaultEventBasedHold ||
    Number(meta.softDeletePolicy?.retentionDurationSeconds ?? 0) !== 0 ||
    meta.iamConfiguration?.publicAccessPrevention !== 'enforced' ||
    !meta.iamConfiguration.uniformBucketLevelAccess?.enabled
  )
    throw Error('Temporary report bucket policy refused');
  const expires = Math.floor(now / 1000) * 1000 + PM_TTL;
  const name = prefix + expires + '-' + randomUUID() + '.html';
  const file = bucket.file(name);
  // Schedule cleanup first. Only opaque object names enter the queue.
  await enqueue(name, expires);
  await file.save(Buffer.from(html), {
    resumable: false,
    preconditionOpts: { ifGenerationMatch: 0 },
    metadata: {
      contentType: 'text/html; charset=utf-8',
      cacheControl: 'private, no-store, max-age=0',
      metadata: { transient: 'true', source: 'rupert-pm', expiresAt: new Date(expires).toISOString() },
    },
  });
  const [link] = await file.getSignedUrl({ version: 'v4', action: 'read', expires });
  return link;
}
