import * as logger from 'firebase-functions/logger';
import { getCalendarApi } from '../gmail/auth';
import { db, admin } from '../firestore/admin';
import { exchangeApiKey } from '../exchange/key';
import { EXCHANGE_URL, hasExchange } from '../exchange/url';
import { zone } from '../profile/settings';
import { addDays, isWorkingDate, workWeekStart, type DayKey } from '../profile/working-days';
import { localDateOf, wallToUTC } from '../calendar/wall-time';
import { getSchedulePreferences } from '../preferences/store';
import { getStatusMaps, isFinished } from '../clickup/statuses';

export { EXCHANGE_URL };
const THROTTLE_MS  = 60 * 60 * 1000;

export interface WorkWeekPayload {
  weekOf:               string;
  calendarFill:         number;
  ticketCreationRate:   number;
  ticketCompletionRate: number;
  emailVolume:          number;
  transcriptActivity:   number;
  busynessScore:        number;
  forecastNote?:        string;
}

const EXCHANGE_MAX_ATTEMPTS = 3;
const FORECAST_NOTE_CAP     = 500;

export function _isRetriableExchangeFailure(status: number | null, errMsg = ''): boolean {
  if (status !== null) return status >= 500 || status === 429;
  return /socket hang up|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket disconnected|TLS connection|network socket|fetch failed|network/i.test(errMsg);
}

export function _exchangeBackoffMs(attempt: number): number {
  return 300 * Math.pow(2, attempt);
}

export function _capForecastNote(note: string | undefined, cap = FORECAST_NOTE_CAP): string | undefined {
  if (note === undefined) return undefined;
  return note.length > cap ? note.slice(0, cap - 1) + '…' : note;
}

export interface ExchangePostResult {
  ok: boolean; status: number | null; error?: string; attempts: number;
  body?: { commandId?: string; status?: string; reply?: unknown };
}

