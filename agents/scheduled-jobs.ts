// Every scheduled function of every agent is made with `scheduledJob`, which keeps how its last run ended. The agent's
// status report carries one part per job (`job:<name>`), and Life shows them and tells the operator when one breaks.
//
// A job is broken when its last run failed or when it hasn't run for longer than its own schedule allows. Most jobs catch
// their own errors, so that one bad step doesn't stop the next, and Cloud Scheduler then sees a success. A job says so with
// `jobFailed`. Leave it out for one bad item among many, and for what another part of the report already covers (a feed, the
// Gmail sign-in): one fault is told once.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { onSchedule, type ScheduledEvent, type ScheduleOptions } from 'firebase-functions/v2/scheduler';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A job that keeps succeeding is written down this often, not at every run. */
export const STAMP_MS = 5 * MIN;
/** A job that runs at least this rarely is broken after one failure. A more frequent one gets another try first. */
export const RARE_MS = 12 * HOUR;
/** How long a frequent job must have been failing. Longer than STAMP_MS, so a success on another instance clears it in time. */
export const FAILING_MS = 10 * MIN;
/** No scheduled function may run longer than an hour. */
export const UNFINISHED_MS = 65 * MIN;
export const JOB_PREFIX = 'job:';

export interface JobPart { id: string; category: 'service'; status: 'green' | 'yellow' | 'red'; detail: string; checkedAt: string }
/** Times are milliseconds. `watchedSince` is when a report first found no run, so a new job isn't late from the start. */
export interface JobRecord { watchedSince?: number; startedAt?: number; lastRunAt?: number; ok?: boolean; failures?: number; failingSince?: number | null; error?: string | null }

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function values(field: string, low: number, high: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const [range, step] = part.split('/');
    const [from, to] = range === '*' ? [low, high] : range.includes('-') ? range.split('-').map(Number) : [Number(range), step ? high : Number(range)];
    for (let v = from; v <= to; v += Number(step ?? 1)) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** The longest time between two runs of a schedule, in either form Cloud Scheduler takes. */
export function longestGapMs(schedule: string): number {
  const every = /^every (\d+) (minutes?|mins?|hours?)$/i.exec(schedule);
  if (every) return Number(every[1]) * (/^h/i.test(every[2]) ? HOUR : MIN);
  const daily = /^every (\w+) \d\d:\d\d$/i.exec(schedule);
  if (daily && daily[1].toLowerCase() === 'day') return DAY;
  if (daily && DAYS.includes(daily[1].toLowerCase())) return 7 * DAY;

  const cron = schedule.trim().split(/\s+/);
  if (cron.length !== 5 || cron.some((f) => !/^[\d*,/-]+$/.test(f))) throw new Error(`Unknown schedule: ${schedule}`);
  const [minutes, hours, dates, months] = [values(cron[0], 0, 59), values(cron[1], 0, 23), values(cron[2], 1, 31), values(cron[3], 1, 12)];
  const weekdays = values(cron[4], 0, 7).map((d) => d % 7);
  const times = hours.flatMap((h) => minutes.map((m) => h * HOUR + m * MIN));
  const runs: number[] = [];
  for (let day = Date.UTC(2027, 0, 1), i = 0; i < 800; i++, day += DAY) {
    const d = new Date(day), onDate = dates.includes(d.getUTCDate()), onDay = weekdays.includes(d.getUTCDay());
    if (months.includes(d.getUTCMonth() + 1) && (cron[2] === '*' || cron[4] === '*' ? onDate && onDay : onDate || onDay)) runs.push(day);
  }
  if (!runs.length || !times.length) throw new Error(`Unknown schedule: ${schedule}`);
  const within = times.slice(1).map((t, i) => t - times[i]);
  const across = runs.slice(1).map((d, i) => d + times[0] - runs[i] - times[times.length - 1]);
  return Math.max(...within, ...across);
}

const span = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** One job's part of the report. */
export function jobPart(name: string, schedule: string, rec: JobRecord, nowMs: number): JobPart {
  const part = (status: JobPart['status'], detail: string): JobPart => ({ id: `${JOB_PREFIX}${name}`, category: 'service', status, detail, checkedAt: new Date(nowMs).toISOString() });
  const gap = longestGapMs(schedule), grace = Math.min(3 * HOUR, Math.max(15 * MIN, gap / 2));
  const { lastRunAt, startedAt, failingSince } = rec;

  if (startedAt && startedAt > (lastRunAt ?? 0) && nowMs - startedAt > UNFINISHED_MS) return part('red', `Started ${span(nowMs - startedAt)} ago and never finished`);
  const since = lastRunAt ?? rec.watchedSince ?? nowMs;
  if (nowMs - since > gap + grace) return part('red', `Hasn't run for ${span(nowMs - since)}. It should run at least every ${span(gap)}`);
  if (!lastRunAt) return part('green', "Hasn't been due yet");
  if (rec.ok !== false) return part('green', `Ran ${span(nowMs - lastRunAt)} ago`);

  const why = rec.error || 'no reason given', failures = rec.failures ?? 1;
  const broken = gap >= RARE_MS || (failures >= 2 && nowMs - (failingSince ?? nowMs) >= FAILING_MS);
  if (!broken) return part('yellow', `Its last run failed ${span(nowMs - lastRunAt)} ago and it will try again: ${why}`);
  return part('red', failures > 1 && failingSince ? `Failing for ${span(nowMs - failingSince)}: ${why}` : `Failed ${span(nowMs - lastRunAt)} ago: ${why}`);
}

const reason = (err: unknown): string => String((err as Error)?.message ?? err);
const problemsOfThisRun = new AsyncLocalStorage<string[]>();

/** Marks the scheduled run this is called in as failed and lets it go on. Outside a scheduled run it does nothing. */
export function jobFailed(step: string, err?: unknown): void {
  problemsOfThisRun.getStore()?.push(err === undefined ? step : `${step}: ${reason(err)}`);
}

export interface JobStore {
  db(): Firestore;
  doc(name: string): DocumentReference;
  /** Runs after each run is written down. */
  afterRun?(): Promise<void>;
}

/** One per agent. */
export function scheduledJobs(store: JobStore) {
  const jobs = new Map<string, string>();
  const okWritten = new Map<string, number>();

  async function started(name: string): Promise<void> {
    if (longestGapMs(jobs.get(name)!) >= HOUR) await store.doc(name).set({ startedAt: Date.now() }, { merge: true });
  }

  async function ended(name: string, problems: string[]): Promise<void> {
    const at = Date.now();
    if (!problems.length) {
      if (at - (okWritten.get(name) ?? 0) < STAMP_MS) return;
      await store.doc(name).set({ lastRunAt: at, ok: true, failures: 0, failingSince: null, error: null }, { merge: true });
      okWritten.set(name, at);
      return;
    }
    okWritten.delete(name);
    await store.db().runTransaction(async (tx) => {
      const prev = (await tx.get(store.doc(name))).data() as JobRecord | undefined;
      tx.set(store.doc(name), { lastRunAt: at, ok: false, failures: (prev?.failures ?? 0) + 1, failingSince: prev?.failingSince ?? at, error: problems.join('; ') }, { merge: true });
    });
  }

  // Keeping the record must never stop or fail the job itself.
  const quietly = (name: string, work: Promise<void> | undefined) => Promise.resolve(work).catch((err) => logger.warn('scheduled job: its record was not kept', { name, err: reason(err) }));

  /** `onSchedule`, kept track of. `name` is the name it is exported by. */
  function scheduledJob(name: string, options: ScheduleOptions, body: (event: ScheduledEvent) => Promise<void> | void) {
    if (jobs.has(name)) throw new Error(`Two scheduled jobs are named ${name}`);
    longestGapMs(String(options.schedule)); // a schedule it can't read stops the build, not the watching
    jobs.set(name, String(options.schedule));
    return onSchedule(options, async (event) => {
      const problems: string[] = [];
      await quietly(name, started(name));
      try {
        await problemsOfThisRun.run(problems, async () => { await body(event); });
      } catch (err) {
        problems.push(reason(err));
        throw err;
      } finally {
        await quietly(name, ended(name, problems));
        await quietly(name, store.afterRun?.());
      }
    });
  }

  /** Every job, for the agent's status report. */
  async function jobParts(nowMs = Date.now()): Promise<JobPart[]> {
    const names = [...jobs.keys()].sort();
    if (!names.length) return [];
    const snaps = await store.db().getAll(...names.map(store.doc));
    return Promise.all(names.map(async (name, i) => {
      const rec = (snaps[i].data() ?? {}) as JobRecord;
      if (!snaps[i].exists) await snaps[i].ref.set({ watchedSince: nowMs }, { merge: true });
      return jobPart(name, jobs.get(name)!, rec, nowMs);
    }));
  }

  return { scheduledJob, jobParts };
}
