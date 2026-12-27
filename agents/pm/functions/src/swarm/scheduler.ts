import * as logger from 'firebase-functions/logger';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { resolveEventTime, startOfDay } from '../calendar/wall-time';
import { findOpenSlots } from '../calendar/open-slots';
import { scoreSlots, selectWithSpread } from '../calendar/scorer';
import { getConfig } from '../firestore/config';
import { getSchedulePreferences } from '../preferences/store';
import { getClickUpListsMap } from '../firestore/db';
import { exchangeApiKey } from '../exchange/key';
import { EXCHANGE_URL, _recordExchangeHealth } from './exchange-client';
import { SchedulingRequestSchema, BookingConfirmSchema, TicketCreateSchema, parseSchedulingPayload, SchedulingRejected } from './scheduling-contract';
import { readBookingOptions, saveBookingProposal, requireBookingProposal } from './booking-proposals';
import { approveBooking, bookingId, runBookingOperation, type BookingProgress } from '../calendar/booking-operations';
import { zone } from '../profile/settings';

async function postToExchange(type: string, payload: Record<string, unknown>): Promise<boolean> {
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) { logger.warn('SWARM_API_KEY not set'); return false; }
  const idempotencyKey = `pm-${type.toLowerCase()}-${(payload.requestId as string)}-${type === 'SCHEDULING_OPTIONS' ? randomUUID() : Date.now()}`;
  try {
    const res = await fetch(`${EXCHANGE_URL}/postCommand`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
      body: JSON.stringify({ type, idempotencyKey, payload }),
    });
    const status = res.ok && type === 'SCHEDULING_OPTIONS'
      ? ((await res.json()) as { status?: string }).status
      : undefined;
    const ok = res.ok && (type !== 'SCHEDULING_OPTIONS' || status === 'accepted');
    const error = ok ? undefined : res.ok ? 'Exchange did not accept scheduling options' : (await res.text().catch(() => '')).slice(0, 200);
    if (!ok) logger.error('postToExchange failed', { type, status: res.status, error });
    await _recordExchangeHealth({ ok, status: res.status, attempts: 1, ...(error ? { error } : {}) }, type);
    return ok;
  } catch (err: any) {
    logger.error('postToExchange threw', { type, err: err?.message });
    await _recordExchangeHealth({ ok: false, status: null, error: String(err?.message ?? err), attempts: 1 }, type);
    return false;
  }
}

async function publishSchedulingOptions(options: Awaited<ReturnType<typeof saveBookingProposal>>): Promise<void> {
  if (!await postToExchange('SCHEDULING_OPTIONS', { ...options })) {
    throw new SchedulingRejected('Scheduling options were saved but delivery could not be confirmed', 503);
  }
}

export async function handleSchedulingRequest(input: unknown): Promise<void> {
  const payload = parseSchedulingPayload(SchedulingRequestSchema, input);
  const saved = await readBookingOptions(payload);
  if (saved) {
    await publishSchedulingOptions(saved);
    return;
  }
  const cfg      = await getConfig();

  logger.info('swarm scheduler: SCHEDULING_REQUEST received', {
    requestId:     payload.requestId,
    windowStart:   payload.windowStart,
    windowEnd:     payload.windowEnd,
    requestedTime: payload.requestedTime ?? '(none — will find slots)',
    durationMinutes: payload.durationMinutes,
    attendeeEmail:   payload.attendeeEmail || '(personal block)',
  });

  if (payload.requestedTime) {
    const start = _resolveRequestedTime(payload.windowStart, payload.requestedTime);
    if (start) {
      const end = new Date(start.getTime() + payload.durationMinutes * 60_000);
      const slotId = `slot_explicit_${payload.requestId.slice(-6)}`;
      const label  = start.toLocaleString('en-US', {
        timeZone: zone,
        weekday: 'short', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
      });

      logger.info('swarm scheduler: explicit time — skipping slot finder', {
        requestId: payload.requestId,
        start:     start.toISOString(),
        label,
      });

      const slots = [{ slotId, start: start.toISOString(), end: end.toISOString(), label, score: 1 }];
      await publishSchedulingOptions(await saveBookingProposal(payload, slots));
      return;
    }
    logger.warn('swarm scheduler: could not parse requestedTime — falling back to slot finder', {
      requestId:     payload.requestId,
      requestedTime: payload.requestedTime,
    });
  }

  const userPrefs = await getSchedulePreferences();

  const windowStart   = new Date(payload.windowStart + 'T00:00:00Z');
  const windowEnd     = new Date(payload.windowEnd   + 'T00:00:00Z');
  const calendarDays  = Math.round((windowEnd.getTime() - windowStart.getTime()) / 86_400_000);
  const searchDays    = Math.max(1, calendarDays + 1);

  const rawSlots = await findOpenSlots({
    durationMinutes: payload.durationMinutes,
    days:            searchDays,
    startAfter:      startOfDay(payload.windowStart, zone),
    workdayStart:    cfg.workdayStartHour ?? 9,
    workdayEnd:      cfg.workdayEndHour   ?? 18,
    maxSlots:        20,
  }, cfg.calendarMaxResultsSlots ?? 200);

  const scored   = scoreSlots(rawSlots, userPrefs, undefined, zone);
  const selected = selectWithSpread(scored, 5);

  logger.info('swarm scheduler: slots found', {
    requestId: payload.requestId,
    rawCount:  rawSlots.length,
    selected:  selected.map(s => ({ start: s.start, label: s.label, score: s.score })),
  });

  if (selected.length === 0) {
    await postToExchange('CLARIFICATION_NEEDED', {
      requestId: payload.requestId,
      field:     'windowEnd',
      question:  `No availability found between ${payload.windowStart} and ${payload.windowEnd}. Can the window be extended?`,
    });
    return;
  }

  const slots = selected.map((s, i) => ({
    slotId: `slot_${i}_${payload.requestId.slice(-6)}`,
    start:  s.start,
    end:    s.end,
    label:  s.label,
    score:  Math.round(s.score * 100) / 100,
  }));

  await publishSchedulingOptions(await saveBookingProposal(payload, slots));
  logger.info('swarm scheduler: SCHEDULING_OPTIONS posted', {
    requestId: payload.requestId,
    count:     slots.length,
    topSlot:   slots[0]?.label,
  });
}

