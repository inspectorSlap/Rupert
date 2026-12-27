import { agentInUse } from '../swarm/in-use';

/** Whether this Rupert has an Otto. */
export const ottoInUse = (): Promise<boolean> => agentInUse('rupert_otto');

export class OttoNotInUse extends Error {
  constructor() {
    super("Otto isn't part of this Rupert: he has never reported in, so nothing was asked of him.");
    this.name = 'OttoNotInUse';
  }
}
