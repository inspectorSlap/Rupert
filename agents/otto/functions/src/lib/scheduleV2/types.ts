/** Otto Schedule v2: the shapes, from the one shared file, and what the compiler returns. */
import type { Flag } from '../../../../schedule';
import type { Phase } from '../types';

export type * from '../../../../schedule';

/** The compiled day. `phases` is the kiosk's Phase[] shape (lib/types.ts). */
export interface Itinerary {
  phases: Phase[];
  flags: Flag[];
}
