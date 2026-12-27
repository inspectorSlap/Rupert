import { getGmailApi } from './auth';
import { GMAIL_USER, GMAIL_LABELS, RupertLabel } from '../config';
import * as logger from 'firebase-functions/logger';

const labelIdCache: Record<string, string> = {};

export async function applyLabel(
  messageId: string,
  label: RupertLabel
): Promise<void> {
  const labelName = GMAIL_LABELS[label];
  const labelId   = await getOrCreateLabel(labelName);

  const existingRupertIds = await getExistingRupertLabelIds(messageId);
  const removeIds = existingRupertIds.filter(id => id !== labelId);

  const gmail = getGmailApi();

  await gmail.users.messages.modify({
    userId: GMAIL_USER,
    id: messageId,
    requestBody: {
      addLabelIds: [labelId],
      removeLabelIds: removeIds,
    },
  });

  logger.info(`Applied label "${labelName}" to message ${messageId}`);
}

export async function moveToFolder(
  messageId: string,
  folderName: string,
): Promise<void> {
  const labelId = await getOrCreateLabel(folderName);
  const gmail   = getGmailApi();

  await gmail.users.messages.modify({
    userId: GMAIL_USER,
    id:     messageId,
    requestBody: {
      addLabelIds:    [labelId],
      removeLabelIds: ['INBOX', 'UNREAD'],
    },
  });

  logger.info(`Moved message ${messageId} to folder "${folderName}" (marked read, removed from inbox)`);
}

export async function applyFilterLabel(
  messageId: string,
  labelName: string,
): Promise<void> {
  const labelId = await getOrCreateLabel(labelName);
  const gmail   = getGmailApi();

  await gmail.users.messages.modify({
    userId: GMAIL_USER,
    id:     messageId,
    requestBody: { addLabelIds: [labelId] },
  });

  logger.info(`Applied filter label "${labelName}" to message ${messageId}`);
}

async function getOrCreateLabel(name: string): Promise<string> {
  if (labelIdCache[name]) return labelIdCache[name];

  const gmail = getGmailApi();
  const listResponse = await gmail.users.labels.list({ userId: GMAIL_USER });
  const labels = listResponse.data.labels ?? [];

  const existing = labels.find(l => l.name === name);

  if (existing?.id) {
    labelIdCache[name] = existing.id;
    return existing.id;
  }

  const createResponse = await gmail.users.labels.create({
    userId: GMAIL_USER,
    requestBody: {
      name,
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
      color: labelColor(name),
    },
  });

  const id = createResponse.data.id!;
  labelIdCache[name] = id;
  logger.info(`Created Gmail label "${name}" (${id})`);
  return id;
}

async function getExistingRupertLabelIds(messageId: string): Promise<string[]> {
  const gmail = getGmailApi();
  const response = await gmail.users.messages.get({
    userId: GMAIL_USER,
    id: messageId,
    format: 'minimal',
  });

  const messageLabelIds = response.data.labelIds ?? [];
  const rupertIds = Object.values(labelIdCache);
  return messageLabelIds.filter(id => rupertIds.includes(id));
}

function labelColor(name: string): { textColor: string; backgroundColor: string } {
  if (name.includes('Created'))   return { textColor: '#ffffff', backgroundColor: '#16a765' };
  if (name.includes('Edited'))    return { textColor: '#ffffff', backgroundColor: '#4a86e8' };
  if (name.includes('Alert'))     return { textColor: '#ffffff', backgroundColor: '#e66550' };
  if (name.includes('Employee'))  return { textColor: '#ffffff', backgroundColor: '#ffad46' };
  if (name.includes('Monitored')) return { textColor: '#ffffff', backgroundColor: '#999999' };
  return { textColor: '#ffffff', backgroundColor: '#8e63ce' };
}
