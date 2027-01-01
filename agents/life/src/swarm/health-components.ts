import { chosenWake } from '../signals/wake-sources';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';
import { hasExchange } from '../exchange/url';
import { loadExchangeChecks, summarizeExchange, exchangeComponent, type ExchangeSummary } from './exchange-health';
import { readLensHealth } from './lens-heartbeat';
import { probeAnthropic } from '../platform/model-policy';
import type { HealthComponent, HealthStatus } from './health-parts';
import { HERE } from '../platform/here';
import { localDay, sayWhen } from '../platform/local-time';

export type { HealthComponent, HealthStatus } from './health-parts';
export { rollup } from './health-parts';

export const CRITICAL_FEEDS = new Set(['ultrahuman', 'openweather', 'noaa-kp', 'noaa-bz', 'solar-wind']);
const FEED_LABEL: Record<string, string> = {
  ultrahuman: 'Ultrahuman ring feed', openweather: 'Weather feed', 'noaa-kp': 'Solar Kp feed', 'noaa-bz': 'Solar Bz feed',
  'solar-wind': 'Solar wind feed', 'noaa-xray': 'Solar x-ray feed', github: 'GitHub feed', 'ai-usage': 'Claude plan usage feed',
};

export const AI_USAGE_STALE_MIN = 24 * 60;

const mins = (fromIso: string | null | undefined, nowMs: number) => {
  const t = fromIso ? Date.parse(fromIso) : NaN;
  return Number.isFinite(t) ? Math.round((nowMs - t) / 60_000) : null;
};

export function feedComponent(f: { adapterId: string; status: string; error: string | null; at: string | null; everyMin: number | null; refused?: string[] }, nowMs: number): HealthComponent {
  const label = FEED_LABEL[f.adapterId] ?? `${f.adapterId} feed`;
  const age = mins(f.at, nowMs);
  const every = f.everyMin ?? null;
  const aiUsage = f.adapterId === 'ai-usage';
  const stalled = aiUsage ? age == null || age > AI_USAGE_STALE_MIN : age != null && every != null && age > Math.max(3 * every, every + 10);
  let status: HealthStatus = 'green';
  let detail = `${label}: last poll ok${age != null ? `, ${age}m ago` : ''}`;
  if (f.status === 'error') { status = 'red'; detail = `${label}: last poll failed — ${f.error ?? 'no reason given'}`; }
  else if (stalled) { status = 'red'; detail = aiUsage ? `${label}: no post in over ${AI_USAGE_STALE_MIN / 60}h` : `${label}: no poll for ${age}m (expected every ${every}m)`; }
  else if (f.status === 'empty') { status = 'yellow'; detail = `${label}: ${f.error ?? 'last poll came back empty'}`; }
  if (status === 'red' && !CRITICAL_FEEDS.has(f.adapterId)) status = 'yellow';
  // Any feed: a refused key never mends itself, and the poll looks fine without it.
  if (f.refused?.length) { status = 'red'; detail = `${label}: the key for ${f.refused.join(' and ')} is refused, so that work is missing`; }
  return { id: `feed:${f.adapterId}`, category: 'connection', status, detail, checkedAt: new Date(nowMs).toISOString() };
}

export function briefComponent(b: { date: string | null; deliverOk: boolean | null; deliverReason: string | null; failedPhases: string[]; wakeStatus: string | null; wakeError: string | null; missed?: string[] }, nowMs: number): HealthComponent {
  const checkedAt = new Date(nowMs).toISOString();
  if (b.missed?.length) return { id: 'morning_brief', category: 'service', status: 'yellow', detail: `Morning brief: MISSED for ${b.missed.join(', ')} (an armed sleep with no brief)${b.date ? `; last delivered ${b.date}` : ''}`, checkedAt };
  if (!b.date) return { id: 'morning_brief', category: 'service', status: 'green', detail: 'Morning brief: none yet', checkedAt };
  if (b.wakeStatus === 'failed') return { id: 'morning_brief', category: 'service', status: 'red', detail: `Morning brief ${b.date}: the wake run failed — ${b.wakeError ?? 'no reason'}`, checkedAt };
  if (b.deliverOk === false) return { id: 'morning_brief', category: 'service', status: 'red', detail: `Morning brief ${b.date}: the push failed — ${b.deliverReason ?? 'no reason'}`, checkedAt };
  if (b.failedPhases.length) return { id: 'morning_brief', category: 'service', status: 'yellow', detail: `Morning brief ${b.date}: delivered with failed step(s): ${b.failedPhases.join(', ')}`, checkedAt };
  return { id: 'morning_brief', category: 'service', status: 'green', detail: `Morning brief ${b.date}: delivered`, checkedAt };
}

const etClock = (iso: string) => sayWhen(iso, HERE, 'weekday-time');

