// The grown-ups this page offers: ids, names and colours from its settings.
import type { CSSProperties } from 'react';
import { DEFAULT_PARENTS, listed, nameIn, PARENT_COLORS } from '../../../functions/src/profile/parents';
import { installation } from '../installation';
import type { Message, NotifyTarget, ParentId } from '../types';

const PARENTS = installation.parents ?? DEFAULT_PARENTS;
export const PARENT_IDS: readonly ParentId[] = PARENTS.map((p) => p.id);
export const isParent = (id: string): boolean => PARENT_IDS.includes(id);
export const parentName = (id: ParentId): string => nameIn(PARENTS, id);

/** Who a message is for: one parent, or with 'both' the people named, or everyone. */
export const recipients = ({ to, people }: { to: NotifyTarget; people?: readonly ParentId[] }): readonly ParentId[] =>
  to === 'both' ? people ?? PARENT_IDS : [to];
/** "Mom", "Dad and Mom", "Papa, Nana and Sam". */
export const names = (ids: readonly ParentId[], word?: string): string => listed(ids.map(parentName), word);

/** The tag on a message. Mail from an address two people share says so: "DAD OR MOM". */
export const whoLabel = ({ who, whoAny }: Pick<Message, 'who' | 'whoAny'>): string =>
  (who === 'you' ? 'You' : names(whoAny ?? [who], 'or')).toUpperCase();

const chosen = (id: ParentId) => PARENTS.find((p) => p.id === id)?.color;
const usual: Record<string, string> = { dad: 'blue', mom: 'magenta' };
const taken = PARENT_IDS.map((id) => chosen(id) ?? usual[id]);
const free = PARENT_COLORS.filter((c) => !taken.includes(c));
/** Everyone else gets the colours nobody has, in order. */
const others = PARENT_IDS.filter((_, i) => !taken[i]);
const spare = free.length ? free : PARENT_COLORS;
const colorOf = (id: ParentId): string =>
  `var(--${chosen(id) ?? usual[id] ?? spare[Math.max(0, others.indexOf(id)) % spare.length]})`;

/** The colour of a parent's tag on a message. The child's own keeps the one in theme.css. */
export const tagStyle = (who: Message['who']): CSSProperties | undefined =>
  who === 'you' ? undefined : ({ '--who': colorOf(who) } as CSSProperties);
/** The colour of an encouragement. Dad's has always been lime. */
export const nudgeStyle = (from: string): CSSProperties | undefined =>
  from === 'otto' ? undefined : ({ '--nudge': from === 'dad' && !chosen('dad') ? 'var(--lime)' : colorOf(from) } as CSSProperties);
