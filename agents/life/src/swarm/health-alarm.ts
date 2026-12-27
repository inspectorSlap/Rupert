import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';
import { isJob, type HealthComponent } from './health-parts';

export { isJob } from './health-parts';

export const CONFIRM_RED = 2;
export const AGENT_LABEL: Record<string, string> = { rupert_life: 'Rupert Life', rupert_pm: 'RupertPM', rupert_pr: 'RupertPR', rupert_dev: 'RupertDev', rupert_otto: 'Otto', rupert_home: 'RupertHome', swarm_exchange: 'Swarm exchange' };

export const partName = (id: string): string => id.replace(/^(feed|job):/, '');

export interface AlarmState { state: 'ok' | 'down'; consecutiveRed: number; incidentId: string | null }
export type AlarmAction = 'alert' | 'recovered' | 'none';

export function alarmStep(prev: AlarmState | null, isRed: boolean, isGreen: boolean): { next: AlarmState; action: AlarmAction } {
  const p: AlarmState = prev ?? { state: 'ok', consecutiveRed: 0, incidentId: null };
  if (isRed) {
    const n = p.consecutiveRed + 1;
    if (p.state === 'ok' && n >= CONFIRM_RED) return { next: { state: 'down', consecutiveRed: n, incidentId: p.incidentId }, action: 'alert' };
    return { next: { ...p, consecutiveRed: n }, action: 'none' };
  }
  if (p.state === 'down' && isGreen) return { next: { state: 'ok', consecutiveRed: 0, incidentId: null }, action: 'recovered' };
  return { next: { ...p, consecutiveRed: isGreen ? 0 : p.consecutiveRed }, action: 'none' };
}

const stateRef = (agent: string, id: string) => db.collection(COL.swarmHealth).doc(`${agent}__${id.replace(/[/:]/g, '_')}`);

