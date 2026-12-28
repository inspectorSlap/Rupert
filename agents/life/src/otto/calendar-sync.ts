import { settings as installation } from '../profile/settings';
import type Anthropic from '@anthropic-ai/sdk';
import { flush } from '../platform/flush-context';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { lensCall } from '../platform/lens-call';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';
import { getOttoSchedule } from './admin-client';
import { saveEdit } from './change';
import { dropOccurrence, dropOneOff, type Edit } from './edits';
import { ottoInUse } from './in-use';
import { summarizeV2 } from './schedule-ops-v2';
import type { PersonalCalendarEvent } from '../gmail/calendar';
import {
  selectTaggedEvents, parseEventWhen, stripTag, eventSignature, diffTaggedEvents,
  buildDerivedOp, parseProposedOp, type DerivedOp, type OttoOpDecision, type LedgerEntryLite,
} from './calendar-interpret';

import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';
import { addDays, localDate, localMoment } from '../utils/date';
import { strictTool } from '../platform/strict-tools';
/* ─────────────────────────────── the on-lens interpreter ─────────────────────── */

export const PROPOSE_OTTO_OP_TOOL: Anthropic.Tool = strictTool({
  name: 'propose_otto_op',
  description: `Propose the SINGLE Otto schedule change this calendar event implies for ${installation.childName} — or 'none' if it implies no schedule change.`,
  input_schema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['add_activity', 'relocate_fixture', 'skip_fixture', 'day_off', 'half_day', 'cancel_activity', 'none'],
        description: "add_activity: a new one-time activity. relocate_fixture: an EXISTING recurring activity happening on this event's day/time instead. skip_fixture: an existing recurring activity cancelled just this once. day_off: no school. half_day: shortened school day. cancel_activity: remove a recurring activity for the day. none: informational, no schedule change.",
      },
      fixtureId: { type: 'string', description: 'For relocate_fixture / skip_fixture / cancel_activity: the EXACT id of an existing fixture from the live schedule. Never invent one — if nothing matches, use add_activity or none.' },
      label:     { type: 'string', description: 'For add_activity: the activity name (defaults to the event title). For cancel_activity: the activity name.' },
      blockKind: { type: 'string', enum: ['rec', 'sport', 'hw', 'dinner', 'evening', 'getready'], description: 'For add_activity: the kind of block (sport for practices/games, rec for clubs/playdates, hw for study, etc.).' },
      detail:    { type: 'string', description: 'Optional short note for the kiosk tile (often distilled from the event notes).' },
      start:     { type: 'string', description: 'For half_day only: school START time HH:mm (24h), if the event text states one.' },
      end:       { type: 'string', description: 'For half_day only: school END / early-release time HH:mm (24h).' },
      wake:      { type: 'string', description: 'For half_day only: wake time HH:mm, if changed.' },
      reason:    { type: 'string', description: 'One sentence: why this op (or why none).' },
    },
    required: ['kind', 'reason'],
  },
});

const OTTO_CALENDAR_SYSTEM = `You translate ONE tagged calendar event into ONE schedule change for Otto, the kiosk agent that runs the day for ${installation.childName}${installation.childAgeLabel}. You are given the event and Otto's LIVE schedule.

RULES:
- The DAY and TIME come from the event — the system fills them in. You choose only WHICH change the event means, never the date/time.
- A brand-new one-time activity (a club, a playdate, an appointment) → add_activity. Pick a blockKind that fits (sport for practices/games, rec for clubs/social, hw for study, etc.).
- An EXISTING recurring activity that is happening on this event's day/time instead of its usual slot → relocate_fixture, using that fixture's EXACT id from the live schedule.
- An existing recurring activity cancelled just this once → skip_fixture (use its exact id).
- "No school" / holiday / teacher workday → day_off.
- A shortened school day / early release → half_day; put any stated start/end/wake (HH:mm, 24h) in those fields.
- Remove a recurring activity for the day → cancel_activity (use its exact id).
- If the event is informational and implies no change to Otto's day → none.

CRITICAL:
- For relocate_fixture / skip_fixture / cancel_activity you MUST use an id that appears in the live schedule's fixtures. If nothing matches, it is a NEW thing (add_activity) or none — never invent a fixture id.
- Do not fabricate a time; the event supplies it.
- Return your answer ONLY by calling propose_otto_op.`;

