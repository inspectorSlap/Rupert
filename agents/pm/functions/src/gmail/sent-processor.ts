import { getGmailApi } from './auth';
import { GMAIL_USER } from '../config';
import { fetchEmailByMessageId, ParsedEmail } from './reader';
import * as logger from 'firebase-functions/logger';
import { op } from '../profile/settings';

const AUTO_REPLY_SUBJECT_PREFIXES = [
  'out of office',
  'auto-reply',
  'automatic reply',
  'autoreply',
];

function isAutoReply(email: ParsedEmail, autoSubmittedHeader?: string): boolean {
  if (autoSubmittedHeader && autoSubmittedHeader !== 'no') return true;

  const subjectLower = email.subject.toLowerCase();
  return AUTO_REPLY_SUBJECT_PREFIXES.some(prefix => subjectLower.startsWith(prefix));
}

export async function fetchNewSentMessages(startHistoryId: string): Promise<ParsedEmail[]> {
  const gmail = getGmailApi();

  const historyResponse = await gmail.users.history.list({
    userId:         GMAIL_USER,
    startHistoryId,
    historyTypes:   ['messageAdded'],
    labelId:        'SENT',
  });

  const histories   = historyResponse.data.history ?? [];
  const messageIds  = new Set<string>();

  for (const entry of histories) {
    for (const added of entry.messagesAdded ?? []) {
      const msg = added.message;
      if (!msg?.id) continue;
      if ((msg.labelIds ?? []).includes('DRAFT')) {
        logger.debug('Skipping DRAFT message in SENT history', { id: msg.id });
        continue;
      }
      messageIds.add(msg.id);
    }
  }

  if (messageIds.size === 0) return [];

  const emails: ParsedEmail[] = [];

  for (const id of messageIds) {
    try {
      const email = await fetchEmailByMessageId(id, true);
      if (!email) continue;

      if (email.fromEmail.toLowerCase() !== GMAIL_USER.toLowerCase()) {
        logger.debug(`Skipping SENT message not from ${op.name}`, { id, from: email.fromEmail });
        continue;
      }

      if (isAutoReply(email)) {
        logger.info('Skipping auto-reply in SENT processing', { id, subject: email.subject });
        continue;
      }

      emails.push(email);
    } catch (err: any) {
      logger.warn(`Failed to fetch SENT message ${id}`, { err: err?.message });
    }
  }

  logger.info(`SENT processor: found ${emails.length} outbound message(s) to process`, {
    startHistoryId,
    total: messageIds.size,
    filtered: emails.length,
  });

  return emails;
}
