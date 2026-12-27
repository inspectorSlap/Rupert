import { createHash, randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import { startOfDay } from '../calendar/wall-time';
import { addDays } from '../profile/working-days';
import { db } from '../firestore/admin';
import { getClickUpListsList, getSenderMap } from '../firestore/db';
import { DASHBOARD_URL } from '../config';
import { analyzeTranscript, type ListContext, type TranscriptAnalysis } from '../transcript/processor';
import { getOrCreateTranscriptAnalysis } from '../transcript/analysis-session';
import { getWisprMeeting, getWisprTranscript, searchWisprMeetings, withWispr, type WisprMeeting, type WisprMeetingListing } from '../wispr/meetings';
import { McpClient } from '../wispr/mcp-client';
import { MEETING_CHECKS, meetingKey, type MeetingCheck } from './calendar-watch';
import { numbersConflict, scoreTitle, titleWords } from './title-match';

export const TRANSCRIPT_RUNS = 'transcriptRuns';
const MAX_ANALYSIS_BYTES = 750_000;
const TITLES_LISTED = 200;                   // Wispr's largest page: every recording in the window, for its title

export type RunStatus = 'queued' | 'running' | 'ready' | 'failed';

export interface TranscriptRun {
  meetingId:   string;
  title:       string;
  startIso:    string | null;
  status:      RunStatus;
  requestedBy: string;
  createdAtMs: number;
  updatedAtMs: number;
  lists?:      Array<ListContext & { clickupListId: string }>;
  likelyListKeys?: string[];
  analysis?:   string;
  counts?:     { recommended: number; nearMiss: number; assigned: number; unassigned: number };
  error?:      string;
}

export const runLink = (runId: string) => `${DASHBOARD_URL}/#transcripts?run=${encodeURIComponent(runId)}`;

export interface MeetingLookup {
  meetingId?: string;
  query?: string;
  date?: string;
  /** The last of several was asked for ("the last planning call"), so the newest settles a tie. */
  latest?: boolean;
}

export type FoundMeeting =
  | { found: true; meeting: WisprMeetingListing; others: WisprMeetingListing[] }
  | { found: false; reason: string; candidates: WisprMeetingListing[] };

export function dayWindow(date: string, tz: string): { sinceIso: string; untilIso: string } {
  return { sinceIso: startOfDay(date, tz).toISOString(), untilIso: startOfDay(addDays(date, 1), tz).toISOString() };
}

const newestFirst = (a: WisprMeetingListing, b: WisprMeetingListing) => (b.startIso ?? '').localeCompare(a.startIso ?? '');

/** Meetings by how well their titles fit the words given, best first and newest first among equals; no fit, left out. */
function rankByTitle(query: string, meetings: WisprMeetingListing[]) {
  return meetings
    .map(meeting => ({ meeting, ...scoreTitle(query, meeting.title) }))
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score || newestFirst(a.meeting, b.meeting));
}

/**
 * The meeting the operator named. An id from an earlier answer wins. With no name, the newest recorded meeting
 * with a transcript. With a name, the title that fits it best; a meeting that recurs under one title gives
 * its newest. A summary or attendee that matches counts only when no title fits and it is the only one.
 * Anything less clear starts nothing: the candidates go back and the chat asks.
 */