async function interpretEvent(
  event: PersonalCalendarEvent,
  when: ReturnType<typeof parseEventWhen>,
  liveDigest: string,
  fixturesLine: string,
): Promise<OttoOpDecision> {
  const title = stripTag(event.title);
  const whenStr = when.isAllDay
    ? `${when.dateKey} (all day)`
    : `${when.dateKey} at ${when.at}${when.durationMin ? ` for ${when.durationMin} min` : ''}`;

  const user = [
    'TAGGED CALENDAR EVENT',
    `Title: ${title}`,
    `When: ${whenStr}`,
    event.location ? `Location: ${event.location}` : '',
    event.description ? `Notes: ${event.description}` : '',
    '',
    "OTTO'S LIVE SCHEDULE (choose fixtures by their exact id):",
    liveDigest,
  ].filter(Boolean).join('\n');

  const resp = await lensCall('life.otto-calendar-v1', {
    intent: 'otto-calendar',
    billingIntent: 'personal-research',
    model: 'claude-haiku-5-5',
    system: OTTO_CALENDAR_SYSTEM,
    user,
    tools: [PROPOSE_OTTO_OP_TOOL],
    toolChoice: { type: 'tool', name: 'propose_otto_op' },
    substrate: {
      'grounding.cal_event_title':       title,
      'grounding.cal_event_when':        whenStr,
      'grounding.cal_event_description': event.description ?? '',
      'grounding.otto_fixtures':         fixturesLine,
      'cohort.cal_event_kind':           when.isAllDay ? 'all_day' : 'timed',
    },
    correlationId: `otto-cal-${event.id}`.replace(/[^\x20-\x7E]/g, '_'),
    maxTokens: 400,
  });

  return parseProposedOp(resp.content as unknown[]);
}

/* ─────────────────────────────── ledger ──────────────────────────────────────── */

interface LedgerEntry extends LedgerEntryLite {
  status:      'applied' | 'none' | 'failed';
  opKind:      string;
  tier:        'oneoffs' | 'occurrences' | null;
  oneoffId?:   string;
  occurrence?: { fixtureId: string; date: string };
  date?:       string;
  summary:     string;
  verified:    boolean;
}

