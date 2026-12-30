import { hasExchange } from '../exchange/url';
import { SignalReader } from '../signals/reader';

/**
 * Whether another agent is part of this Rupert. He is in use once he has reported in: every agent's latest status report is
 * in the workload signal, and it stays there when he goes quiet, so an agent who is down is still asked and still reported.
 */
export async function agentInUse(id: 'rupert_pm' | 'rupert_otto' | 'rupert_home'): Promise<boolean> {
  return hasExchange && !!(await SignalReader.current('workload'))?.value.agents?.[id];
}
