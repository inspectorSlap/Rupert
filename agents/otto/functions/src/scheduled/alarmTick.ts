import { scheduledJob } from '../lib/jobs';
import { logger } from 'firebase-functions/v2';
import { REGION, SECRETS, getDb } from '../lib/runtime';
import { alarmTickCore } from '../services/alarm';
import { alarmDeps } from '../services/alarmDeps';

/**
 * Every minute: the alarm's sunrise / ring / snooze light steps (one Cync command per step, only
 * inside a ring window), and a fresh alarm/current for the kiosk. Kept apart from
 * evaluateSchedules so the Cync secret is mounted only where the lights are driven.
 */
const TIMEOUT_SECONDS = 50;

export const alarmTick = scheduledJob(
  'alarmTick',
  { schedule: 'every 1 minutes', region: REGION, secrets: [SECRETS.cync], timeoutSeconds: TIMEOUT_SECONDS },
  async () => {
    const view = await alarmTickCore(alarmDeps(getDb(), Date.now(), TIMEOUT_SECONDS));
    if (view.phase !== 'idle') logger.info('alarmTick', { phase: view.phase, date: view.plan?.date });
  },
);
