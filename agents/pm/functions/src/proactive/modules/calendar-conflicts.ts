import * as logger               from 'firebase-functions/logger';
import { getUpcomingEvents, detectConflicts, CalendarConflict } from '../../calendar/reader';
import { releaseSupersededHolds } from '../../calendar/holds';
import { sendProactiveChatMessage } from '../../gchat/proactive';
import { hasAlerted, markAlerted }  from '../bulletin';
import { isConflictSuppressed }    from '../../calendar/conflict-suppression';
import { zone }                    from '../../profile/settings';
import { RupertConfig }            from '../../firestore/config';
import { fmtDateTime, fmtTime }    from '../../utils/date';

const MODULE_ID = 'calendar-conflicts';
const MAX_LISTED = 6;

export async function runCalendarConflictsModule(config: RupertConfig): Promise<void> {
  const events = await getUpcomingEvents(config.proactiveConflictLookaheadDays);

  try {
    const released = await releaseSupersededHolds(events);
    if (released) logger.info(`${MODULE_ID}: released ${released} hold(s) superseded by real events`);
  } catch (err: any) {
    logger.warn(`${MODULE_ID}: releaseSupersededHolds failed — continuing`, { err: err?.message });
  }

  if (!config.proactiveCalendarConflictsEnabled) {
    logger.info(`${MODULE_ID}: module disabled — skipping conflict alerts`);
    return;
  }

  const active: CalendarConflict[] = [];
  for (const c of detectConflicts(events)) {
    if (await isConflictSuppressed(c.eventA, c.eventB)) continue;
    active.push(c);
  }

  if (!active.length) {
    logger.info(`${MODULE_ID}: no active conflicts in the next ${config.proactiveConflictLookaheadDays} days`);
    return;
  }

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const key   = `digest:${today}`;

  if (await hasAlerted(MODULE_ID, key)) {
    logger.info(`${MODULE_ID}: daily digest already sent for ${today} — skipping (${active.length} active)`);
    return;
  }

  await sendProactiveChatMessage(_buildDigestMessage(active, config.proactiveConflictLookaheadDays));
  await markAlerted(MODULE_ID, key, new Date(Date.now() + 48 * 60 * 60 * 1000), { count: active.length, day: today });
  logger.info(`${MODULE_ID}: sent daily conflict digest`, { count: active.length, day: today });
}

export function _buildDigestMessage(conflicts: CalendarConflict[], lookaheadDays: number): string {
  const n = conflicts.length;
  const header = `⚠️ You have ${n} calendar conflict${n === 1 ? '' : 's'} in the next ${lookaheadDays} days:`;

  const label = (e: CalendarConflict['eventA']) =>
    e.isPrimary ? `"${e.title}"` : `"${e.title}" [${e.calendarName}]`;

  const lines = conflicts.slice(0, MAX_LISTED).map((c, i) =>
    `${i + 1}. ${fmtDateTime(c.eventA.start)} — ${label(c.eventA)} overlaps ${label(c.eventB)} (${fmtTime(c.eventA.start)}–${fmtTime(c.eventA.end)})`,
  );
  const more = n > MAX_LISTED ? [`…and ${n - MAX_LISTED} more.`] : [];

  const footer = [
    '',
    'Want to handle any of these, or clear them out?',
    '• Silence them all permanently — say "silence all conflicts".',
    '• Handle one — tell me which, e.g. "silence the X / Y overlap", or "draft a reschedule note for the X meeting".',
    "I won't nudge you about these again today.",
  ];

  return [header, '', ...lines, ...more, ...footer].join('\n');
}
