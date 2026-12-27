import { CalendarEvent, AvailableSlot, CalendarConflict, detectConflicts } from './reader';
import { UserSchedulePreferences, ClientMeetingPreferences } from '../preferences/schema';
import { PendingMeetingDoc } from '../firestore/db';
import { ParsedEmail } from '../gmail/reader';
import { MeetingRequest } from '../classifier/classify';
import { org, zone } from '../profile/settings';
import type { DayKey } from '../profile/working-days';

export interface ResolvedDateWindow {
  searchFrom:    Date;
  searchDays:    number;
  workdayStart?: number;
  workdayEnd?:   number;
  parsedBy?:     'regex' | 'claude' | 'default';
}

export interface SchedulingGroundingInputs {
  email:        ParsedEmail;
  meetingReq:   MeetingRequest;
  events:       CalendarEvent[];
  openSlots:    AvailableSlot[];
  resolved:     ResolvedDateWindow;
  userPrefs:    UserSchedulePreferences;
  clientPrefs:  ClientMeetingPreferences | null;
  pendingStack: (PendingMeetingDoc & { id: string })[];
  activePreview?: { previewId: string; expiresAt: string } | null;
  now?:         Date;
  tz?:          string;
}

const OPERATOR_DOMAIN = `@${org.domain}`;

function j(v: unknown): string {
  try { return JSON.stringify(v); } catch { return '"[unserializable]"'; }
}

export function toOperatorISO(iso: string | undefined | null, tz: string = zone): string {
  if (!iso) return iso ?? '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(d).map(p => [p.type, p.value]),
  );
  const hh = parts['hour'] === '24' ? '00' : parts['hour'];
  const asUTC = Date.UTC(+parts['year'], +parts['month'] - 1, +parts['day'], +hh, +parts['minute'], +parts['second']);
  const offMin = Math.round((asUTC - d.getTime()) / 60000);
  const sign = offMin >= 0 ? '+' : '-', abs = Math.abs(offMin);
  return `${parts['year']}-${parts['month']}-${parts['day']}T${hh}:${parts['minute']}:${parts['second']}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export function assembleSchedulingGrounding(input: SchedulingGroundingInputs): Record<string, string> {
  const { email, meetingReq, events, openSlots, resolved, userPrefs, clientPrefs, pendingStack } = input;
  const now = input.now ?? new Date();
  const tz = input.tz || zone;
  const toTz = (x: string | undefined | null) => toOperatorISO(x, tz);

  const busy = events
    .filter(e => !e.isAllDay)
    .map(e => ({
      start: toTz(e.start),
      end:   toTz(e.end),
      title: e.isFreebusy ? 'busy' : (e.title || 'busy'),
      cal:   e.calendarName,
    }));

  const conflicts: CalendarConflict[] = detectConflicts(events);
  const overlaps = conflicts.map(c => ({
    a: c.eventA.isFreebusy ? 'busy' : c.eventA.title,
    b: c.eventB.isFreebusy ? 'busy' : c.eventB.title,
    overlapMinutes: c.overlapMinutes,
  }));

  const from = (email.fromEmail || '').toLowerCase();
  const requesterRelationship =
    from.endsWith(OPERATOR_DOMAIN) ? 'internal'
    : clientPrefs ? 'client'
    : 'external';

  const stack = [...pendingStack]
    .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0))
    .map(m => ({
      id:             m.id,
      createdAt:      toTz(m.createdAt?.toDate?.().toISOString?.()) || null,
      status:         m.status,
      fromEmail:      m.fromEmail,
      subject:        m.subject,
      durationMinutes: m.durationMinutes,
      proposedSlots:  (m.proposedSlots || []).map(s => s.label),
    }));

  return {
    'grounding.free_busy':          j(busy),
    'grounding.open_slots':         j(openSlots.map(s => ({ start: toTz(s.start), end: toTz(s.end), label: s.label }))),
    'grounding.conflict_overlaps':  j(overlaps),
    'grounding.resolved_window':    j({
      searchFrom:   toTz(resolved.searchFrom.toISOString()),
      searchDays:   resolved.searchDays,
      workdayStart: resolved.workdayStart ?? null,
      workdayEnd:   resolved.workdayEnd ?? null,
      parsedBy:     resolved.parsedBy ?? 'unknown',
    }),
    'grounding.fell_in_past':       String(resolved.searchFrom.getTime() < now.getTime()),

    'grounding.day_weights':        j(Object.fromEntries(Object.entries(userPrefs.dayWeights).filter(([day]) => userPrefs.workingDays.includes(day as DayKey)))),
    'grounding.preferred_window':   j(userPrefs.preferredWindow),
    'grounding.absolute_cutoff':    String(userPrefs.absoluteCutoff),
    'grounding.hard_blocks':        j(userPrefs.hardBlocks.map(b => ({ label: b.label, startHour: b.startHour, endHour: b.endHour, overridable: b.overridable }))),
    'grounding.soft_blocks':        j(userPrefs.softBlocks.map(b => ({ label: b.label, startHour: b.startHour, endHour: b.endHour, overridable: b.overridable }))),
    'grounding.workday_bounds':     j({ startHour: resolved.workdayStart ?? null, endHour: resolved.workdayEnd ?? null, weekendsBookable: userPrefs.workingDays.some(day => day === 'sat' || day === 'sun') }),

    'grounding.raw_constraint':     meetingReq.dateConstraints || '(none stated)',
    'grounding.requester':          `${email.from || ''} <${email.fromEmail || ''}>`.trim(),
    'grounding.meeting_purpose':    meetingReq.notes || email.subject || '(unstated)',

    'grounding.pending_stack':      j(stack),

    'grounding.active_preview':     j(input.activePreview ?? null),

    'grounding.now_iso':            toTz(now.toISOString()),
    'grounding.timezone':           tz,

    'cohort.requester_relationship': requesterRelationship,
  };
}