function _resolveRequestedTime(windowStart: string, requestedTime: string): Date | null {
  requestedTime = requestedTime.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(requestedTime)) {
    const parsed = z.string().datetime({ offset: true }).safeParse(requestedTime);
    return parsed.success ? new Date(parsed.data) : null;
  }

  let hour: number;
  let min = 0;

  const hhmm = requestedTime.match(/^(\d{1,2}):(\d{2})$/);
  if (hhmm) {
    hour = parseInt(hhmm[1]);
    min  = parseInt(hhmm[2]);
  } else {
    const ampm = requestedTime.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (!ampm) return null;
    hour = parseInt(ampm[1]);
    if (hour < 1 || hour > 12) return null;
    min  = ampm[2] ? parseInt(ampm[2]) : 0;
    const meridiem = ampm[3].toLowerCase();
    if (meridiem === 'pm' && hour !== 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour  = 0;
  }

  if (hour > 23 || min > 59) return null;
  const wallTime = `${windowStart}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`;
  try { return resolveEventTime(wallTime, zone).instant; }
  catch { return null; }
}

export async function handleBookingConfirm(input: unknown): Promise<BookingProgress> {
  const payload = parseSchedulingPayload(BookingConfirmSchema, input);
  const attendeeEmails = [payload.attendeeEmail].filter(e => !!e);
  const attendeeLabel  = payload.attendeeName ?? payload.attendeeEmail;

  const title = payload.title
    ?? (attendeeLabel
      ? (payload.context ? `${payload.context} — ${attendeeLabel}` : `Meeting with ${attendeeLabel}`)
      : (payload.context ?? 'Focus Block'));

  const id = bookingId('swarm', payload.requestId);
  await approveBooking(id, bookingId('swarm-approval', JSON.stringify(payload)), {
    source: 'swarm',
    calendar: {
      title, startTime: payload.slotStart, endTime: payload.slotEnd, timeZone: 'UTC',
      attendees: attendeeEmails, description: payload.context,
    },
    zoom: 'none',
    swarm: { requestId: payload.requestId, attendeeEmail: payload.attendeeEmail },
  }, tx => requireBookingProposal(payload, tx));
  return runBookingOperation(id, true);
}

export async function handleTicketCreate(input: unknown): Promise<void> {
  const payload = parseSchedulingPayload(TicketCreateSchema, input);
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const listsMap = await getClickUpListsMap();
  let listDoc = payload.listKey ? listsMap[payload.listKey] : undefined;

  if (!listDoc && payload.listKey) {
    const needle = payload.listKey.toLowerCase().replace(/[^a-z0-9]/g, '');

    listDoc = Object.values(listsMap).find(l => {
      const keyNorm  = l.id.toLowerCase().replace(/[^a-z0-9]/g, '');
      const nameNorm = l.displayName.toLowerCase().replace(/[^a-z0-9]/g, '');
      return keyNorm.includes(needle) || nameNorm.includes(needle);
    });

    if (!listDoc) {
      const words = payload.listKey
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length > 2);
      listDoc = Object.values(listsMap).find(l => {
        const keyNorm  = l.id.toLowerCase().replace(/[^a-z0-9]/g, '');
        const nameNorm = l.displayName.toLowerCase().replace(/[^a-z0-9]/g, '');
        return words.some(w =>
          keyNorm === w ||
          keyNorm.includes(w) ||
          w.includes(keyNorm) ||
          nameNorm.includes(w)
        );
      });
    }

    if (listDoc) {
      logger.warn('handleTicketCreate: fuzzy list match', {
        requested: payload.listKey, resolved: listDoc.id,
      });
    }
  }

  if (!listDoc) {
    listDoc = Object.values(listsMap)[0];
    if (listDoc) {
      logger.warn('handleTicketCreate: list_key not found, using first list', {
        requested: payload.listKey ?? '(none)', resolved: listDoc.id,
      });
    }
  }

  if (!listDoc?.clickupListId) {
    throw new Error(`No ClickUp lists configured in PM — cannot create ticket`);
  }

  const res = await fetch(`https://api.clickup.com/api/v2/list/${listDoc.clickupListId}/task`, {
    method:  'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      name:        payload.title,
      description: payload.description ?? '',
      priority:    payload.priority ?? 3,
      tags:        payload.tags ?? [],
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp create task failed ${res.status}: ${text.slice(0, 300)}`);
  }

  const data    = await res.json() as any;
  const taskId  = data.id  as string;
  const taskUrl = data.url as string;

  await postToExchange('TICKET_CREATED', {
    requestId: payload.requestId,
    taskId,
    taskUrl,
    title: payload.title,
  });

  logger.info('swarm scheduler: ticket created', { requestId: payload.requestId, taskId, taskUrl });
}
