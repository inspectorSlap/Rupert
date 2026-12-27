import * as logger from 'firebase-functions/logger';
import { google } from 'googleapis';
import { db, admin } from '../firestore/admin';
import { appendChatHistory, getHeldMeetings, getPendingMeetings, purgeMeetingProposalsFromHistory } from '../firestore/db';
import { isApprovedChatSpace } from './access';
import { op } from '../profile/settings';

const SETTINGS_DOC = 'settings/chatSpace';

export async function saveRupertChatSpace(spaceName: string): Promise<void> {
  try {
    await db.doc(SETTINGS_DOC).set(
      { spaceName, updatedAt: admin.firestore.Timestamp.now() },
      { merge: true }
    );
  } catch (err: any) {
    logger.warn('saveRupertChatSpace: failed to persist space name', { spaceName, err: err?.message });
  }
}

export async function getRupertChatSpace(): Promise<string | null> {
  const envSpace = process.env.GCHAT_SPACE_NAME;
  if (envSpace) return isApprovedChatSpace(envSpace) ? envSpace : null;

  try {
    const doc = await db.doc(SETTINGS_DOC).get();
    if (!doc.exists) return null;
    const spaceName: unknown = doc.data()?.spaceName;
    return isApprovedChatSpace(spaceName) ? spaceName : null;
  } catch (err: any) {
    logger.warn('getRupertChatSpace: failed to read from Firestore', { err: err?.message });
    return null;
  }
}

/** Says whether the message was posted. */
export async function sendProactiveChatMessage(
  text: string,
  opts: { recordInHistory?: boolean; destination?: string; requestId?: string } = {},
): Promise<boolean> {
  const spaceName = opts.destination ?? await getRupertChatSpace();
  if (!isApprovedChatSpace(spaceName)) {
    if (opts.requestId) throw new Error('Booking notice destination is unavailable');
    logger.warn('sendProactiveChatMessage: no space name configured — skipping proactive message. ' +
      `Configure the approved space allowlist and an approved destination, or have ${op.name} send a verified message first.`);
    return false;
  }

  try {
    const auth = new google.auth.GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/chat.bot'],
    });
    const chat = google.chat({ version: 'v1', auth });

    await chat.spaces.messages.create({
      parent:      spaceName,
      requestId:   opts.requestId,
      requestBody: { text },
    }, opts.requestId ? { timeout: 15_000, retry: false } : undefined);

    logger.info('sendProactiveChatMessage: sent', { spaceName, chars: text.length, recordInHistory: !!opts.recordInHistory });

    // Everything PM posts goes in the chat history, so "what happened with that?" has an answer. With
    // `recordInHistory` the message is a conversation turn (a meeting card, which "offer 2" answers).
    // Anything else is a one-way notice, which the history keeps short, few and recent.
    // Awaited, because a scheduled function can be frozen as soon as this returns.
    const spaceId = spaceName.replace(/\//g, '_');
    await appendChatHistory(spaceId, [{ role: 'assistant', content: text, ...(opts.recordInHistory ? {} : { notice: true as const }) }])
      .catch(err => logger.warn('sendProactiveChatMessage: failed to append chat history', { err: err?.message }));
    return true;

  } catch (err: any) {
    if (opts.requestId) throw err;
    logger.error('sendProactiveChatMessage: failed to post to Chat API', {
      spaceName,
      err: err?.message,
      code: err?.code,
    });
    return false;
  }
}

/** Clears old meeting cards when a new request arrives. A card whose request is still open or held stays. */
export async function purgeStaleProposalsFromChatHistory(): Promise<void> {
  const spaceName = await getRupertChatSpace();
  if (!spaceName) return;
  const spaceId = spaceName.replace(/\//g, '_');
  await Promise.all([getPendingMeetings(), getHeldMeetings()])
    .then(open => purgeMeetingProposalsFromHistory(spaceId, open.flat().map(m => m.id)))
    .catch(err => logger.warn('purgeStaleProposalsFromChatHistory: failed', { err: err?.message }));
}
