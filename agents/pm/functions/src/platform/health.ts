import * as logger from 'firebase-functions/logger';
import { getWatchState } from '../firestore/db';
import { watchRearmDecision, REARM_LEAD_MS } from '../gmail/watch-health';
import { checkGmailCredential } from '../gmail/credential-health';
import { meetingService } from '../conference/services';
import { sendSystemAlert } from '../gchat/notify';
import { DIRECT_RELEASE_LABEL } from '../clickup/direct-release';
import { jobParts } from './jobs';
import { hasExchange } from '../exchange/url';
import { settings, op, zone } from '../profile/settings';
import { sayWhen } from './local-time';

export const CLICKUP_WEBHOOK_URL = settings.deployment.clickupWebhookUrl;

export type HealthStatus = 'green' | 'yellow' | 'red';
export type HealthCategory = 'connection' | 'credential' | 'service';

export interface PmHealthComponent {
  id:         string;
  category:   HealthCategory;
  status:     HealthStatus;
  detail:     string;
  checkedAt:  string;
  ownAlarm:   boolean;
}

export interface PmHealthSnapshot {
  overall:     HealthStatus;
  components:  PmHealthComponent[];
  generatedAt: string;
}

const nowIso = () => new Date().toISOString();

export function rollup(components: PmHealthComponent[]): HealthStatus {
  if (components.some(c => c.status === 'red'))    return 'red';
  if (components.some(c => c.status === 'yellow')) return 'yellow';
  return 'green';
}

export function evalClickUpWebhookList(
  webhooks: Array<{ endpoint?: string; health?: { status?: string; fail_count?: number } }> | null | undefined,
  ourUrl: string,
): { status: 'green' | 'red'; detail: string } {
  const ours = (webhooks ?? []).find(w => w?.endpoint === ourUrl);
  if (!ours) return { status: 'red', detail: `NOT registered on ClickUp — no task events delivered (${DIRECT_RELEASE_LABEL}/reply drafts dead)` };
  const h = ours.health?.status ?? 'unknown';
  if (h !== 'active') return { status: 'red', detail: `webhook health=${h} fail_count=${ours.health?.fail_count ?? '?'}` };
  return { status: 'green', detail: `active (fail_count=${ours.health?.fail_count ?? 0})` };
}

export const MONITORED_CLICKUP_TEAMS: ReadonlyArray<{ id: string; name: string }> = settings.clickup.workspaces;

export function rollupWebhookTeams(
  perTeam: Array<{ name: string; status: 'green' | 'red'; detail: string }>,
): { status: 'green' | 'red'; detail: string } {
  if (perTeam.length === 0) return { status: 'red', detail: 'no ClickUp workspaces checked' };
  const bad = perTeam.filter(t => t.status === 'red');
  const render = (ts: typeof perTeam) => ts.map(t => `${t.name}: ${t.detail}`).join(' | ');
  return bad.length === 0
    ? { status: 'green', detail: render(perTeam) }
    : { status: 'red', detail: render(bad) };
}

export async function checkClickUpWebhook(): Promise<PmHealthComponent> {
  const base = { id: 'clickup_webhook', category: 'connection' as const, ownAlarm: true, checkedAt: nowIso() };
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) return { ...base, status: 'red', detail: 'CLICKUP_API_TOKEN missing' };
  try {
    const perTeam: Array<{ name: string; status: 'green' | 'red'; detail: string }> = [];
    for (const team of MONITORED_CLICKUP_TEAMS) {
      const whRes = await fetch(`https://api.clickup.com/api/v2/team/${team.id}/webhook`, { headers: { Authorization: token } });
      if (!whRes.ok) {
        perTeam.push({ name: team.name, status: 'red', detail: `ClickUp /webhook ${whRes.status}` });
        continue;
      }
      const webhooks: any[] = (await whRes.json() as any)?.webhooks ?? [];
      perTeam.push({ name: team.name, ...evalClickUpWebhookList(webhooks, CLICKUP_WEBHOOK_URL) });
    }
    return { ...base, ...rollupWebhookTeams(perTeam) };
  } catch (e: any) {
    return { ...base, status: 'red', detail: `check error: ${String(e?.message ?? e).slice(0, 160)}` };
  }
}