async function _readJsonBody(res: Response): Promise<ExchangePostResult['body']> {
  try {
    if (typeof res.text !== 'function') return undefined;
    const parsed = JSON.parse(await res.text());
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function _postCommandWithRetry(
  body:   unknown,
  apiKey: string,
  opts:   { attempts?: number; url?: string; doFetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {},
): Promise<ExchangePostResult> {
  const attempts = opts.attempts ?? EXCHANGE_MAX_ATTEMPTS;
  const url      = opts.url ?? `${EXCHANGE_URL}/postCommand`;
  const doFetch  = opts.doFetch ?? fetch;
  const sleep    = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  let lastStatus: number | null = null;
  let lastErr = '';

  for (let i = 0; i < attempts; i++) {
    try {
      const res = await doFetch(url, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'x-swarm-api-key': apiKey, 'x-rupert-run-mode': 'production' },
        body:    JSON.stringify(body),
        ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
      });
      if (res.ok) {
        const json = await _readJsonBody(res);
        return { ok: true, status: res.status, attempts: i + 1, ...(json ? { body: json } : {}) };
      }
      lastStatus = res.status;
      lastErr    = await res.text().catch(() => '');
      if (!_isRetriableExchangeFailure(res.status, lastErr) || i === attempts - 1) {
        return { ok: false, status: res.status, error: lastErr, attempts: i + 1 };
      }
    } catch (err: any) {
      lastStatus = null;
      lastErr    = String(err?.message ?? err);
      if (!_isRetriableExchangeFailure(null, lastErr) || i === attempts - 1) {
        return { ok: false, status: null, error: lastErr, attempts: i + 1 };
      }
    }
    await sleep(_exchangeBackoffMs(i));
  }
  return { ok: false, status: lastStatus, error: lastErr, attempts };
}

export async function _recordExchangeHealth(result: ExchangePostResult, type = 'WORK_WEEK_UPDATE'): Promise<void> {
  try {
    const entry = {
      at:       admin.firestore.Timestamp.now(),
      ok:       result.ok,
      status:   result.status,
      attempts: result.attempts,
      error:    result.error ? result.error.slice(0, 200) : null,
    };
    await db.collection('swarm').doc('state').set({ lastExchangePost: entry, exchangePostsByType: { [type]: entry } }, { merge: true });
  } catch {  }
}

export async function postWorkWeekUpdate(payload: WorkWeekPayload): Promise<void> {
  const apiKey = await exchangeApiKey().catch(() => '');
  if (!apiKey) {
    logger.warn('SWARM_API_KEY not set — skipping swarm exchange update');
    return;
  }
  const idempotencyKey = `work-week-${payload.weekOf}-${Date.now()}`;
  const safePayload    = { ...payload, forecastNote: _capForecastNote(payload.forecastNote) };

  const result = await _postCommandWithRetry(
    { type: 'WORK_WEEK_UPDATE', idempotencyKey, payload: safePayload },
    apiKey,
  );

  if (result.ok) {
    logger.info('Swarm exchange work week update posted', {
      weekOf:        payload.weekOf,
      busynessScore: payload.busynessScore,
      calendarFill:  payload.calendarFill,
      attempts:      result.attempts,
    });
  } else {
    logger.error('Swarm exchange postCommand failed after retries', {
      status: result.status, error: result.error, attempts: result.attempts,
    });
  }
  await _recordExchangeHealth(result);
}

function computeBusynessScore(data: {
  calendarFill:         number;
  ticketCreationRate:   number;
  ticketCompletionRate: number;
  emailVolume:          number;
}): number {
  const calendarComponent = data.calendarFill * 40;
  const ticketBacklog     = Math.max(0, Math.min((data.ticketCreationRate - data.ticketCompletionRate) / 10, 1)) * 20;
  const emailComponent    = Math.min(data.emailVolume / 100, 1) * 20;
  const baseLoad          = 20;
  return Math.min(Math.round(calendarComponent + ticketBacklog + emailComponent + baseLoad), 100);
}

function hourOn(date: string, hour: number): number {
  const [y, m, d] = date.split('-').map(Number);
  return wallToUTC(y, m, d, hour, 0, zone).getTime();
}

async function computeCalendarFill(
  weekOf: string,
  workingDays: readonly DayKey[],
): Promise<{ fill: number; meetingCount: number }> {
  try {
    const calendar  = getCalendarApi();
    const dates     = Array.from({ length: 7 }, (_, i) => addDays(weekOf, i)).filter(date => isWorkingDate(date, workingDays));
    const timeMin   = new Date(hourOn(weekOf, 0)).toISOString();
    const timeMax   = new Date(hourOn(dates[dates.length - 1], 23)).toISOString();

    const res = await _listEventsWithRetry(calendar, {
      calendarId:   'primary',
      timeMin,
      timeMax,
      singleEvents: true,
      orderBy:      'startTime',
      maxResults:   200,
    });

    const WORK_MINUTES = dates.length * 9 * 60;
    let blockedMs    = 0;
    let meetingCount = 0;

    for (const evt of res.data.items ?? []) {
      if (evt.status === 'cancelled' || !evt.start?.dateTime) continue;
      meetingCount++;
      const evtStart = new Date(evt.start.dateTime).getTime();
      const evtEnd   = new Date(evt.end?.dateTime ?? evt.start.dateTime).getTime();

      for (const date of dates) {
        const wdS    = hourOn(date,  9);
        const wdE    = hourOn(date, 18);
        const oS     = Math.max(evtStart, wdS);
        const oE     = Math.min(evtEnd,   wdE);
        if (oE > oS) blockedMs += oE - oS;
      }
    }

    const fill = Math.min(blockedMs / (WORK_MINUTES * 60_000), 1);
    return { fill: Math.round(fill * 100) / 100, meetingCount };
  } catch (err: any) {
    logger.warn('computeCalendarFill failed after retries — reporting 0 fill for this run', { err: err.message });
    return { fill: 0, meetingCount: 0 };
  }
}

async function _listEventsWithRetry(calendar: ReturnType<typeof getCalendarApi>, params: any, attempts = 3): Promise<any> {
  let lastErr: any;
  for (let i = 0; i < attempts; i++) {
    try {
      return await calendar.events.list(params);
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message ?? '');
      const transient = /socket hang up|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket disconnected|TLS connection|network socket/i.test(msg);
      if (!transient || i === attempts - 1) throw err;
      logger.info('computeCalendarFill: transient calendar error — retrying', { attempt: i + 1, err: msg });
      await new Promise(r => setTimeout(r, 300 * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

async function computeFirestoreMetrics(weekOf: string): Promise<{
  ticketCreationRate:   number;
  ticketCompletionRate: number;
  emailVolume:          number;
  transcriptActivity:   number;
}> {
  const weekStart = admin.firestore.Timestamp.fromMillis(hourOn(weekOf, 0));

  const [classSnap, completedSnap, transcriptSnap, maps] = await Promise.all([
    db.collection('classifications').where('timestamp', '>=', weekStart).get(),
    db.collection('clickupTasks').where('lastUpdated', '>=', weekStart).get(),
    db.collection('transcriptPushLog').where('pushedAt', '>=', weekStart).get(),
    getStatusMaps(),
  ]);

  const emailVolume        = classSnap.size;
  const ticketCreationRate = classSnap.docs.filter(d => d.data().action === 'create').length;

  const doneStatuses       = new Set(['complete', 'closed', 'done', 'completed']);
  const ticketCompletionRate = completedSnap.docs.filter(d => {
    const { listId, status } = d.data();
    const meanings = maps.get(listId);
    return meanings ? isFinished(meanings, status) : doneStatuses.has((status ?? '').toLowerCase());
  }).length;

  const transcriptActivity = transcriptSnap.size;

  return { ticketCreationRate, ticketCompletionRate, emailVolume, transcriptActivity };
}

function buildForecastNote(data: {
  meetingCount:         number;
  ticketCreationRate:   number;
  ticketCompletionRate: number;
  emailVolume:          number;
  transcriptActivity:   number;
}): string {
  const parts: string[] = [];
  if (data.meetingCount > 0)        parts.push(`${data.meetingCount} meeting${data.meetingCount !== 1 ? 's' : ''} on calendar`);
  const backlog = data.ticketCreationRate - data.ticketCompletionRate;
  if (backlog > 0)                  parts.push(`${backlog} net new ticket${backlog !== 1 ? 's' : ''} in backlog`);
  else if (backlog < 0)             parts.push(`${Math.abs(backlog)} more tickets closed than opened`);
  if (data.transcriptActivity > 0)  parts.push(`${data.transcriptActivity} transcript item${data.transcriptActivity !== 1 ? 's' : ''} processed`);
  if (data.emailVolume > 50)        parts.push(`high email volume (${data.emailVolume} processed)`);
  return parts.length > 0 ? parts.join(', ') : 'Normal week';
}

async function shouldPostUpdate(): Promise<boolean> {
  try {
    const doc = await db.collection('swarm').doc('state').get();
    const last = (doc.data()?.lastWorkWeekUpdateAt) as admin.firestore.Timestamp | undefined;
    return !last || (Date.now() - last.toMillis() > THROTTLE_MS);
  } catch {
    return true;
  }
}

async function markPosted(): Promise<void> {
  await db.collection('swarm').doc('state').set(
    { lastWorkWeekUpdateAt: admin.firestore.Timestamp.now() },
    { merge: true }
  );
}

export async function buildAndPostWorkWeekUpdate(): Promise<void> {
  if (!hasExchange) return;
  if (!process.env.SWARM_API_KEY) {
    logger.warn('SWARM_API_KEY not set — skipping swarm exchange update');
    return;
  }

  if (!(await shouldPostUpdate())) {
    logger.info('Swarm exchange update throttled — posted recently, skipping');
    return;
  }

  const { workingDays } = await getSchedulePreferences();
  const weekOf = workWeekStart(localDateOf(new Date(), zone), workingDays);

  const [{ fill: calendarFill, meetingCount }, firestoreMetrics] = await Promise.all([
    computeCalendarFill(weekOf, workingDays),
    computeFirestoreMetrics(weekOf),
  ]);

  const { ticketCreationRate, ticketCompletionRate, emailVolume, transcriptActivity } = firestoreMetrics;
  const busynessScore = computeBusynessScore({ calendarFill, ticketCreationRate, ticketCompletionRate, emailVolume });
  const forecastNote  = buildForecastNote({ meetingCount, ticketCreationRate, ticketCompletionRate, emailVolume, transcriptActivity });

  await postWorkWeekUpdate({
    weekOf,
    calendarFill,
    ticketCreationRate,
    ticketCompletionRate,
    emailVolume,
    transcriptActivity,
    busynessScore,
    forecastNote,
  });

  await markPosted();
}
