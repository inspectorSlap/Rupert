import { runTickDispatch } from './dispatcher';

export interface BrainTickOptions {
  trigger?: string;
  force?:   boolean;
}

export interface BrainTickResult {
  skipped?:   boolean;
  reason?:    string;
  insights?:  number;
  durationMs?: number;
  tickId?:    string;
}

export async function runBrainTick(options: BrainTickOptions = {}): Promise<BrainTickResult> {
  return runTickDispatch(options);
}