export const WAKE_OVERDUE_MIN = 180;
export function wakeComponent(x: { sessionDate: string | null; endTime: string | null; totalMin: number | null; wakeConfirmedEnd: string | null; armMin: number; phoneStepsAt: string | null; countsSteps?: boolean }, nowMs: number): HealthComponent {
  const checkedAt = new Date(nowMs).toISOString();
  const base = { id: 'wake', category: 'service' as const, checkedAt };
  if (!x.sessionDate || !x.endTime) return { ...base, status: 'green', detail: 'Wake: no completed sleep on record yet' };
  if (x.wakeConfirmedEnd) return { ...base, status: 'green', detail: `Wake: confirmed for ${x.sessionDate} (sleep ended ${etClock(x.endTime)})` };
  if ((x.totalMin ?? 0) < x.armMin) return { ...base, status: 'green', detail: `Wake: last sleep (${x.totalMin ?? 0} min) too short to arm` };
  const since = Math.round((nowMs - Date.parse(x.endTime)) / 60_000);
  if (since < 0) return { ...base, status: 'green', detail: 'Wake: asleep' };

  if (x.countsSteps === false) return { ...base, status: since > WAKE_OVERDUE_MIN ? 'red' : 'green', detail: since > WAKE_OVERDUE_MIN
    ? `No wake for ${x.sessionDate}'s sleep (ended ${etClock(x.endTime)}, ${Math.round(since / 60)}h ago) — the morning brief can't fire.` : `Wake: waiting — sleep ended ${since}m ago` };
  const phone = x.phoneStepsAt ? `the phone's step records last arrived ${etClock(x.phoneStepsAt)}` : 'no phone step records on record';
  const phoneStale = !x.phoneStepsAt || Date.parse(x.phoneStepsAt) < Date.parse(x.endTime);
  if (since > WAKE_OVERDUE_MIN) return { ...base, status: 'red',
    detail: `No wake for ${x.sessionDate}'s sleep (ended ${etClock(x.endTime)}, ${Math.round(since / 60)}h ago) — the morning brief can't fire. ${phoneStale
      ? `Likely cause: ${phone} (the wake counts phone steps).`
      : `The phone is syncing (${phone}), and the wake signal has no wake for this night.`}` };
  return { ...base, status: since > 60 ? 'yellow' : 'green', detail: `Wake: waiting — sleep ended ${since}m ago; ${phone}` };
}

/** A wake that waits for no sleep record: nothing can be overdue, so this only says what happened last. */
async function plainWake(source: { name: string }, nowMs: number): Promise<HealthComponent> {
  const last = (await SignalReader.current('wake').catch(() => null))?.value ?? null;
  return { id: 'wake', category: 'service', status: 'green', checkedAt: new Date(nowMs).toISOString(), detail: `Wake: ${source.name.toLowerCase()}; ${last ? `last on ${last.sessionDate}` : 'none yet'}` };
}

/** `since` is the day a new installation started. No earlier day is missing. */
export function rollupComponent(x: { yesterday: string; dayBefore: string; haveYesterday: boolean; haveDayBefore: boolean; since?: string | null }, nowMs: number): HealthComponent {
  const due = (day: string) => !x.since || day >= x.since;
  if (!due(x.yesterday)) return { id: 'daily_rollups', category: 'service', status: 'green', checkedAt: new Date(nowMs).toISOString(), detail: 'Daily rollups: the first one runs tonight' };
  const status: HealthStatus = !x.haveDayBefore && due(x.dayBefore) ? 'red' : !x.haveYesterday ? 'yellow' : 'green';
  return { id: 'daily_rollups', category: 'service', status, checkedAt: new Date(nowMs).toISOString(),
    detail: status === 'green' ? `Daily rollups: through ${x.yesterday}`
      : `Daily rollups: missing ${!x.haveDayBefore && due(x.dayBefore) ? `${x.dayBefore} and ${x.yesterday}` : x.yesterday} — the nightly run didn't land (brief leads and the miner read this history)` };
}

export function phoneStepsComponent(lastAtIso: string | null, nowMs: number, phoneError: string | null = null, connected = true): HealthComponent {
  const checkedAt = new Date(nowMs).toISOString();
  if (!lastAtIso && !connected) return { id: 'phone_steps', category: 'connection', status: 'yellow', checkedAt, detail: 'Phone step feed: no phone is connected, and the morning brief waits for your steps. Connect one, or choose something else that says you are up in Signals → Wake Detection' };
  const age = lastAtIso ? Math.round((nowMs - Date.parse(lastAtIso)) / 60_000) : null;
  const status: HealthStatus = age == null || age > 12 * 60 ? 'red' : age > 3 * 60 ? 'yellow' : 'green';
  const why = phoneError ? ` The phone says: ${phoneError}` : " Check the phone app's sync.";
  return { id: 'phone_steps', category: 'connection', status, checkedAt,
    detail: age == null ? `Phone step feed: no step records on record.${why}`
      : status === 'green' ? `Phone step feed: records last arrived ${age}m ago`
      : `Phone step feed: no step records for ${Math.round(age / 60)}h (last ${etClock(lastAtIso!)}) — the wake can't fire without them.${why}` };
}