export async function runAlarms(agent: string, components: HealthComponent[]): Promise<void> {
  for (const c of components) {
    try {
      const ref = stateRef(agent, c.id);
      const { action, prevIncidentId } = await db.runTransaction(async tx => {
        const s = await tx.get(ref);
        const prev = s.exists ? (s.data() as AlarmState) : null;
        const r = alarmStep(prev, c.status === 'red', c.status === 'green');
        tx.set(ref, { ...r.next, agent, component: c.id, status: c.status, detail: c.detail, checkedAt: c.checkedAt, updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
        return { ...r, prevIncidentId: prev?.incidentId ?? null };
      });
      if (action === 'alert') await openIncident(agent, c, ref);
      else if (action === 'recovered') await closeIncident(agent, c, ref, prevIncidentId);
    } catch (e: any) {
      logger.warn('swarm alarm failed (non-fatal)', { agent, component: c.id, err: e?.message });
    }
  }
  await healStaleIncidents(agent, components);
}

/**
 * The same alarm for an agent's scheduled jobs, wherever they ran: Life tells for all of them, so each fault is told once.
 * There are dozens and nearly all are fine, so only the broken ones, and those that were, are looked at one by one.
 */
export async function runJobAlarms(agent: string, components: HealthComponent[]): Promise<void> {
  const jobs = components.filter(isJob);
  if (!jobs.length) return;
  try {
    const watched = (await db.collection(COL.swarmHealth).where('agent', '==', agent).get()).docs
      .filter(d => isJob({ id: String(d.get('component') ?? '') }) && (d.get('state') === 'down' || d.get('consecutiveRed') > 0));
    const wasRed = new Set(watched.map(d => String(d.get('component'))));
    const now = jobs.filter(c => c.status === 'red' || wasRed.has(c.id));
    if (now.length) await runAlarms(agent, now);
    // A broken job that was taken away is no longer an outage, and not a recovery to tell of.
    for (const d of watched.filter(w => !jobs.some(c => c.id === w.get('component')))) {
      if (d.get('incidentId')) await closeIncidentDoc(d.get('incidentId'), 'This job no longer runs');
      await d.ref.delete();
    }
  } catch (e: any) {
    logger.error('swarm alarm: scheduled jobs not checked', { agent, err: e?.message });
  }
}

export function staleIncidentIds(open: { id: string; component: string }[], components: Pick<HealthComponent, 'id' | 'status'>[]): string[] {
  const green = new Set(components.filter(c => c.status === 'green').map(c => c.id));
  return open.filter(i => green.has(i.component)).map(i => i.id);
}

async function healStaleIncidents(agent: string, components: HealthComponent[]): Promise<void> {
  try {
    const snap = await db.collection(COL.swarmIncidents).where('agent', '==', agent).where('closedAt', '==', null).get();
    const open = snap.docs.map(d => ({ id: d.id, component: String(d.get('component') ?? '') }));
    for (const id of staleIncidentIds(open, components)) {
      const c = components.find(x => x.id === open.find(o => o.id === id)!.component)!;
      const mins = await closeIncidentDoc(id, `${c.detail} (closed on a later green check)`);
      logger.info('swarm: stale incident closed', { agent, component: c.id, incidentId: id, mins });
    }
  } catch (e: any) {
    logger.warn('swarm alarm: stale-incident sweep failed (non-fatal)', { agent, err: e?.message });
  }
}

async function openIncident(agent: string, c: HealthComponent, ref: FirebaseFirestore.DocumentReference): Promise<void> {
  const inc = db.collection(COL.swarmIncidents).doc();
  await inc.set({ agent, component: c.id, detail: c.detail, openedAt: admin.firestore.Timestamp.now(), closedAt: null });
  await ref.set({ incidentId: inc.id }, { merge: true });
  const who = AGENT_LABEL[agent] ?? agent;
  await deliver({ madeBy: CODE, source: 'swarm-health', severity: 'critical', title: `🔴 ${who}: ${partName(c.id)} ${isJob(c) ? 'isn\'t working' : 'is down'}`, body: `${isJob(c) ? 'Scheduled job. ' : ''}${c.detail}`,
    grounding: { agent, component: c.id, incidentId: inc.id } }).catch(e => logger.error('swarm alarm: push failed', { err: e?.message }));
  logger.error('swarm: component DOWN', { agent, component: c.id, detail: c.detail });
}

async function closeIncident(agent: string, c: HealthComponent, ref: FirebaseFirestore.DocumentReference, incidentId: string | null): Promise<void> {
  const mins = incidentId ? await closeIncidentDoc(incidentId, c.detail) : null;
  await ref.set({ incidentId: null }, { merge: true });
  const who = AGENT_LABEL[agent] ?? agent;
  await deliver({ madeBy: CODE, source: 'swarm-health', severity: 'info', title: `🟢 ${who}: ${partName(c.id)} is ${isJob(c) ? 'working again' : 'back'}`, body: `${c.detail}${mins != null ? ` (down ${mins} min)` : ''}`,
    grounding: { agent, component: c.id } }).catch(e => logger.error('swarm alarm: recovery push failed', { err: e?.message }));
  logger.info('swarm: component RECOVERED', { agent, component: c.id, mins });
}

export async function closeIncidentDoc(incidentId: string, recoveryDetail: string, nowMs = Date.now()): Promise<number | null> {
  const s = await db.collection(COL.swarmIncidents).doc(incidentId).get();
  if (!s.exists || s.get('closedAt')) return null;
  const opened = s.get('openedAt')?.toMillis?.();
  const mins = opened ? Math.round((nowMs - opened) / 60_000) : null;
  await s.ref.set({ closedAt: admin.firestore.Timestamp.fromMillis(nowMs), recoveryDetail, durationMin: mins }, { merge: true });
  return mins;
}

export function reportingComponent(agent: string, lastReceivedIso: string | null, periodMin: number | null, nowMs: number): HealthComponent {
  const who = AGENT_LABEL[agent] ?? agent;
  const age = lastReceivedIso ? Math.round((nowMs - Date.parse(lastReceivedIso)) / 60_000) : null;
  const limit = Math.max(30, 2 * (periodMin ?? 15));
  const status = age == null ? 'yellow' : age > limit ? 'red' : 'green';
  return { id: 'reporting', category: 'service', status, checkedAt: new Date(nowMs).toISOString(),
    detail: age == null ? `${who}: no status report on record` : status === 'red' ? `${who} has stopped reporting — last status ${age}m ago (reports every ${periodMin ?? 15}m)` : `${who}: reported ${age}m ago` };
}