export async function checkGmailWatch(): Promise<PmHealthComponent> {
  const base = { id: 'gmail_watch', category: 'connection' as const, ownAlarm: false, checkedAt: nowIso() };
  try {
    const d = watchRearmDecision(await getWatchState(), Date.now(), REARM_LEAD_MS);
    if (d.action === 'missing') return { ...base, status: 'red',    detail: 'no Gmail watch registered — intake is dark' };
    if (d.action === 'rearm')   return { ...base, status: 'yellow', detail: 'watch near/over expiry (watch-health self-heals)' };
    return { ...base, status: 'green', detail: 'watch valid' };
  } catch (e: any) {
    return { ...base, status: 'yellow', detail: `check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function checkSwarmLens(): Promise<PmHealthComponent> {
  const via = process.env.RUPERT_PM_MODEL === 'direct' ? 'Claude' : 'lens';
  const base = { id: via === 'Claude' ? 'claude' : 'swarm_llm_lens', category: 'connection' as const, ownAlarm: false, checkedAt: nowIso() };
  try {
    const { db } = await import('../firestore/admin');
    const snap = await db.collection('systemAlerts').doc('swarm-fallback').get();
    const state = snap.exists ? (snap.data() as any)?.state : undefined;
    if (state === 'degraded') return { ...base, status: 'red', detail: `${via} unreachable — PM LLM calls are failing` };
    if ((snap.data() as any)?.consecutiveRed > 0) return { ...base, status: 'yellow', detail: `one ${via} call failed; a second in a row pages` };
    return { ...base, status: 'green', detail: `${via} healthy` };
  } catch (e: any) {
    return { ...base, status: 'yellow', detail: `check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export const EXCHANGE_FAILURE_WINDOW_MS = 24 * 60 * 60_000;

type ExchangePost = { at?: { toDate?: () => Date }; ok?: boolean; status?: number | null; error?: string; attempts?: number };

export function swarmExchangeStatus(state: { lastExchangePost?: ExchangePost; exchangePostsByType?: Record<string, ExchangePost> } | undefined, nowMs: number):
  { status: 'green' | 'yellow' | 'red'; detail: string } {
  const atMs = (p: ExchangePost) => p.at?.toDate?.()?.getTime?.() ?? null;
  const ago  = (p: ExchangePost) => { const t = atMs(p); return t != null ? `${Math.round((nowMs - t) / 60000)}m ago` : 'at an unknown time'; };
  const why  = (p: ExchangePost) => `${p.status ? `HTTP ${p.status}` : 'no response'}${p.error ? `: ${String(p.error).slice(0, 120)}` : ''}`;

  const failing = Object.entries(state?.exchangePostsByType ?? {})
    .filter(([, p]) => p && p.ok === false && (atMs(p) ?? nowMs) >= nowMs - EXCHANGE_FAILURE_WINDOW_MS);
  if (failing.length) {
    const [type, p] = failing[0];
    const more = failing.length > 1 ? ` (+${failing.length - 1} more: ${failing.slice(1).map(([t]) => t).join(', ')})` : '';
    return { status: 'red', detail: `${type} post rejected ${ago(p)} — ${why(p)}${more}` };
  }
  const p = state?.lastExchangePost;
  if (!p) return { status: 'yellow', detail: 'no exchange post recorded yet' };
  if (p.ok) return { status: 'green', detail: `last post accepted ${ago(p)}${(p.attempts ?? 1) > 1 ? ` (after ${p.attempts} attempts)` : ''}` };
  return { status: 'red', detail: `last post rejected ${ago(p)} — ${why(p)}` };
}

export async function checkSwarmExchange(): Promise<PmHealthComponent> {
  const base = { id: 'swarm_exchange', category: 'connection' as const, ownAlarm: true, checkedAt: nowIso() };
  try {
    const { db } = await import('../firestore/admin');
    const state = (await db.collection('swarm').doc('state').get()).data() as any;
    return { ...base, ...swarmExchangeStatus(state, Date.now()) };
  } catch (e: any) {
    return { ...base, status: 'yellow', detail: `check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function checkClickUpApi(): Promise<PmHealthComponent> {
  const base = { id: 'clickup_api', category: 'connection' as const, ownAlarm: true, checkedAt: nowIso() };
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) return { ...base, status: 'red', detail: 'CLICKUP_API_TOKEN missing' };
  try {
    const res = await fetch('https://api.clickup.com/api/v2/team', { headers: { Authorization: token } });
    if (res.status === 401 || res.status === 403) return { ...base, status: 'red',    detail: `ClickUp token rejected (${res.status})` };
    if (!res.ok)                                   return { ...base, status: 'yellow', detail: `ClickUp /team ${res.status}` };
    return { ...base, status: 'green', detail: 'reachable + token valid' };
  } catch (e: any) {
    return { ...base, status: 'red', detail: `unreachable: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function checkGmailOAuth(): Promise<PmHealthComponent> {
  const base = { id: 'gmail_oauth', category: 'credential' as const, ownAlarm: false, checkedAt: nowIso() };
  try {
    const r = await checkGmailCredential();
    return r.ok
      ? { ...base, status: 'green', detail: 'OAuth refresh OK (Gmail + Calendar)' }
      : { ...base, status: 'red',   detail: `OAuth REJECTED: ${(r.error ?? 'unknown').slice(0, 140)}` };
  } catch (e: any) {
    return { ...base, status: 'red', detail: `check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function checkMeetingService(): Promise<PmHealthComponent> {
  const { ok, detail } = await meetingService.check();
  return { id: meetingService.healthId, category: 'credential', ownAlarm: true, checkedAt: nowIso(), status: ok ? 'green' : 'yellow', detail };
}

export async function checkWispr(): Promise<PmHealthComponent> {
  const base = { id: 'wispr', category: 'connection' as const, ownAlarm: true, checkedAt: nowIso() };
  try {
    const { wisprConnectionStatus, WisprNotConnected } = await import('../wispr/auth');
    const conn = await wisprConnectionStatus();
    if (conn.status === 'never' || conn.status === 'pending') {
      return { ...base, status: 'yellow', detail: 'Wispr not connected yet: Connect Wispr in dashboard Configure → Meetings (Wispr Flow)' };
    }
    if (conn.status === 'disconnected') {
      return { ...base, status: 'red', detail: `Wispr signed out: ${String(conn.lastError ?? 'refresh refused').slice(0, 120)}. Reconnect in dashboard Configure → Meetings (Wispr Flow)` };
    }
    const { withWispr } = await import('../wispr/meetings');
    try {
      const tools = await withWispr(client => client.listTools());
      return { ...base, status: 'green', detail: `Wispr answers (${tools.length} tools)` };
    } catch (e: any) {
      if (e instanceof WisprNotConnected) return { ...base, status: 'red', detail: String(e.message).slice(0, 160) };
      const { McpAuthError } = await import('../wispr/mcp-client');
      if (e instanceof McpAuthError) return { ...base, status: 'red', detail: `Wispr refused PM's token: ${String(e.message).slice(0, 120)}` };
      return { ...base, status: 'yellow', detail: `Wispr call failed: ${String(e?.message ?? e).slice(0, 120)}` };
    }
  } catch (e: any) {
    return { ...base, status: 'yellow', detail: `Wispr check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function checkMeetingWatch(): Promise<PmHealthComponent> {
  const base = { id: 'meeting_watch', category: 'connection' as const, ownAlarm: true, checkedAt: nowIso() };
  try {
    const { getConfig } = await import('../firestore/config');
    if (!(await getConfig()).meetingChecksEnabled) return { ...base, status: 'green', detail: 'meeting checks off in Settings' };
    const { db } = await import('../firestore/admin');
    const { WATCH_DOC } = await import('../meetings/calendar-watch');
    const state = (await db.doc(WATCH_DOC).get()).data() as { channelId?: string; expirationMs?: number } | undefined;
    if (!state?.channelId) return { ...base, status: 'yellow', detail: 'calendar watch not started: Start watch in dashboard Configure → Meetings (Wispr Flow)' };
    const left = (state.expirationMs ?? 0) - Date.now();
    if (left <= 0) return { ...base, status: 'red', detail: `calendar watch expired ${sayWhen(state.expirationMs, zone)}; renewWatch should have renewed it` };
    return { ...base, status: 'green', detail: `calendar watch live, ${Math.round(left / 3_600_000)}h left` };
  } catch (e: any) {
    return { ...base, status: 'yellow', detail: `meeting watch check error: ${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export function presence(id: string, vars: string[], critical: boolean): PmHealthComponent {
  const base = { id, category: 'credential' as const, ownAlarm: true, checkedAt: nowIso() };
  const missing = vars.filter(v => !process.env[v]?.trim());
  if (missing.length === 0) return { ...base, status: 'green', detail: `present (${vars.length})` };
  return { ...base, status: critical ? 'red' : 'yellow', detail: `MISSING: ${missing.join(', ')}` };
}

async function lastTimestamp(collection: string, field: string): Promise<string | null> {
  try {
    const { db } = await import('../firestore/admin');
    const snap = await db.collection(collection).orderBy(field, 'desc').limit(1).get();
    if (snap.empty) return null;
    const v = (snap.docs[0].data() as any)?.[field];
    return v?.toDate?.()?.toISOString?.() ?? null;
  } catch {
    return null;
  }
}

export async function checkDraftPipeline(): Promise<PmHealthComponent> {
  const base = { id: 'draft_pipeline', category: 'service' as const, ownAlarm: false, checkedAt: nowIso() };
  const last = await lastTimestamp('emailDrafts', 'createdAt');
  return { ...base, status: 'green', detail: last ? `last draft ${sayWhen(last, zone)}` : 'no drafts recorded' };
}

export async function checkClassificationPipeline(): Promise<PmHealthComponent> {
  const base = { id: 'classification_pipeline', category: 'service' as const, ownAlarm: false, checkedAt: nowIso() };
  const last = await lastTimestamp('classifications', 'timestamp');
  return { ...base, status: 'green', detail: last ? `last classification ${sayWhen(last, zone)}` : 'none recorded' };
}

export async function checkWorkDayAnalytics(): Promise<PmHealthComponent> {
  const base = { id: 'work_day_analytics', category: 'service' as const, ownAlarm: true, checkedAt: nowIso() };
  const { readWorkDayReport } = await import('../swarm/work-day');
  const { report, error } = await readWorkDayReport();
  if (!report) return { ...base, status: error ? 'red' : 'yellow', detail: error ? `work-day analytics failed — the brief can't read ${op.his} day: ${error}` : 'work-day analytics: no report for today yet' };
  const y = report.yesterday, t = report.today;
  return { ...base, status: 'green',
    detail: `yesterday ${y.date}: ${y.alerts.count} alert(s) (${y.alerts.level.level}), ${y.created.count} created, longest meeting block ${y.meetings.longestBlockMin} min; today: ${t.meetings.count} meeting(s), longest block ${t.meetings.longestBlockMin} min` };
}

export async function checkScheduledJobs(): Promise<PmHealthComponent[]> {
  try {
    return (await jobParts()).map(part => ({ ...part, ownAlarm: !hasExchange }));
  } catch (e: any) {
    return [{ id: 'scheduled_jobs', category: 'service', ownAlarm: false, checkedAt: nowIso(), status: 'yellow', detail: `check error: ${String(e?.message ?? e).slice(0, 120)}` }];
  }
}

export async function checkPmHealth(): Promise<PmHealthSnapshot> {
  const components = await Promise.all([
    checkClickUpWebhook(),
    checkGmailWatch(),
    checkSwarmLens(),
    ...(hasExchange ? [checkSwarmExchange()] : []),
    checkClickUpApi(),
    checkWispr(),
    checkMeetingWatch(),
    checkGmailOAuth(),
    checkMeetingService(),
    Promise.resolve(process.env.RUPERT_PM_MODEL === 'direct' ? presence('anthropic_key', ['ANTHROPIC_API_KEY'], true) : presence('lens_token', ['HOLONOGRAPH_AGENT_TOKEN'], true)),
    ...(hasExchange ? [Promise.resolve(presence('swarm_auth', ['SWARM_API_KEY'], true))] : []),
    Promise.resolve(presence('pangram_key',   ['PANGRAM_API_KEY'],                               false)),
    checkDraftPipeline(),
    checkClassificationPipeline(),
    checkWorkDayAnalytics(),
  ]);
  // Life tells the operator about a broken job, in every agent. Without an Exchange there is no Life, so PM does it.
  components.push(...await checkScheduledJobs());
  return { overall: rollup(components), components, generatedAt: nowIso() };
}

export { alarmTransition, type AlarmState, type AlarmDecision } from './alarm';
import { alarmTransition } from './alarm';

async function alarmComponent(c: PmHealthComponent): Promise<void> {
  try {
    const { db, admin } = await import('../firestore/admin');
    const ref = db.collection('systemAlerts').doc(`health-${c.id}`);
    const isRed = c.status === 'red';

    const decision = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? (snap.data() as any) : {};
      const d = alarmTransition(
        { state: data.state, consecutiveRed: data.consecutiveRed, lastAlertedAtMs: data.lastAlertedAt?.toMillis?.() ?? 0 },
        isRed, Date.now(),
      );
      tx.set(ref, {
        state:          d.state,
        consecutiveRed: d.consecutiveRed,
        lastDetail:     c.detail,
        lastCheckedAt:  admin.firestore.FieldValue.serverTimestamp(),
        ...(d.setAlertedAt     ? { lastAlertedAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
        ...(d.setDegradedSince ? { degradedSince: admin.firestore.FieldValue.serverTimestamp() } : {}),
      }, { merge: true });
      return d;
    });

    if (decision.action === 'alert') {
      await sendSystemAlert(
        `PM health RED — ${c.id}`,
        `A monitored ${c.category} has been RED for ${decision.consecutiveRed} consecutive checks (not a transient blip):\n\n• ${c.id}: ${c.detail}\n\n` +
        `RupertPM health section. Full section: the pmHealthNow endpoint${hasExchange ? ' or the PWA swarm row' : ''}.`,
        'critical',
      );
      logger.error('pmHealth: component DEGRADED', { id: c.id, detail: c.detail, consecutiveRed: decision.consecutiveRed });
    } else if (decision.action === 'recovered') {
      await sendSystemAlert(`PM health recovered — ${c.id}`, `${c.id} is green again: ${c.detail}`, 'info');
      logger.info('pmHealth: component RECOVERED', { id: c.id });
    }
  } catch (e: any) {
    logger.warn('pmHealth: alarm bookkeeping failed', { id: c.id, err: e?.message });
  }
}

export async function monitorPmHealth(): Promise<PmHealthSnapshot> {
  const snapshot = await checkPmHealth();

  await Promise.all(
    snapshot.components.filter(c => c.ownAlarm).map(c => alarmComponent(c)),
  );

  try {
    const { db, admin } = await import('../firestore/admin');
    await db.collection('systemHealth').doc('pm-latest').set({
      ...snapshot,
      storedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e: any) {
    logger.warn('pmHealth: snapshot persist failed', { err: e?.message });
  }

  return snapshot;
}
