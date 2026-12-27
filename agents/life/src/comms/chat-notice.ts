import { createHash } from 'crypto';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';

export const NOTICE_MAX = 1200;

export const noticeId = (key: string): string => `n-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;

export async function postChatNotice(key: string, text: string, now = new Date()): Promise<boolean> {
  const ref = db.collection(COL.chatNotices).doc(noticeId(key));
  try {
    await ref.create({ text: text.slice(0, NOTICE_MAX), at: now.toISOString(), key: key.slice(0, 300) });
    return true;
  } catch (e: any) {
    if (e?.code === 6 || /already exists/i.test(String(e?.message))) return false;
    throw e;
  }
}