export function lensIngestComponent(c: { overallCompleteness?: number; totalDark?: number; totalPersisted?: number } | null | undefined, nowMs: number): HealthComponent {
  const checkedAt = new Date(nowMs).toISOString();
  if (!c || typeof c.overallCompleteness !== 'number') return { id: 'lens_ingest', category: 'service', status: 'yellow', detail: 'Lens ingest: no completeness reading yet', checkedAt };
  const pct = Math.round(c.overallCompleteness * 1000) / 10;
  const status: HealthStatus = c.overallCompleteness < 0.9 ? 'red' : (c.totalDark ?? 0) > 0 ? 'yellow' : 'green';
  return { id: 'lens_ingest', category: 'service', status, checkedAt,
    detail: `Lens ingest: ${pct}% of events persisted (24h) — ${c.totalPersisted ?? 0} stored, ${c.totalDark ?? 0} dark` };
}

/** Only what was read. Ingest completeness comes from a private quality refresh, so without one there is nothing to report. */
export function lensComponents(lh: any, nowMs: number): HealthComponent[] {
  const checkedAt = new Date(nowMs).toISOString();
  const out: HealthComponent[] = [];
  if (typeof lh?.heartbeatOk === 'boolean') out.push({ id: 'lens', category: 'connection', status: lh.heartbeatOk ? 'green' : 'red', checkedAt,
    detail: lh.heartbeatOk ? 'Lens: up' : `Lens: did not answer${lh.heartbeatError ? ` (${lh.heartbeatError})` : ''}` });
  if (lh?.completeness) out.push(lensIngestComponent(lh.completeness, nowMs));
  return out;
}

export interface LensSummary {
  up: boolean; polledAt: string | null; completenessPct: number | null; persisted: number | null; dark: number | null;
  conformance: { pass: number; fail: number } | null; contract: { surfaces: number; proposals: number } | null;
  attention: { total: number; untriaged: number; bySeverity: Record<string, number> } | null;
  verdicts: { events: number; tiers: Record<string, number>; flagged: number } | null;
}
export function lensSummary(lh: any): LensSummary {
  const c = lh?.completeness;
  return {
    up: lh?.heartbeatOk !== false, polledAt: lh?.polledAt ?? null,
    completenessPct: typeof c?.overallCompleteness === 'number' ? Math.round(c.overallCompleteness * 1000) / 10 : null,
    persisted: c?.totalPersisted ?? null, dark: c?.totalDark ?? null,
    conformance: lh?.conformance ? { pass: lh.conformance.totalPass ?? 0, fail: lh.conformance.totalFail ?? 0 } : null,
    contract: lh?.contractHygiene ? { surfaces: lh.contractHygiene.surfaceCount ?? 0, proposals: lh.contractHygiene.proposalCount ?? 0 } : null,
    attention: lh?.attention ? { total: lh.attention.total, untriaged: lh.attention.untriaged, bySeverity: lh.attention.bySeverity ?? {} } : null,
    verdicts: lh?.verdictReliability ? { events: lh.verdictReliability.events, tiers: lh.verdictReliability.tiers ?? {}, flagged: lh.verdictReliability.flagged } : null,
  };
}

type HealthInclude = {
  cluster: (nowMs: number) => Promise<HealthComponent>;
  selfModel: () => Promise<Pick<HealthComponent, 'status' | 'detail'>>;
};
let privateHealth: HealthInclude | undefined;
export function bindPrivateHealth(include: HealthInclude): void { privateHealth = include; }

