import * as logger from 'firebase-functions/logger';
import { flush } from '../platform/flush-context';
import { admin, db } from '../firestore/admin';

import { COL } from '../firestore/collections';

async function messagingSend(message: any, meta?: Record<string, string>): Promise<string> {
  if (process.env.PUSH_SINK) {
    try {
      await db.collection(COL._capturedPush).add({
        ...(meta ?? {}),
        message,
        capturedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch { /* best-effort capture — never throw from the sink */ }
    logger.info('push: CAPTURED (PUSH_SINK) — not sent to FCM', meta ?? {});
    return 'captured';
  }
  const messaging = admin.messaging();
  return messaging.send(message);
}

export async function sendDataMessageToDevice(token: string, data: Record<string, string>): Promise<void> {
  try {
    await messagingSend({
      token,
      data,
      android: { priority: 'high' },
    });
    logger.info('push: data message sent', { data });
  } catch (err) {
    logger.warn('push: failed to send data message', { err });
  }
}

export function plainText(s: string): string {
  return String(s ?? '')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*•]\s+/gm, '• ');
}

export async function sendPushNotification(title: string, body: string): Promise<void> {
  title = plainText(title); body = plainText(body);
  if (flush.suppress('sendPushNotification', { title, body })) return;
  try {
    await messagingSend({
      topic: 'rupert-life-alerts',
      data: { title, body },
      android: { priority: 'high' },
    });
  } catch (err) {
    logger.warn('push: failed to send topic notification', { title, err });
  }
}

export async function sendPushToToken(token: string, title: string, body: string): Promise<void> {
  title = plainText(title); body = plainText(body);
  if (flush.suppress('sendPushToToken', { title, body })) return;
  try {
    await messagingSend({
      token,
      data: { title, body },
      android: { priority: 'high' },
    });
    logger.info('push: sent to token', { title });
  } catch (err) {
    logger.warn('push: failed to send token notification', { title, err });
  }
}

const FCM_TEXT_BYTES = 3_600;

export function shownBody(title: string, body: string): string {
  return 2 * Buffer.byteLength(title + body, 'utf8') <= FCM_TEXT_BYTES ? body : body.slice(0, 240);
}

export async function sendOperatorPush(title: string, body: string, route?: string): Promise<boolean> {
  title = plainText(title); body = plainText(body);
  if (flush.suppress('sendOperatorPush', { title, body, route })) return false;
  const snap = await db.collection(COL.devices).doc('primary').get();
  const token = snap.data()?.fcmToken as string | undefined;
  if (!token) {
    logger.warn('sendOperatorPush: no FCM token at devices/primary — cannot deliver', { title });
    return false;
  }
  try {
    await messagingSend({
      token,
      notification: { title, body: shownBody(title, body) },
      data: { type: 'operator_alert', title, body, ...(route ? { route } : {}) },
      android: {
        priority: 'high',
        notification: { channelId: 'rupert_priority' },
      },
    });
    logger.info('sendOperatorPush: delivered', { title });
    return true;
  } catch (err: any) {
    logger.warn('sendOperatorPush: send failed', { title, err: err?.message });
    return false;
  }
}

export async function sendCarBookingConfirmPush(params: {
  requestId:    string;
  slotLabel:    string;
  attendeeName: string;
  title?:       string;
}): Promise<void> {
  const snap = await db.collection(COL.devices).doc('primary').get();
  const token = snap.data()?.fcmToken as string | undefined;
  if (!token) {
    logger.warn('sendCarBookingConfirmPush: no FCM token in devices/primary');
    return;
  }
  try {
    await messagingSend({
      token,
      data: {
        type:         'car_booking_confirm',
        requestId:    params.requestId,
        slotLabel:    params.slotLabel,
        attendeeName: params.attendeeName,
        title:        params.title ?? '',
      },
      android: { priority: 'high' },
    });
    logger.info('push: car booking confirm sent', { requestId: params.requestId });
  } catch (err) {
    logger.warn('push: failed to send car booking confirm push', { err });
  }
}

export async function sendPlaceConfirmPush(params: {
  requestId:   string;
  placeName:   string;
  question:    string;
}): Promise<void> {
  logger.info('sendPlaceConfirmPush: STUB (deferred home-batch — no real-time FCM; owned by PWA/W6)', {
    requestId: params.requestId,
    placeName: params.placeName,
    question:  params.question,
  });
}

export async function sendBookingConfirmPush(params: {
  requestId:    string;
  slotLabel:    string;
  attendeeName: string;

  title?:       string;
}): Promise<void> {
  const snap = await db.collection(COL.devices).doc('primary').get();
  const token = snap.data()?.fcmToken as string | undefined;
  if (!token) {
    logger.warn('sendBookingConfirmPush: no FCM token in devices/primary');
    return;
  }

  const notifTitle = params.title
    ? `Confirm: ${params.title}`
    : (params.attendeeName ? `Meeting with ${params.attendeeName}` : 'Confirm booking');

  try {
    await messagingSend({
      token,
      notification: { title: notifTitle, body: params.slotLabel },
      data: {
        type:         'booking_confirm',
        requestId:    params.requestId,
        slotLabel:    params.slotLabel,
        attendeeName: params.attendeeName,
        title:        params.title ?? '',
      },
      android: {
        priority: 'high',
        notification: { channelId: 'rupert_priority' },
      },
    });
    logger.info('push: booking confirm push sent', { requestId: params.requestId, title: params.title });
  } catch (err) {
    logger.warn('push: failed to send booking confirm push', { err });
  }
}
