import { settings as installation } from '../profile/settings';
import { admin } from '../firestore/admin';
import { localDate } from '../utils/date';

const REPORTS_BUCKET = installation.reportsBucket;

const SIGNED_URL_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 1000;

export async function saveReport(html: string, title: string): Promise<string> {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  const date = localDate(Date.now());
  const filename = `${date}-${slug}-${Date.now()}.html`;

  const file = admin.storage().bucket(REPORTS_BUCKET).file(filename);

  await file.save(Buffer.from(html, 'utf-8'), {
    contentType: 'text/html; charset=utf-8',
    metadata: {
      cacheControl: 'public, max-age=2592000',
      metadata: {
        'x-robots-tag': 'noindex, nofollow, noarchive',
      },
    },
  });

  const [signedUrl] = await file.getSignedUrl({
    version: 'v4',
    action:  'read',
    expires: Date.now() + SIGNED_URL_EXPIRY_MS,
  });

  return signedUrl;
}
