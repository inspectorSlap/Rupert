// The grown-ups the child can write to and hear from. A parent here is anyone the family lists: "Papa", "Nana", "Sam".
// The kiosk's page reads this file too, so it holds no address: those stay in the secret OTTO_PARENTS, under the same ids.
export interface ParentProfile {
  /** Kept in every stored message and in OTTO_PARENTS. Never change it once it is in use; change the name instead. */
  id: string;
  /** What the child sees. */
  name: string;
  /** One of PARENT_COLORS. Left out, the kiosk picks one. */
  color?: string;
}

/** Who they are when the settings don't say. */
export const DEFAULT_PARENTS: ParentProfile[] = [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }];

/** The kiosk's own colours, in the order it hands them out. Each has a day and a night shade. Cyan is the child's and Otto's. */
export const PARENT_COLORS = ['blue', 'magenta', 'amber', 'violet', 'lime'] as const;

/** Ids that already mean something in a message or in OTTO_PARENTS. */
export const RESERVED_IDS = ['both', 'you', 'kid', 'otto', 'system', 'otto-device'];

/** "Dad", "Dad and Mom", "Papa, Nana and Sam". */
export const listed = (names: readonly string[], word = 'and'): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`;

/** The name for an id. Someone since taken off the list keeps one in old messages: "mom" is Mom. */
export const nameIn = (parents: readonly ParentProfile[], id: string): string =>
  parents.find((p) => p.id === id)?.name ?? (id.charAt(0).toUpperCase() + id.slice(1)).replace(/-/g, ' ');