export async function findMeeting(client: McpClient, lookup: MeetingLookup, tz: string, nowMs = Date.now()): Promise<FoundMeeting> {
  if (lookup.meetingId) {
    const m = await getWisprMeeting(client, lookup.meetingId);
    const listing: WisprMeetingListing = { meetingId: m.meetingId, title: m.title, startIso: m.startIso, endIso: m.endIso, hasTranscript: m.hasTranscript, finalized: m.finalized, excerpt: '' };
    return m.hasTranscript ? { found: true, meeting: listing, others: [] } : { found: false, reason: `"${m.title}" has no transcript in Wispr.`, candidates: [] };
  }
  const dated = !!lookup.date && /^\d{4}-\d{2}-\d{2}$/.test(lookup.date);
  const lastMonth = { sinceIso: new Date(nowMs - 30 * 86_400_000).toISOString(), untilIso: new Date(nowMs).toISOString() };
  const window = dated ? dayWindow(lookup.date!, tz) : lastMonth;
  const when = dated ? ` on ${lookup.date}` : ' in the last 30 days';
  const query = lookup.query?.trim() || undefined;

  if (!query) {
    const [newest, ...rest] = (await searchWisprMeetings(client, { ...window, limit: 10 })).filter(m => m.hasTranscript).sort(newestFirst);
    return newest ? { found: true, meeting: newest, others: rest.slice(0, 4) }
      : { found: false, reason: `No Wispr meeting with a transcript at all${when}.`, candidates: [] };
  }

  // Every recording in the window, not Wispr's matches: its search misses "T1deline" for "Tideline".
  const recordings = await searchWisprMeetings(client, { ...window, limit: TITLES_LISTED });
  const ranked = rankByTitle(query, recordings);
  const titled = ranked.map(r => r.meeting).filter(m => m.hasTranscript);
  if (ranked[0]?.strong) {
    const best = ranked.filter(r => r.score === ranked[0].score).map(r => r.meeting);
    const ready = best.filter(m => m.hasTranscript);
    // The meeting named isn't transcribed, and a weaker match is not what was asked for.
    if (!ready.length) return { found: false, reason: `"${best[0].title}" has no transcript in Wispr.`, candidates: titled.slice(0, 8) };
    const titles = new Set(ready.map(m => titleWords(m.title).join(' ')));
    if (titles.size === 1 || lookup.latest) {
      return { found: true, meeting: ready[0], others: titled.filter(m => m !== ready[0]).slice(0, 4) };
    }
    return { found: false, reason: `${ready.length} meetings${when} fit "${query}" equally well.`, candidates: ready.slice(0, 8) };
  }

  // No title fits, so what was said or who was there: "the call with Ana".
  const mentions = (await searchWisprMeetings(client, { query, ...window, limit: 10 })).filter(m => m.hasTranscript).sort(newestFirst);
  const full = mentions.filter(m => !m.partialMatch);
  // "Group 3" can be found in the summary of Group 2.
  if ((full.length === 1 || (full.length && lookup.latest)) && !numbersConflict(query, full[0].title)) {
    return { found: true, meeting: full[0], others: full.slice(1, 5) };
  }

  const candidates = [...titled, ...mentions];
  if (!mentions.length) {
    // Wispr gives its own title to a recording started outside the calendar. So a miss on the name still
    // offers what could have been meant: the same name on other days, then every recording with a
    // transcript on the day named (the last few days when none was). The chat asks.
    if (dated) {
      const month = await searchWisprMeetings(client, { ...lastMonth, limit: TITLES_LISTED });
      candidates.push(...rankByTitle(query, month).filter(r => r.strong && r.meeting.hasTranscript).map(r => r.meeting).slice(0, 5));
      candidates.push(...await searchWisprMeetings(client, { query, ...lastMonth, limit: 5 }));
    }
    const recentFrom = new Date(nowMs - 3 * 86_400_000).toISOString();
    candidates.push(...recordings.filter(m => dated || (m.startIso ?? '') >= recentFrom));
  }
  const seen = new Set<string>();
  const unique = candidates.filter(m => m.hasTranscript && !seen.has(m.meetingId) && seen.add(m.meetingId));
  const reason = titled.length || mentions.length
    ? `No Wispr meeting${when} is clearly the one called "${query}".`
    : `No Wispr meeting with a transcript matching "${query}"${when}.`;
  return { found: false, reason, candidates: unique.slice(0, 8) };
}

export async function startTranscriptRun(meeting: WisprMeetingListing, requestedBy: string, fresh = false): Promise<{ runId: string; existing: TranscriptRun | null }> {
  if (!fresh) {
    const prior = await db.collection(TRANSCRIPT_RUNS).where('meetingId', '==', meeting.meetingId).get();
    const live = prior.docs
      .map(d => ({ id: d.id, run: d.data() as TranscriptRun }))
      .filter(r => r.run.status !== 'failed')
      .sort((a, b) => b.run.createdAtMs - a.run.createdAtMs)[0];
    if (live) return { runId: live.id, existing: live.run };
  }
  const now = Date.now();
  const runId = `${now.toString(36)}-${createHash('sha256').update(meeting.meetingId + randomUUID()).digest('hex').slice(0, 10)}`;
  const run: TranscriptRun = {
    meetingId: meeting.meetingId, title: meeting.title, startIso: meeting.startIso,
    status: 'queued', requestedBy, createdAtMs: now, updatedAtMs: now,
  };
  await db.collection(TRANSCRIPT_RUNS).doc(runId).set(run);
  return { runId, existing: null };
}

export async function likelyListsFor(meeting: WisprMeeting, lists: Array<{ listKey: string; brandId: string }>): Promise<{ attendees: string[]; likely: string[] }> {
  let check: MeetingCheck | undefined;
  if (meeting.calendarId) check = (await db.collection(MEETING_CHECKS).doc(meetingKey(meeting.calendarId)).get()).data() as MeetingCheck | undefined;
  const emails = (check?.attendees ?? []).map(a => a.email.toLowerCase());
  const senders = emails.length ? await getSenderMap() : {};
  const brands = new Set(emails.map(e => senders[e]?.brand).filter(Boolean));
  const attendees = meeting.attendeeNames.length ? meeting.attendeeNames : (check?.attendees ?? []).map(a => a.name || a.email);
  return { attendees, likely: lists.filter(l => brands.has(l.brandId)).map(l => l.listKey) };
}

export interface RunDeps {
  transcript: (meetingId: string) => Promise<{ meeting: WisprMeeting; text: string }>;
  analyze:    typeof analyzeTranscript;
  notify:     (text: string) => Promise<void>;
}

