import { jobFailed, scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, getDb } from '../lib/runtime';
import { evaluateSchedulesCore } from '../services/schedules';
import { sweepJudgeJobs } from '../judges/queue';
import { sweepStuckMailOperations } from '../services/comms';
import { sweepRiddleOperations } from '../services/riddles';

/**
 * Every minute: expand checklist/reminder RRULEs against the window since the
 * last run, flip `active`, create runs, fire reminders, re-lock expired gates,
 * and derive device liveness. All logic is in evaluateSchedulesCore.
 * The same tick recovers judge jobs and abandoned riddle reservations, and settles parent sends
 * interrupted mid-flight (services/comms.ts sweepStuckMailOperations). Recovery still runs when
 * checklist evaluation fails, and each recovery lane is isolated.
 */
export const evaluateSchedules = scheduledJob(
  'evaluateSchedules',
  { schedule: 'every 1 minutes', region: REGION },
  async () => {
    const now = new Date();
    const db = getDb();
    try {
      const r = await evaluateSchedulesCore(db, now);
      if (
        r.activated.length ||
        r.deactivated.length ||
        r.remindersFired.length ||
        r.gatesRelocked.length
      ) {
        logger.info('evaluateSchedules', r);
      }
    } finally {
      await Promise.all([
        sweepJudgeJobs(now.getTime()).catch((err) => { jobFailed('judge queue sweep', err); logger.error('judge queue sweep failed', String(err)); }),
        sweepRiddleOperations(db, now).catch((err) => { jobFailed('riddle recovery sweep', err); logger.error('riddle recovery sweep failed', String(err)); }),
        sweepStuckMailOperations(db, now)
          .then((settled) => { if (settled) logger.warn('settled interrupted parent sends as unknown', { settled }); })
          .catch((err) => { jobFailed('mail operation sweep', err); logger.error('mail operation sweep failed', String(err)); }),
      ]);
    }
  },
);
