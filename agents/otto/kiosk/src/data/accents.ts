import type { PhaseKind } from '../types';

/** Map a phase's semantic kind → its accent color. Keeps color out of Firestore. */
export const ACCENT: Record<PhaseKind, string> = {
  getready: 'var(--amber)',
  school: 'var(--blue)',
  rec: 'var(--lime)',
  hw: 'var(--violet)',
  dinner: 'var(--magenta)',
  sport: 'var(--cyan)',
  evening: 'var(--blue)',
  bed: 'var(--ink-dim)',
  free: 'var(--ink-dim)',
};