export const defaultRunDeps = (notify: RunDeps['notify']): RunDeps => ({
  transcript: meetingId => withWispr(async client => ({
    meeting: await getWisprMeeting(client, meetingId),
    text:    await getWisprTranscript(client, meetingId),
  })),
  analyze: analyzeTranscript,
  notify,
});

export async function processTranscriptRun(runId: string, deps: RunDeps): Promise<RunStatus | 'skipped'> {
  const ref = db.collection(TRANSCRIPT_RUNS).doc(runId);
  const claimed = await db.runTransaction(async tx => {
    const cur = (await tx.get(ref)).data() as TranscriptRun | undefined;
    if (cur?.status !== 'queued') return null;
    tx.update(ref, { status: 'running', updatedAtMs: Date.now() });
    return cur;
  });
  if (!claimed) return 'skipped';

  try {
    const all = (await getClickUpListsList()).filter(l => l.clickupListId?.trim());
    if (!all.length) throw new Error('No ClickUp lists are configured, so there is nowhere to put tickets.');
    const lists = all.map(l => ({ listKey: l.id, listName: l.displayName ?? l.id, description: l.promptDescription ?? l.displayName ?? '', clickupListId: l.clickupListId.trim() }));

    const { meeting, text } = await deps.transcript(claimed.meetingId);
    const { attendees, likely } = await likelyListsFor(meeting, all.map(l => ({ listKey: l.id, brandId: l.brandId })));
    const analysis = await deps.analyze(text, lists.map(({ clickupListId: _id, ...l }) => l), {
      source: 'wispr', meetingTitle: meeting.title, attendees, likelyListKeys: likely,
    });

    const items = analysis.recommended;
    const assigned = lists.length === 1 ? items.length : items.filter(i => i.list).length;
    const counts = { recommended: items.length, nearMiss: analysis.nearMiss.length, assigned, unassigned: items.length - assigned };
    const encoded = JSON.stringify(analysis);
    if (Buffer.byteLength(encoded) > MAX_ANALYSIS_BYTES) throw new Error('The extracted review is too large to store.');
    await ref.update({ status: 'ready', lists, likelyListKeys: likely, analysis: encoded, counts, updatedAtMs: Date.now() });

    await deps.notify(readyNote(runId, claimed.title, counts, lists.length));
    return 'ready';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Transcript run failed', { runId, message });
    await ref.update({ status: 'failed', error: message.slice(0, 1000), updatedAtMs: Date.now() });
    await deps.notify(`⚠️ The ticket run for "${claimed.title}" failed: ${message.slice(0, 300)}`);
    return 'failed';
  }
}

export function readyNote(runId: string, title: string, counts: NonNullable<TranscriptRun['counts']>, listCount: number): string {
  const link = runLink(runId);
  if (!counts.recommended && !counts.nearMiss) return `📋 "${title}": the transcript had nothing to ticket. ${link}`;
  if (listCount > 1 && counts.recommended && !counts.assigned) {
    return `📋 "${title}": ${counts.recommended} item(s), but none is about a project with a ClickUp list. Review them and pick a list for any you want: ${link}`;
  }
  const extra = counts.unassigned ? ` (${counts.unassigned} with no list yet)` : '';
  const near = counts.nearMiss ? `, plus ${counts.nearMiss} near miss(es)` : '';
  return `📋 Tickets from "${title}" are ready for review: ${counts.recommended} item(s)${extra}${near}. ${link}`;
}

export async function openTranscriptRun(operatorUid: string, runId: string) {
  const run = (await db.collection(TRANSCRIPT_RUNS).doc(runId).get()).data() as TranscriptRun | undefined;
  if (!run) throw new HttpsError('not-found', 'No such ticket run.');
  if (run.status !== 'ready' || !run.analysis || !run.lists) {
    throw new HttpsError('failed-precondition', run.status === 'failed' ? `This run failed: ${run.error ?? 'unknown error'}` : 'This run is still working.');
  }
  const stored = JSON.parse(run.analysis) as TranscriptAnalysis;
  const session = await getOrCreateTranscriptAnalysis(operatorUid, `wispr-run:${runId}`, run.lists.map(l => l.clickupListId), async () => stored);
  return {
    ...session,
    run: { runId, title: run.title, startIso: run.startIso, lists: run.lists.map(({ clickupListId: _id, ...l }) => l), likelyListKeys: run.likelyListKeys ?? [] },
  };
}

export async function listTranscriptRuns(limit = 20) {
  const snap = await db.collection(TRANSCRIPT_RUNS).orderBy('createdAtMs', 'desc').limit(limit).get();
  return snap.docs.map(d => {
    const r = d.data() as TranscriptRun;
    return { runId: d.id, title: r.title, startIso: r.startIso, status: r.status, counts: r.counts ?? null, error: r.error ?? null, createdAtMs: r.createdAtMs };
  });
}