async function recordLedger(event: PersonalCalendarEvent, derived: DerivedOp, status: LedgerEntry['status'], verified: boolean): Promise<void> {
  const entry: Record<string, unknown> = {
    signature: eventSignature(event),
    status,
    opKind: derived.opKind,
    tier: derived.edit ? (derived.edit.oneoff ? 'oneoffs' : 'occurrences') : null,
    date: derived.date,
    end: event.end ?? null,
    summary: derived.summary,
    verified,
    appliedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  const { oneoff, occurrence } = derived.edit ?? {};
  if (oneoff) entry.oneoffId = oneoff.id;
  if (occurrence) entry.occurrence = { fixtureId: occurrence.fixtureId, date: occurrence.date };
  await db.collection(COL.ottoCalendarLinks).doc(event.id).set(entry);
}

/* ─────────────────────────────── apply / reverse ─────────────────────────────── */

type ApplyOutcome = 'applied' | 'none' | 'failed';

async function applyOne(event: PersonalCalendarEvent): Promise<ApplyOutcome> {
  const when = parseEventWhen(event);
  const sched = await getOttoSchedule();
  const fixtures = (Array.isArray(sched.fixtures) ? sched.fixtures : []) as any[];
  const fixturesLine = fixtures.map(f => `${f.id}=${f.label}`).join(', ') || '(none)';

  const decision = await interpretEvent(event, when, summarizeV2(sched), fixturesLine);

  let derived: DerivedOp;
  try {
    derived = buildDerivedOp(decision, event, when, sched);
  } catch (e: any) {
    const stub: DerivedOp = { calendarUid: event.id, opKind: decision.kind, edit: null, date: when.dateKey, summary: `couldn't build: ${e?.message ?? 'invalid'}`, reason: decision.reason };
    await recordLedger(event, stub, 'failed', false);
    await deliver({ madeBy: CODE, source: 'otto', title: 'Otto · needs a fix', body: `"${stripTag(event.title)}" (${installation.calendarTag}) — ${e?.message ?? 'could not interpret'}` });
    return 'failed';
  }

  if (!derived.edit) {
    await recordLedger(event, derived, 'none', false);
    logger.info('otto-calendar: no actionable change', { uid: event.id, reason: derived.reason });
    return 'none';
  }

  const saved = await saveEdit(derived.edit, sched, 'retry');
  if (saved.state === 'stale') {
    await recordLedger(event, derived, 'failed', false);
    await deliver({ madeBy: CODE, source: 'otto', title: 'Otto · change did NOT take', body: `Tried: ${derived.summary} (from "${installation.calendarTag} ${stripTag(event.title)}") but it was not saved: ${saved.reason} Re-save the event to retry.` });
    logger.warn('otto-calendar: schedule conflict, not applied', { uid: event.id, err: saved.reason });
    return 'failed';
  }

  const v = saved.proof;
  await recordLedger(event, derived, v.verified ? 'applied' : 'failed', v.verified);

  if (v.verified) {
    await deliver({ madeBy: CODE, source: 'otto', title: 'Otto · updated ✓', body: `${derived.summary} — from your "${installation.calendarTag} ${stripTag(event.title)}". Reply to undo.` });
    return 'applied';
  }
  await deliver({ madeBy: CODE, source: 'otto', title: 'Otto · change did NOT take', body: `Tried: ${derived.summary} (from "${installation.calendarTag} ${stripTag(event.title)}") but it didn't reach ${installation.childName}'s kiosk — ${v.reason}. Re-save the event to retry.` });
  logger.warn('otto-calendar: verify failed', { uid: event.id, reason: v.reason, observed: v.observed });
  return 'failed';
}

/** What takes an applied event's change off again. */
function reversal(entry: LedgerEntry): Edit | null {
  if (entry.tier === 'oneoffs' && entry.oneoffId) return dropOneOff({ id: entry.oneoffId, label: entry.summary, date: entry.date ?? '' });
  if (entry.tier === 'occurrences' && entry.occurrence) return dropOccurrence(entry.occurrence);
  return null;
}

async function reverseOne(uid: string, entry: LedgerEntry): Promise<boolean> {
  try {
    const edit = entry.status === 'applied' ? reversal(entry) : null;
    if (edit) {
      const r = await saveEdit(edit, await getOttoSchedule(), 'retry');
      if (r.state === 'stale' || !r.proof.verified) {
        logger.warn('otto-calendar: reverse failed (will retry next cycle)', { uid, conflict: r.state === 'stale', err: r.state === 'stale' ? r.reason : r.proof.reason });
        return false;
      }
      await deliver({ madeBy: CODE, source: 'otto', title: 'Otto · reverted', body: `Removed "${entry.summary}" — its ${installation.calendarTag} event was untagged or deleted.` });
    }
    await db.collection(COL.ottoCalendarLinks).doc(uid).delete();
    return true;
  } catch (e: any) {
    logger.warn('otto-calendar: reverse failed (will retry next cycle)', { uid, conflict: false, err: e?.message });
    return false;
  }
}

/* ─────────────────────────────── orchestrator ────────────────────────────────── */

export interface OttoCalendarSyncResult { applied: number; none: number; reversed: number; failed: number; skipped: number; }

export async function runOttoCalendarSync(): Promise<OttoCalendarSyncResult> {
  const result: OttoCalendarSyncResult = { applied: 0, none: 0, reversed: 0, failed: 0, skipped: 0 };

  const cal = await SignalReader.current('calendar');
  if (!cal) {
    logger.warn('otto-calendar: no calendar signal output yet — skipping (no data, not "no events")');
    return result;
  }
  const events = (cal.value.events ?? []) as PersonalCalendarEvent[];
  const tagged = selectTaggedEvents(events);

  const ledgerSnap = await db.collection(COL.ottoCalendarLinks).get();
  const ledger = ledgerSnap.docs.map(d => ({ calendarUid: d.id, ...(d.data() as any) })) as LedgerEntry[];

  const { toApply, toReverseUids, toForgetUids, unchangedUids } = diffTaggedEvents(
    tagged, ledger.map(l => ({ calendarUid: l.calendarUid, signature: l.signature, date: l.date, end: l.end } as LedgerEntryLite)),
  );
  result.skipped = unchangedUids.length;

  // An event that has ended keeps what it put on Otto, who clears past days himself. Only its link goes.
  await Promise.all(toForgetUids.map(uid => db.collection(COL.ottoCalendarLinks).doc(uid).delete()));

  if (!toApply.length && !toReverseUids.length) {
    logger.info('otto-calendar: nothing to do', { tagged: tagged.length, skipped: result.skipped });
    return result;
  }
  if (!await ottoInUse()) {
    logger.info('otto-calendar: Otto is not in use, so tagged events wait for him', { tagged: tagged.length });
    return result;
  }

  for (const event of toApply) {
    try {
      const outcome = await applyOne(event);
      result[outcome] += 1;
    } catch (e: any) {
      result.failed += 1;
      logger.error('otto-calendar: applyOne threw (will retry)', { uid: event.id, err: e?.message });
    }
  }

  const byUid = new Map(ledger.map(l => [l.calendarUid, l]));
  for (const uid of toReverseUids) {
    const entry = byUid.get(uid);
    if (entry) result[(await reverseOne(uid, entry)) ? 'reversed' : 'failed'] += 1;
  }

  logger.info('otto-calendar: sync complete', result);
  return result;
}

export async function flushProbeOttoInterpret(): Promise<{ event: { title: string; when: string }; synthetic: boolean; decision: OttoOpDecision }> {
  if (!flush.active()) throw new Error('flushProbeOttoInterpret runs only inside flush.run');
  const cal = await SignalReader.current('calendar');
  const tagged = selectTaggedEvents(((cal?.value.events ?? []) as PersonalCalendarEvent[]));
  const synthetic = tagged.length === 0;
  const zone = installation.static.timezone, tomorrow = addDays(localDate(Date.now(), zone), 1);
  const event: PersonalCalendarEvent = tagged[tagged.length - 1]
    ?? ({ id: 'flush-synthetic', title: 'Otto dentist #otto', start: new Date(localMoment(tomorrow, '15:30', zone)).toISOString(), end: new Date(localMoment(tomorrow, '16:30', zone)).toISOString() } as any);
  const when = parseEventWhen(event);
  const sched = await getOttoSchedule();
  const fixtures = (Array.isArray(sched.fixtures) ? sched.fixtures : []) as any[];
  const decision = await interpretEvent(event, when, summarizeV2(sched), fixtures.map(f => `${f.id}=${f.label}`).join(', ') || '(none)');
  return { event: { title: stripTag(event.title), when: when.dateKey }, synthetic, decision };
}
