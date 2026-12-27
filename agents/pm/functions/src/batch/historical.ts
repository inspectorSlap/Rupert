import { getGmailApi } from '../gmail/auth';
import { fetchAndParseMessage } from '../gmail/reader';
import { classifyEmail }        from '../classifier/classify';
import { saveClassification, isAlreadyProcessed, markAsProcessed } from '../firestore/db';
import { createTask }           from '../clickup/actions';
import { GMAIL_USER }           from '../config';
import * as logger              from 'firebase-functions/logger';
import { settings } from '../profile/settings';

interface BatchOptions {
  days:   number;
  dryRun: boolean;
}

interface BatchResult {
  processed: number;
  skipped:   number;
  created:   number;
  edited:    number;
  alerts:    number;
  errors:    number;
}

export async function runHistoricalBatch(options: BatchOptions): Promise<BatchResult> {
  const { days, dryRun } = options;
  const gmail = getGmailApi();

  const afterTimestamp = Math.floor(Date.now() / 1000) - days * 86400;

  const senderQuery = settings.mail.historicalSenders.map(sender => `from:${sender}`).join(' OR ');

  const query = `(${senderQuery}) after:${afterTimestamp}`;

  logger.info(`Running ${dryRun ? 'DRY-RUN' : 'LIVE'} historical batch`, { days, query });

  const result: BatchResult = {
    processed: 0,
    skipped:   0,
    created:   0,
    edited:    0,
    alerts:    0,
    errors:    0,
  };

  let pageToken: string | undefined;

  do {
    const listResponse = await gmail.users.messages.list({
      userId:    GMAIL_USER,
      q:         query,
      maxResults: 100,
      pageToken,
    });

    const messages = listResponse.data.messages ?? [];
    pageToken = listResponse.data.nextPageToken ?? undefined;

    logger.info(`Processing batch of ${messages.length} messages`);

    for (const { id } of messages) {
      if (!id) continue;

      if (await isAlreadyProcessed(id)) {
        result.skipped++;
        continue;
      }

      try {
        const email = await fetchAndParseMessage(id);
        if (!email) {
          result.skipped++;
          continue;
        }

        const classification = await classifyEmail(email);

        let clickup = null;

        if (!dryRun && classification.action === 'create' && classification.list) {
          try {
            clickup = await createTask(email, classification);
            result.created++;
          } catch (taskErr: any) {
            logger.error(`Error creating ClickUp task for ${id}`, { err: taskErr?.message });
            result.errors++;
          }
        } else if (classification.action === 'create') {
          result.created++;
        } else if (classification.action === 'edit') {
          result.edited++;
        } else {
          result.alerts++;
        }

        await saveClassification(email, classification, clickup, dryRun);

        if (!dryRun) {
          await markAsProcessed(email.messageId, {
            action: classification.action,
            label:  classification.label ?? '',
            taskId: clickup?.taskId ?? null,
          });
        }

        result.processed++;

        await sleep(300);

      } catch (err) {
        logger.error(`Error processing message ${id}`, { err });
        result.errors++;
      }
    }

  } while (pageToken);

  logger.info('Historical batch complete', result);
  return result;
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
