import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { sendPushToToken } from './push';

import { COL } from '../firestore/collections';
async function getDeviceToken(): Promise<string | null> {
  try {
    const doc = await db.collection(COL.devices).doc('primary').get();
    if (!doc.exists) {
      logger.warn('notify: no device registered at devices/primary');
      return null;
    }
    const token = doc.data()?.fcmToken as string | undefined;
    if (!token) {
      logger.warn('notify: devices/primary exists but fcmToken is missing');
      return null;
    }
    return token;
  } catch (err) {
    logger.error('notify: failed to read FCM token from Firestore', { err });
    return null;
  }
}

export async function sendSms(message: string): Promise<void> {
  const token = await getDeviceToken();
  if (!token) return;
  await sendPushToToken(token, 'Rupert', message);
}

export async function sendSmsToNumber(_to: string, message: string): Promise<void> {

  await sendSms(message);
}
