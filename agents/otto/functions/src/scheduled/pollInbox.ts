import { jobFailed, scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, getDb } from '../lib/runtime';
import { pollMailbox } from '../lib/inbox';
import { ingestInboxCore } from '../services/ingest';
import { verifyParentSender } from '../lib/mail-auth';
import { parentAddressMap, parentsForEmail, parentWarnings } from '../lib/parents';
import { tellKioskWhoGetsMail } from '../services/mailTo';

/** What was last logged, so a server says it when it starts and when it changes, not every minute. */
let warned = '';

/** Surface currently authenticated parent mail and acknowledge only durable outcomes. */
export const pollInbox = scheduledJob(
  'pollInbox',
  {
    schedule: 'every 1 minutes',
    region: REGION,
    timeoutSeconds: 60,
    secrets: ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'OTTO_PARENTS'],
  },
  async () => {
    const warnings = parentWarnings();
    if (warnings.join() !== warned) for (const warning of warnings) logger.warn(`Otto's parents: ${warning}`);
    warned = warnings.join();
    await tellKioskWhoGetsMail(getDb()).catch(() => logger.warn("Otto's parents: could not tell the kiosk who gets mail; trying again in a minute"));

    const user = process.env.GMAIL_USER?.trim();
    const pass = process.env.GMAIL_APP_PASSWORD?.trim();
    if (!user || !pass) {
      logger.warn('pollInbox skipped — Gmail not configured');
      return;
    }
    if (!Object.keys(parentAddressMap()).length) {
      logger.warn('pollInbox skipped — no valid parent contacts configured');
      return;
    }
    try {
      const result = await pollMailbox({ user, pass }, session => ingestInboxCore(
        getDb(), user, session, { resolveParents: parentsForEmail, verifyParent: verifyParentSender }, new Date(),
      ));
      // Never silent: each parent message not shown, and each one given up on, is logged with its reason.
      for (const incident of result.incidents) logger.warn('pollInbox: parent mail not shown', incident);
      if (result.deferred || result.budgetDeferred) logger.warn('pollInbox deferred mail', result);
      else if (result.scanned) logger.info('pollInbox', result);
    } catch {
      jobFailed('the mailbox could not be read');
      logger.error('pollInbox failed; unacknowledged mail remains eligible for retry');
    }
  },
);
