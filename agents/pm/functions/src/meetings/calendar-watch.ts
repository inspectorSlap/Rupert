import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import type { calendar_v3 } from 'googleapis';
import { getCalendarApi } from '../gmail/auth';
import { db } from '../firestore/admin';
import { isOperatorEmail } from '../platform/operator-identity';
import { settings } from '../profile/settings';

export const CALENDAR_WEBHOOK_URL = settings.deployment.calendarWebhookUrl;
export const WATCH_DOC = 'meetingWatch/calendar';
export const MEETING_CHECKS = 'meetingChecks';
const CHANNEL_TTL_SEC = 7 * 24 * 60 * 60;
const RENEW_WHEN_UNDER_MS = 2 * 24 * 60 * 60 * 1000;
const INITIAL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
const SYNC_LEASE_MS = 60_000;
/** Google holds a queued check for 30 days at most. A later meeting is queued by the daily run once it is this near. */
const QUEUE_AHEAD_MS = 28 * 24 * 60 * 60 * 1000;

export interface WatchState {
  channelId?:   string;
  resourceId?:  string;
  token?:       string;
  expirationMs?: number;
  syncToken?:   string | null;
  lease?:       { owner: string; until: number } | null;
}

export interface MeetingCheck {
  eventId:      string;
  iCalUID?:     string | null;
  title:        string;
  startMs:      number;
  endMs:        number;
  attendees:    Array<{ email: string; name?: string | null }>;
  organizerEmail?: string | null;
  status:       'scheduled' | 'cancelled' | 'checking' | 'done';
  outcome?:     MeetingOutcome | null;
  wisprMeetingId?: string | null;
  queuedAtMs?:  number;
  updatedAtMs:  number;
}

export interface MeetingOutcome {
  recorded:      boolean;
  summary:       boolean;
  transcript:    boolean;
  draftId?:      string | null;
  draftError?:   string | null;
  triage?:       { ticketWorthy: boolean; reason: string; lists: string[] } | null;
  triageError?:  string | null;
  note?:         string | null;
  checkedAtMs:   number;
}

export const meetingKey = (eventId: string) => createHash('sha256').update(eventId).digest('hex').slice(0, 32);

const ROOM = /@resource\.calendar\.google\.com$/i;

export function toMeetingCheck(evt: calendar_v3.Schema$Event, nowMs: number): MeetingCheck | null {
  if (!evt.id || evt.status === 'cancelled') return null;
  const start = evt.start?.dateTime, end = evt.end?.dateTime;
  if (!start || !end) return null;
  if (evt.extendedProperties?.private?.rupertHold === 'true') return null;
  if (evt.eventType && evt.eventType !== 'default') return null;
  const people = (evt.attendees ?? []).filter(a => a.email && !a.resource && !ROOM.test(a.email));
  const self = people.find(a => a.self || isOperatorEmail(a.email));
  if (self?.responseStatus === 'declined') return null;
  const others = people.filter(a => !a.self && !isOperatorEmail(a.email));
  if (!others.length) return null;
  return {
    eventId: evt.id, iCalUID: evt.iCalUID ?? null, title: evt.summary ?? '(No title)',
    startMs: Date.parse(start), endMs: Date.parse(end),
    attendees: others.map(a => ({ email: a.email!.toLowerCase(), name: a.displayName ?? null })),
    organizerEmail: evt.organizer?.email ?? null,
    status: 'scheduled', updatedAtMs: nowMs,
  };
}

export type EnqueueCheck = (key: string, endMs: number, attempt: number, runAtMs: number) => Promise<void>;

export async function applyCalendarChanges(
  events: calendar_v3.Schema$Event[], enqueue: EnqueueCheck, firstDelayMin: number, nowMs = Date.now(),
): Promise<{ queued: number; cancelled: number }> {
  let queued = 0, cancelled = 0;
  for (const evt of events) {
    if (!evt.id) continue;
    const ref = db.collection(MEETING_CHECKS).doc(meetingKey(evt.id));
    const meeting = toMeetingCheck(evt, nowMs);
    const runAtMs = Math.max(nowMs, (meeting?.endMs ?? 0) + firstDelayMin * 60_000);
    if (!meeting || runAtMs > nowMs + QUEUE_AHEAD_MS) {
      const existing = await ref.get();
      if (existing.exists && (existing.data() as MeetingCheck).status === 'scheduled') {
        await ref.update({ status: 'cancelled', updatedAtMs: nowMs });
        cancelled++;
      }
      continue;
    }
    if (meeting.endMs < nowMs - INITIAL_LOOKBACK_MS) continue;
    const queue = await db.runTransaction(async tx => {
      const prev = (await tx.get(ref)).data() as MeetingCheck | undefined;
      const waiting = prev?.status === 'scheduled' && !prev.queuedAtMs;
      if (prev && prev.endMs === meeting.endMs && prev.status !== 'cancelled' && !waiting) {
        tx.update(ref, { title: meeting.title, attendees: meeting.attendees, updatedAtMs: nowMs });
        return false;
      }
      if (prev?.status === 'done' && prev.endMs === meeting.endMs) return false;
      tx.set(ref, { ...meeting, outcome: null, wisprMeetingId: null });
      return true;
    });
    if (queue) {
      await enqueue(meetingKey(evt.id), meeting.endMs, 1, runAtMs);
      await ref.update({ queuedAtMs: nowMs });
      queued++;
    }
  }
  return { queued, cancelled };
}

