import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import type { SchoolMailMessage } from '../signals/value';
import { searchPersonalMailIds, getPersonalMail } from '../gmail/personal-mail';
import { getSchoolMailSettings, senderQuery, senderAllowed } from '../otto/school-mail-settings';
import { flush } from '../platform/flush-context';

const WINDOW_DAYS = 30;
const MAX_MESSAGES = 30;

export async function syncSchoolMail(): Promise<{ fetched: number; published: number } | null> {
  const settings = await getSchoolMailSettings();
  const q = senderQuery(settings.senders, WINDOW_DAYS);
  if (!settings.enabled || !q) return null;
  if (flush.suppress('syncSchoolMail', { q })) return null;

  const ids = await searchPersonalMailIds(q, MAX_MESSAGES);
  let fetched = 0;
  for (const id of ids) {
    const ref = db.collection(RAW.schoolMail).doc(id);
    if ((await ref.get()).exists) continue;
    const m = await getPersonalMail(id);
    if (!senderAllowed(m.fromAddr, settings.senders)) continue;
    await ref.set({ ...m, receivedAt: admin.firestore.Timestamp.now() });
    fetched += 1;
  }

  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
  const snap = await db.collection(RAW.schoolMail).where('sentAt', '>=', since).orderBy('sentAt', 'desc').limit(MAX_MESSAGES).get();
  const messages: SchoolMailMessage[] = snap.docs
    .map(d => d.data() as SchoolMailMessage)
    .filter(m => senderAllowed(m.fromAddr, settings.senders))
    .map(m => ({ id: m.id, from: m.from, fromAddr: m.fromAddr, subject: m.subject, sentAt: m.sentAt, text: m.text,
      ...(m.attachments ? { attachments: m.attachments } : {}) }));

  await publishSignalOutput('school-mail', 'current', { messages, senders: settings.senders, syncedAt: new Date().toISOString() }, {
    from: messages.map(m => `${RAW.schoolMail}/${m.id}`), sources: ['gmail-personal'],
  });
  logger.info('school-mail: synced', { fetched, published: messages.length });
  return { fetched, published: messages.length };
}
