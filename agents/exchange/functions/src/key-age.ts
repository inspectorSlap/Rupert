// Is every agent's key still rotating? (2026-12-13)
//
// Each agent rotates its own key on its own Secret Manager schedule (keys.ts), so a rotation that was never scheduled, or that
// fails, is silent here: live traffic keeps working on the old key. From 2026-11-14 to 2026-12-13 not one agent had ever
// rotated and nothing said so, though `keyRotatedAt` was in every registration. Once a week this reads it and pages.
import { getFirestore } from 'firebase-admin/firestore';
import { scheduledJob } from './jobs';
import { localDay } from './platform/local-time';
import { raiseUnhandled } from './alerts';
import type { AgentRegistration } from './types';
import { ZONE } from './zone';

/** Agents rotate every 30 days; this leaves room for a failed run and a late one. */
export const KEY_MAX_AGE_DAYS = 45;
/** A minted key is confirmed within seconds, so one still pending after this long is a rotation that failed. */
const PENDING_MAX_DAYS = 1;
const DAY_MS = 86_400_000;

export type AgentKey = Pick<AgentRegistration, 'agentId' | 'keyRotatedAt' | 'pendingSince'> & { registeredAt: string };

/** The agents whose key is overdue, each with why. Pure. */
export function overdueKeys(agents: AgentKey[], nowMs: number): { agentId: string; reason: string }[] {
  const days = (iso: string): number => Math.floor((nowMs - Date.parse(iso)) / DAY_MS);
  return agents.flatMap((a) => {
    const age = days(a.keyRotatedAt ?? a.registeredAt);
    const why: string[] = [];
    // Written so an unreadable date (NaN) counts as overdue.
    if (!(age <= KEY_MAX_AGE_DAYS)) why.push(a.keyRotatedAt ? `last rotated ${age} days ago` : `never rotated in ${age} days`);
    if (a.pendingSince && days(a.pendingSince) >= PENDING_MAX_DAYS) why.push(`a rotation started ${localDay(a.pendingSince, ZONE)} was never confirmed`);
    return why.length ? [{ agentId: a.agentId, reason: `${why.join('; ')}. Run scripts/agent-keys.mjs status` }] : [];
  });
}

/** Mondays at 14:00 UTC. One page per overdue agent. */
export const keyAgeCheck = scheduledJob('keyAgeCheck', { schedule: 'every monday 14:00', timeZone: 'UTC' }, async () => {
  const snap = await getFirestore().collection('agents').get();
  const agents = snap.docs.map((d): AgentKey => {
    const a = d.data() as AgentRegistration;
    return { agentId: d.id, keyRotatedAt: a.keyRotatedAt, pendingSince: a.pendingSince, registeredAt: d.createTime.toDate().toISOString() };
  });
  for (const o of overdueKeys(agents, Date.now())) {
    await raiseUnhandled({ kind: 'key_overdue', type: 'KEY_ROTATION', agentId: o.agentId, reason: o.reason, runMode: 'production' });
  }
});
