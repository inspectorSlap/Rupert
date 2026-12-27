// Static config that isn't (yet) in Firestore. The routine, messages, and notes
// now come live from the store (store/otto.ts); this holds just the constants.
import { installation } from '../installation';

export const kidName = installation.childName;

// Which weekday the Home planner renders. Wednesday (school + soccer) is the
// richest for the demo; set to `new Date().getDay()` for the real current day.
export const DEMO_DAY = 3;