export async function lifeComponents(nowMs = Date.now()): Promise<HealthComponent[]> {
  const out: HealthComponent[] = [];
  const at = new Date(nowMs).toISOString();
  const safe = async (id: string, fn: () => Promise<HealthComponent[]>) => {
    try { out.push(...await fn()); } catch (e: any) { out.push({ id, category: 'service', status: 'yellow', detail: `${id}: couldn't check (${String(e?.message ?? e).slice(0, 120)})`, checkedAt: at }); }
  };
  await safe('lens', async () => {
    if (process.env.RUPERT_LIFE_MODEL === 'direct') {
      const { ok, error } = await probeAnthropic();
      return [{ id: 'claude', category: 'connection', status: ok ? 'green' : 'red', checkedAt: at,
        detail: ok ? 'Claude: called directly, and answers' : `Claude: called directly, and did not answer (${error})` }];
    }
    return lensComponents(await readLensHealth(), nowMs);
  });
  const include = privateHealth;
  if (include) await safe('devswarm', async () => [await include.cluster(nowMs)]);
  if (hasExchange) await safe('exchange', async () => [exchangeComponent(summarizeExchange(await loadExchangeChecks(nowMs), nowMs), nowMs)]);
  if (include) await safe('self_model', async () => {
    const h = await include.selfModel();
    return [{ id: 'self_model', category: 'service', status: h.status, detail: h.detail, checkedAt: at }];
  });
  await safe('feeds', async () => (await SignalReader.feedHealth()).map(f => feedComponent(f, nowMs)));
  await safe('morning_brief', async () => {
    const snap = await db.collection(COL.morningBrief).orderBy('date', 'desc').limit(3).get();
    const doc = snap.docs.find(d => d.get('v3'));
    if (!doc) return [briefComponent({ date: null, deliverOk: null, deliverReason: null, failedPhases: [], wakeStatus: null, wakeError: null }, nowMs)];
    const v3 = doc.get('v3') ?? {};
    const failedPhases = ['gather', 'leads', 'investigate', 'write'].filter(p => v3[p] && v3[p].ok === false);
    const wake = (await db.collection(COL.tick_queue).doc(`wake-${doc.id}`).get()).data() ?? {};

    const day = (n: number) => localDay(nowMs - n * 864e5, HERE);
    const missed: string[] = [];
    for (const d of [day(3), day(2), day(1)]) {
      const sl = await SignalReader.day('sleep', d).catch(() => null);
      if ((sl?.value?.totalDurationMinutes ?? 0) < 120) continue;
      const b = await db.collection(COL.morningBrief).doc(d).get();
      if (!b.get('v3')) missed.push(d);
    }
    return [briefComponent({ date: doc.id, deliverOk: v3.deliver ? v3.deliver.ok !== false : null, deliverReason: v3.deliver?.data?.reason ?? v3.deliver?.error ?? null,
      failedPhases, wakeStatus: wake.status ?? null, wakeError: wake.error ?? null, missed }, nowMs)];
  });
  await safe('daily_rollups', async () => {
    const day = (n: number) => localDay(nowMs - n * 864e5, HERE);
    const got = new Set<string>();
    for (const sig of ['weather', 'solar'] as const) for (const r of (await SignalReader.daily(sig, { from: day(2), to: day(1) }).catch(() => [])) ?? []) got.add(r.key);
    const [y, b] = [got.has(day(1)), got.has(day(2))];
    // The first report ever made wrote this down for each job that hadn't run yet, so the earliest is when this installation began.
    const watchedSince = (await db.collection(COL.scheduledJobs).orderBy('watchedSince').limit(1).get()).docs[0]?.get('watchedSince');
    const since = typeof watchedSince === 'number' ? localDay(watchedSince, HERE) : null;
    return [rollupComponent({ yesterday: day(1), dayBefore: day(2), haveYesterday: y, haveDayBefore: b, since }, nowMs)];
  });
  await safe('wake', async () => {
    const [sl, feed, dev] = await Promise.all([SignalReader.current('sleep'), SignalReader.phoneStepFeed(), db.collection(COL.devices).doc('primary').get().catch(() => null)]);
    const { source } = await chosenWake();
    const phoneAt = feed.receivedAt;
    const phoneError: string | null = dev?.get('lastDiagnostics')?.hcStepRecordsError ?? null;
    const v: any = sl?.value ?? {};

    const wk = v.sessionDate ? await SignalReader.day('wake', String(v.sessionDate)).catch(() => null) : null;
    return [
      !source.needsSleep ? await plainWake(source, nowMs) : wakeComponent({ sessionDate: v.sessionDate ?? null, endTime: v.endTime ?? null, totalMin: v.totalDurationMinutes ?? null, wakeConfirmedEnd: wk?.value.wakeConfirmedEnd ?? null, armMin: 120, phoneStepsAt: phoneAt, countsSteps: source.needsPhoneSteps }, nowMs),
      ...(source.needsPhoneSteps ? [phoneStepsComponent(phoneAt, nowMs, phoneError, !!dev?.exists)] : []),
    ];
  });
  return out;
}

export async function lifeExtras(nowMs = Date.now()): Promise<{ exchange: ExchangeSummary | null; lens: LensSummary | null }> {
  const [checks, lh] = await Promise.all([
    hasExchange ? loadExchangeChecks(nowMs).catch(() => null) : null,
    readLensHealth().catch(() => null),
  ]);
  return { exchange: checks ? summarizeExchange(checks, nowMs) : null, lens: lh ? lensSummary(lh) : null };
}
