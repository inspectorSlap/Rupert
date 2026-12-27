import type { OttoSchedulePatch, OttoScheduleV2 } from './admin-client';
import type { OttoExpectation, OttoVerification } from './verify';
import {
  buildBlock, buildCancel, buildDayOff, buildHalfDay, buildInsert, buildNote, buildOccurrence, hhmmToMin, slugify,
  removeOccurrence, removeOneOff, upsertOccurrence, upsertOneOff, type Occurrence, type OneOff,
} from './schedule-ops-v2';

/**
 * What each change to Otto's schedule means, in one place. The web app, chat, the tagged calendar and school email ask
 * for a change in these words; planEdit says which entry it is, how it is saved and what must be true for it to count
 * as done. Saving and checking are change.ts.
 */
export type EditRequest =
  | { kind: 'day_off'; date: string }
  | { kind: 'half_day'; date: string; start?: string; end?: string; wake?: string }
  | { kind: 'add'; date: string; label: string; at: string; duration?: number; blockKind?: string; detail?: string }
  | { kind: 'cancel'; date: string; id: string; label?: string }
  | { kind: 'note'; date: string; label: string; scope?: 'day' | 'week' }
  | { kind: 'remove'; id: string }
  /** This week's instance of a weekly activity: another time, or skipped. */
  | { kind: 'occurrence'; date: string; fixtureId: string; label?: string; at?: string; skip?: boolean }
  /** Back to the weekly rule. `onDay`: it must show on that day again (undoing a skip), not only be off the list. */
  | { kind: 'restore'; date: string; fixtureId: string; label?: string; onDay?: boolean }
  | { kind: 'frame'; frame: string; wake?: string; sleep?: string; schoolStart?: string; schoolEnd?: string }
  /** A weekly activity, new (no id) or changed. A changed one keeps everything not named here. */
  | { kind: 'activity'; id?: string; label: string; days: number[]; at: string; duration?: number; detail?: string }
  | { kind: 'remove_activity'; id: string };

/** The proof a change took: something on the day the kiosk renders, or something in the stored schedule. */
export type Proof = OttoExpectation | ((stored: OttoScheduleV2) => OttoVerification);

export interface Edit {
  name: string;
  /** The one entry this change owns, as it stands in a schedule, and what it should become (undefined: gone). */
  own: (s: OttoScheduleV2) => unknown;
  want: unknown;
  patch: (s: OttoScheduleV2) => OttoSchedulePatch;
  proof: Proof;
  oneoff?: OneOff;
  occurrence?: Occurrence;
}

type Json = Record<string, any>;
const oneOffs = (s: OttoScheduleV2) => (Array.isArray(s.oneoffs) ? s.oneoffs : []) as OneOff[];
const occurrences = (s: OttoScheduleV2) => (Array.isArray(s.occurrences) ? s.occurrences : []) as Occurrence[];
const fixtures = (s: OttoScheduleV2) => (Array.isArray(s.fixtures) ? s.fixtures : []) as Json[];
const SCHOOL = { id: 'school', label: 'School' };

export function fmtDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });
  return `${part({ weekday: 'short' })} ${part({ month: 'short', day: 'numeric' })}`;
}

export const notesOn = (list: OneOff[], date: string): string => {
  const notes = list.filter(o => o.kind === 'note' && o.date === date).map(o => `"${o.label}" (id:${o.id})`);
  return notes.length ? notes.join(', ') : `no notes on ${date}`;
};

export function noteStored(list: OneOff[], note: OneOff): { verified: boolean; reason: string } {
  const got = (list ?? []).find(o => o.id === note.id);
  if (!got) return { verified: false, reason: `"${note.label}" is NOT on Otto's stored schedule; the write did not land.` };
  if (got.kind !== 'note' || got.date !== note.date || got.label !== note.label) {
    return { verified: false, reason: `"${note.label}" is stored as ${got.kind ?? 'an event'} on ${got.date} ("${got.label}"), not the note written.` };
  }
  if ((got.scope ?? 'day') !== (note.scope ?? 'day')) return { verified: false, reason: `"${note.label}" is stored with scope ${got.scope ?? 'day'}, not ${note.scope ?? 'day'}.` };
  return { verified: true, reason: `"${note.label}" is on Otto's schedule as a ${fmtDay(note.date)} day note.` };
}

