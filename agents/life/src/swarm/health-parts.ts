import { JOB_PREFIX } from '../platform/scheduled-jobs';

// What a part of an agent's report is. Kept apart from the checks themselves, so that reading a report doesn't bring them all along.
export type HealthStatus = 'green' | 'yellow' | 'red';
export interface HealthComponent { id: string; category: 'connection' | 'service' | 'credential'; status: HealthStatus; detail: string; checkedAt: string }

/** A scheduled function's part of an agent's report (agents/scheduled-jobs.ts). */
export const isJob = (c: Pick<HealthComponent, 'id'>): boolean => c.id.startsWith(JOB_PREFIX);

export function rollup(cs: HealthComponent[]): { health: HealthStatus; degraded: HealthComponent[] } {
  const degraded = cs.filter(c => c.status !== 'green');
  return { health: degraded.some(c => c.status === 'red') ? 'red' : degraded.length ? 'yellow' : 'green', degraded };
}
