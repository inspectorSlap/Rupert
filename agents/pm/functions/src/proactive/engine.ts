import * as logger       from 'firebase-functions/logger';
import { db, admin }     from '../firestore/admin';
import { getConfig }     from '../firestore/config';
import { clearExpired }  from './bulletin';
import { runCalendarConflictsModule } from './modules/calendar-conflicts';
import { zone } from '../profile/settings';
import { isWorkingDate, type DayKey } from '../profile/working-days';
import { localWallOf } from '../calendar/wall-time';
import { getSchedulePreferences } from '../preferences/store';

const MODULES = [
  {
    id:  'calendar-conflicts',
    run: runCalendarConflictsModule,
  },
] as const;

const STATE_DOC = 'settings/proactiveEngineState';

async function _getLastRunAt(): Promise<number> {
  try {
    const doc = await db.doc(STATE_DOC).get();
    if (!doc.exists) return 0;
    return (doc.data() as any)?.lastRunAt?.toMillis?.() ?? 0;
  } catch {
    return 0;
  }
}

async function _setLastRunAt(): Promise<void> {
  await db.doc(STATE_DOC).set(
    { lastRunAt: admin.firestore.Timestamp.now() },
    { merge: true },
  ).catch(err => logger.warn('proactiveEngine: failed to update lastRunAt', { err: err?.message }));
}

export function _isCorePeriod(now: Date, workingDays: readonly DayKey[]): boolean {
  const wall = localWallOf(now, zone);
  const hour = Number(wall.slice(11, 13));
  return isWorkingDate(wall.slice(0, 10), workingDays) && hour >= 6 && hour < 16;
}

export async function runProactiveEngine(): Promise<void> {
  const config = await getConfig();

  if (!config.proactiveEngineEnabled) {
    logger.info('proactiveEngine: disabled — skipping');
    return;
  }

  const now          = new Date();
  const lastRunAt    = await _getLastRunAt();
  const isCore       = _isCorePeriod(now, (await getSchedulePreferences()).workingDays);
  const frequencyMs  = (isCore
    ? config.proactiveEngineFrequencyMinsCore
    : config.proactiveEngineFrequencyMinsOff
  ) * 60 * 1000;
  const msSinceLast  = now.getTime() - lastRunAt;

  if (msSinceLast < frequencyMs) {
    const waitMin = Math.round((frequencyMs - msSinceLast) / 60_000);
    logger.info(`proactiveEngine: throttled — ${waitMin} min until next run (${isCore ? 'core' : 'off'} hours)`);
    return;
  }

  logger.info(`proactiveEngine: starting run (${isCore ? 'core' : 'off'} hours, last run ${Math.round(msSinceLast / 60_000)} min ago)`);

  await clearExpired();

  for (const module of MODULES) {
    try {
      await module.run(config);
    } catch (err: any) {
      logger.error(`proactiveEngine: module "${module.id}" threw an unhandled error`, {
        err: err?.message,
        stack: err?.stack,
      });
    }
  }

  await _setLastRunAt();
  logger.info('proactiveEngine: run complete');
}