export function putOneOff(oneoff: OneOff, proof: Proof): Edit {
  return {
    name: `"${oneoff.label}" (${oneoff.date})`, oneoff, proof, want: oneoff,
    own: s => oneOffs(s).find(o => o.id === oneoff.id),
    patch: s => ({ oneoffs: upsertOneOff(oneOffs(s), oneoff) }),
  };
}

export function dropOneOff(entry: Pick<OneOff, 'id' | 'label' | 'date'>, proof?: Proof): Edit {
  return {
    name: `"${entry.label}" (${entry.date})`, want: undefined,
    own: s => oneOffs(s).find(o => o.id === entry.id),
    patch: s => ({ oneoffs: removeOneOff(oneOffs(s), entry.id) }),
    proof: proof ?? (stored => {
      const still = oneOffs(stored).some(o => o.id === entry.id);
      return {
        verified: !still, observed: notesOn(oneOffs(stored), entry.date),
        reason: still ? `"${entry.label}" is still on Otto's stored schedule; the removal did not land.` : `"${entry.label}" (${entry.date}) is no longer on Otto's schedule.`,
      };
    }),
  };
}

export function dropOccurrence(ref: { fixtureId: string; date: string; label?: string }, proof?: Proof): Edit {
  const same = (o: Occurrence) => o.fixtureId === ref.fixtureId && o.date === ref.date, name = ref.label ?? ref.fixtureId;
  return {
    name: `${name} on ${ref.date}`, want: undefined,
    own: s => occurrences(s).find(same),
    patch: s => ({ occurrences: removeOccurrence(occurrences(s), ref.fixtureId, ref.date) }),
    proof: proof ?? (stored => {
      const still = occurrences(stored).some(same);
      return { verified: !still, reason: still ? `${name} is still changed on ${ref.date}; the removal did not land.` : `${name} is back to its usual on ${ref.date}.`, observed: '' };
    }),
  };
}

function putOccurrence(occurrence: Occurrence, label: string): Edit {
  const { fixtureId, date, at, skip } = occurrence;
  return {
    name: `${label} on ${date}`, occurrence, want: occurrence,
    own: s => occurrences(s).find(o => o.fixtureId === fixtureId && o.date === date),
    patch: s => ({ occurrences: upsertOccurrence(occurrences(s), occurrence) }),
    proof: { kind: skip ? 'absent' : 'present', date, id: fixtureId, label, ...(at && !skip ? { start: at } : {}) },
  };
}

function frameEdit(r: Extract<EditRequest, { kind: 'frame' }>, sched: OttoScheduleV2): Edit {
  for (const k of ['wake', 'sleep', 'schoolStart', 'schoolEnd'] as const) if (r[k] !== undefined && hhmmToMin(r[k]) === null) throw new Error(`${k} must be "HH:mm" (24-hour)`);
  const change = (s: OttoScheduleV2): Json => {
    const b: Json = structuredClone(s.baseline && typeof s.baseline === 'object' ? s.baseline : { frames: {}, dayFrame: {} });
    const frame: Json = ((b.frames ??= {})[r.frame] ??= {});
    if (r.wake) frame.wake = r.wake;
    if (r.sleep) frame.sleep = r.sleep;
    const school = (frame.anchors ?? []).find((a: Json) => a.role === 'block' && a.end);
    if (school && r.schoolStart) school.at = r.schoolStart;
    if (school && r.schoolEnd) school.end = r.schoolEnd;
    return b;
  };
  return {
    name: `the ${r.frame} frame`, want: change(sched).frames[r.frame],
    own: s => s.baseline?.frames?.[r.frame],
    patch: s => ({ baseline: change(s) }),
    proof: stored => {
      const f: Json = stored.baseline?.frames?.[r.frame] ?? {}, observed = `wake ${f.wake ?? '?'}, sleep ${f.sleep ?? '?'}`;
      const checks = (['wake', 'sleep'] as const).filter(k => r[k]).map(k => ({ good: f[k] === r[k], text: `${k} ${f[k] === r[k] ? '✓' : '✗'} (${f[k] ?? '?'})` }));
      return checks.length
        ? { verified: checks.every(c => c.good), reason: `${r.frame} frame ${checks.map(c => c.text).join(', ')}`, observed }
        : { verified: false, reason: 'no window field to set — pass wake and/or sleep', observed: '' };
    },
  };
}