/** Queues the meetings that have come near enough since they were put on the calendar. */
export async function queueUpcomingMeetings(enqueue: EnqueueCheck, firstDelayMin: number, nowMs = Date.now()): Promise<{ queued: number; cancelled: number }> {
  const calendar = getCalendarApi();
  const events: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  do {
    const res = await calendar.events.list({
      calendarId: 'primary', singleEvents: true, maxResults: 250, pageToken,
      timeMin: new Date(nowMs).toISOString(), timeMax: new Date(nowMs + QUEUE_AHEAD_MS).toISOString(),
    });
    events.push(...(res.data.items ?? []));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return applyCalendarChanges(events, enqueue, firstDelayMin, nowMs);
}

async function listChanges(syncToken: string | null): Promise<{ events: calendar_v3.Schema$Event[]; nextSyncToken: string }> {
  const calendar = getCalendarApi();
  const events: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  for (;;) {
    const res = await calendar.events.list({
      calendarId: 'primary', singleEvents: true, showDeleted: true, maxResults: 250, pageToken,
      ...(syncToken ? { syncToken } : { timeMin: new Date(Date.now() - INITIAL_LOOKBACK_MS).toISOString() }),
    });
    events.push(...(res.data.items ?? []));
    pageToken = res.data.nextPageToken ?? undefined;
    if (!pageToken) {
      if (!res.data.nextSyncToken) throw new Error('Calendar sync returned no sync token');
      return { events, nextSyncToken: res.data.nextSyncToken };
    }
  }
}

export async function syncCalendar(enqueue: EnqueueCheck, firstDelayMin: number): Promise<{ queued: number; cancelled: number } | 'busy'> {
  const ref = db.doc(WATCH_DOC);
  const owner = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const state = (await tx.get(ref)).data() as WatchState | undefined;
    if (state?.lease && state.lease.until > Date.now()) return null;
    tx.set(ref, { lease: { owner, until: Date.now() + SYNC_LEASE_MS } }, { merge: true });
    return { syncToken: state?.syncToken ?? null };
  });
  if (!claim) return 'busy';
  try {
    let page: Awaited<ReturnType<typeof listChanges>>;
    try {
      page = await listChanges(claim.syncToken);
    } catch (err: any) {
      if (claim.syncToken && (err?.code === 410 || err?.status === 410)) page = await listChanges(null);
      else throw err;
    }
    const result = await applyCalendarChanges(page.events, enqueue, firstDelayMin);
    await ref.set({ syncToken: page.nextSyncToken, lease: null }, { merge: true });
    logger.info('Meeting calendar synced', { changed: page.events.length, ...result });
    return result;
  } catch (err) {
    await ref.set({ lease: null }, { merge: true });
    throw err;
  }
}

export function verifyNotification(headers: Record<string, string | string[] | undefined>, state: WatchState | undefined): boolean {
  const h = (name: string) => String(headers[name] ?? '');
  return Boolean(state?.channelId && state.token) &&
    h('x-goog-channel-id') === state!.channelId && h('x-goog-channel-token') === state!.token;
}

export async function startCalendarWatch(enqueue: EnqueueCheck, firstDelayMin: number): Promise<WatchState> {
  const calendar = getCalendarApi();
  const ref = db.doc(WATCH_DOC);
  const previous = (await ref.get()).data() as WatchState | undefined;
  const channelId = randomUUID();
  const token = randomBytes(24).toString('hex');
  const res = await calendar.events.watch({
    calendarId: 'primary',
    requestBody: { id: channelId, type: 'web_hook', address: CALENDAR_WEBHOOK_URL, token, params: { ttl: String(CHANNEL_TTL_SEC) } },
  });
  const next: WatchState = {
    channelId, token, resourceId: res.data.resourceId ?? undefined,
    expirationMs: Number(res.data.expiration ?? Date.now() + CHANNEL_TTL_SEC * 1000),
  };
  await ref.set(next, { merge: true });
  if (previous?.channelId && previous.resourceId) {
    await calendar.channels.stop({ requestBody: { id: previous.channelId, resourceId: previous.resourceId } })
      .catch(err => logger.warn('Old calendar channel could not be stopped', { err: err?.message }));
  }
  if (!previous?.syncToken) await syncCalendar(enqueue, firstDelayMin);
  logger.info('Meeting calendar watch started', { expirationMs: next.expirationMs });
  return next;
}

export async function renewCalendarWatch(enqueue: EnqueueCheck, firstDelayMin: number): Promise<boolean> {
  const state = (await db.doc(WATCH_DOC).get()).data() as WatchState | undefined;
  if (state?.expirationMs && state.expirationMs - Date.now() > RENEW_WHEN_UNDER_MS) return false;
  await startCalendarWatch(enqueue, firstDelayMin);
  return true;
}
