/** Otto Schedule v2: the shapes, from the one shared file, and what the kiosk's compile returns. */
import type { Flag } from '../../../../schedule';
import type { Phase } from '../../types';

export type * from '../../../../schedule';

/** The compiled day, in the kiosk's own Phase shape (it carries an accent color). */
export interface Itinerary {
  phases: Phase[];
  flags: Flag[];
}
