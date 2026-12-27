import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import { getPersonalEvents } from '../gmail/calendar';

const WINDOW_DAYS = 14;

export async function syncCalendarCache(): Promise<void> {
  try {
    const events = await getPersonalEvents(WINDOW_DAYS);
    await db.collection(RAW.calendarCache).doc('personal').set({
      events,
      syncedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    logger.info('calendarCache: synced', { count: events.length });
    await publishSignalOutput('calendar', 'current', { events, syncedAt: new Date().toISOString() }, {
      from: [`${RAW.calendarCache}/personal`], sources: ['google-calendar'],
    }).catch((err: any) => logger.error('calendar signal publish failed — output stale', { err: err?.message }));
  } catch (err: any) {
    logger.warn('calendarCache: sync failed', { err: err?.message });
  }
}