function activityEdit(r: Extract<EditRequest, { kind: 'activity' }>, sched: OttoScheduleV2): Edit {
  const label = String(r.label ?? '').trim(), detail = r.detail?.trim();
  if (!label) throw new Error('Give it a name.');
  if (!Array.isArray(r.days) || !r.days.length || r.days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error('Pick at least one day.');
  if (r.at !== 'varies' && hhmmToMin(r.at) === null) throw new Error('Pick a time, or say it varies.');
  const was = r.id === undefined ? undefined : fixtures(sched).find(f => f.id === r.id);
  if (r.id !== undefined && !was) throw new Error('That activity is no longer on the schedule.');
  let id = r.id ?? slugify(label);
  for (let n = 2; !was && fixtures(sched).some(f => f.id === id); n++) id = `${slugify(label)}-${n}`;
  const next: Json = { ...(was ? structuredClone(was) : { id, kind: 'sport', tag: 'activity' }), label, at: r.at, duration: r.duration && r.duration >= 5 ? Math.round(r.duration) : r.duration ? 5 : 60 };
  next.recur = { ...next.recur, days: r.days };
  if (detail) next.detail = detail; else delete next.detail;
  const own = (s: OttoScheduleV2) => fixtures(s).find(f => f.id === id);
  return {
    name: label, own, want: next,
    patch: s => ({ fixtures: own(s) ? fixtures(s).map(f => f.id === id ? next : f) : [...fixtures(s), next] }),
    proof: stored => own(stored)?.label === label
      ? { verified: true, reason: `${label} is on Otto's stored schedule.`, observed: '' }
      : { verified: false, reason: `Otto's stored schedule doesn't show ${label}.`, observed: '' },
  };
}

/** `as` names the entry as the caller's own: its id, source or label. */
export function planEdit(r: EditRequest, sched: OttoScheduleV2 = {}, as: Partial<OneOff> = {}): Edit {
  const mine = (o: OneOff): OneOff => ({ ...o, ...as });
  switch (r.kind) {
    case 'day_off': return putOneOff(mine(buildDayOff(r.date)), { kind: 'absent', date: r.date, ...SCHOOL });
    case 'half_day': return putOneOff(mine(buildHalfDay(r.date, r)), { kind: 'bounds', date: r.date, ...SCHOOL, start: r.start, end: r.end });
    case 'add': {
      const block = buildBlock({ label: r.label, at: r.at, duration: r.duration, kind: r.blockKind, detail: r.detail });
      const oneoff = mine(buildInsert(r.date, block));
      return putOneOff(oneoff, { kind: 'present', date: r.date, id: block.id, oneoffId: oneoff.id, label: r.label, start: r.at });
    }
    case 'cancel':
      // Otto ignores a one-off cancel of a weekly activity: it comes off one day by skipping that week's
      if (fixtures(sched).some(f => f.id === r.id)) return planEdit({ kind: 'occurrence', date: r.date, fixtureId: r.id, label: r.label, skip: true }, sched);
      return putOneOff(mine(buildCancel(r.date, { id: r.id }, r.label ? `Cancel ${r.label}` : undefined)), { kind: 'absent', date: r.date, id: r.id, label: r.label });
    case 'note': {
      const note = mine(buildNote(r.date, r.label, r.scope));
      return putOneOff(note, stored => ({ ...noteStored(oneOffs(stored), note), observed: notesOn(oneOffs(stored), note.date) }));
    }
    case 'remove': {
      const entry = oneOffs(sched).find(o => o.id === r.id);
      if (!entry) throw new Error('That entry is no longer on the schedule.');
      return dropOneOff(entry);
    }
    case 'occurrence': return putOccurrence(buildOccurrence(r), r.label ?? fixtures(sched).find(f => f.id === r.fixtureId)?.label ?? r.fixtureId);
    case 'restore': return dropOccurrence(r, r.onDay ? { kind: 'present', date: r.date, id: r.fixtureId, label: r.label } : undefined);
    case 'frame': return frameEdit(r, sched);
    case 'activity': return activityEdit(r, sched);
    case 'remove_activity': {
      const own = (s: OttoScheduleV2) => fixtures(s).find(f => f.id === r.id), name = own(sched)?.label ?? r.id;
      return {
        name, own, want: undefined, patch: s => ({ fixtures: fixtures(s).filter(f => f.id !== r.id) }),
        proof: stored => own(stored) ? { verified: false, reason: `${name} is still on Otto's stored schedule.`, observed: '' } : { verified: true, reason: `${name} is off Otto's schedule.`, observed: '' },
      };
    }
    default: throw new Error(`Unknown change "${(r as { kind?: unknown }).kind}".`);
  }
}
