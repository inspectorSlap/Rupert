import * as logger from 'firebase-functions/logger';
import { jobFailed } from '../platform/jobs';

// Extra work an add-on does on the two-minute tick, after Life's own. One step failing stops nothing else.
const steps = new Map<string, () => Promise<unknown>>();

export function includeTickStep(name: string, run: () => Promise<unknown>): () => void {
  if (!name || steps.has(name)) throw new Error('Duplicate or missing tick step name');
  steps.set(name, run);
  return () => { if (steps.get(name) === run) steps.delete(name); };
}

export async function runTickSteps(): Promise<void> {
  for (const [name, run] of steps) {
    try { await run(); }
    catch (err: any) { jobFailed(name, err); logger.error('scheduledBrainTick: add-on step failed', { step: name, err: err?.message }); }
  }
}
