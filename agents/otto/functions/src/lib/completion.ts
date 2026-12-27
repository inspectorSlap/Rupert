import type { ChecklistItem } from './types';
import { localDateString } from './time';

type ItemRef = Pick<ChecklistItem, 'id'>;

/** Is every checklist item present in completedItems? (empty checklist is never "complete") */
export function isRunComplete(items: ItemRef[], completedItems: string[]): boolean {
  if (items.length === 0) return false;
  const done = new Set(completedItems);
  return items.every((it) => done.has(it.id));
}

/** Does itemId belong to this checklist? */
export function isValidItem(items: ItemRef[], itemId: string): boolean {
  return items.some((it) => it.id === itemId);
}

/** Append itemId if absent (idempotent; preserves order). */
export function withCompletedItem(completedItems: string[], itemId: string): string[] {
  return completedItems.includes(itemId) ? completedItems : [...completedItems, itemId];
}

/**
 * A run is "on time" when it was completed on the same LOCAL day it activated
 * (checklistRuns.onTime). tz-aware so a late-evening completion near
 * midnight is judged against the right calendar day.
 */
export function isOnTime(completedAt: Date, activationDate: string, tz: string): boolean {
  return localDateString(completedAt, tz) === activationDate;
}
