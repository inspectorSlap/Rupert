import { getGmailApi } from './auth';
import { GMAIL_USER } from '../config';
import {
  saveWatchState, getWatchState,
  saveSentWatchState, getSentWatchState,
} from '../firestore/db';
import * as logger from 'firebase-functions/logger';
import { settings } from '../profile/settings';

const TOPIC_NAME = `projects/${process.env.GOOGLE_CLOUD_PROJECT ?? settings.deployment.projectId}/topics/${process.env.PUBSUB_TOPIC_NAME ?? 'rupert-gmail-notifications'}`;

export async function setupGmailWatch(opts: { resetCursor?: boolean } = {}): Promise<void> {
  const gmail = getGmailApi();

  const response = await gmail.users.watch({
    userId: GMAIL_USER,
    requestBody: {
      topicName: TOPIC_NAME,
      labelIds: ['INBOX', 'SENT'],
      labelFilterBehavior: 'INCLUDE',
    },
  });

  const { historyId, expiration } = response.data;

  if (!historyId || !expiration) {
    throw new Error('Gmail watch setup returned incomplete data');
  }

  const existing = await getWatchState();
  const keepCursor = !opts.resetCursor && !!existing?.historyId;
  const cursor = keepCursor ? existing!.historyId : historyId;

  await saveWatchState({
    historyId: cursor,
    expiration: new Date(Number(expiration)).toISOString(),
    watchedAt: new Date().toISOString(),
    topicName: TOPIC_NAME,
  });

  logger.info('Gmail watch established (INBOX + SENT)', {
    cursor,
    cursorSource: keepCursor ? 'preserved-existing' : (opts.resetCursor ? 'reset-requested' : 'seeded-fresh'),
    watchHistoryId: historyId,
    expiration: new Date(Number(expiration)).toISOString(),
  });
}

export async function getLastHistoryId(): Promise<string | null> {
  const state = await getWatchState();
  return state?.historyId ?? null;
}

export async function advanceHistoryId(historyId: string): Promise<void> {
  const state = await getWatchState();
  if (!state) return;
  await saveWatchState({ ...state, historyId });
}

export async function getLastSentHistoryId(): Promise<string | null> {
  const sentState = await getSentWatchState();
  if (sentState) return sentState.historyId;
  const inboxState = await getWatchState();
  return inboxState?.historyId ?? null;
}

export async function advanceSentHistoryId(historyId: string): Promise<void> {
  await saveSentWatchState({ historyId, updatedAt: new Date().toISOString() });
}
