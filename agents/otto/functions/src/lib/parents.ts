import { z } from 'zod';
import { settings } from '../profile/settings';
import type { NotifyTarget, ParentId } from './types';

const email = z.email().max(254);
export function configuredEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const parsed = email.safeParse(value.trim());
  return parsed.success ? parsed.data.toLowerCase() : undefined;
}

const PARENTS: ParentId[] = settings.parents.map(p => p.id);
export const isParent = (id: unknown): id is ParentId => typeof id === 'string' && PARENTS.includes(id);
/** These parents, in the settings' order. */
const ordered = (ids: readonly unknown[]): ParentId[] => PARENTS.filter(id => ids.includes(id));

function secret(): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(process.env.OTTO_PARENTS ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  } catch { return {}; }
}

/** Who a message is for. `people` narrows 'both' to some of the parents. */
export function parentIds(to: NotifyTarget, people?: readonly ParentId[]): ParentId[] {
  return to === 'both' ? ordered(people ?? PARENTS) : [to];
}

/** Addresses remain available only to server code. A parent without a usable one is left out. */
export function parentAddressMap(): Partial<Record<ParentId, string>> {
  const raw = secret();
  return Object.fromEntries(PARENTS.flatMap(id => {
    const address = configuredEmail(raw[id]);
    return address ? [[id, address]] : [];
  }));
}

/** What is wrong with OTTO_PARENTS, in words for the log: ids only, never an address. */
export function parentWarnings(): string[] {
  const addresses = parentAddressMap();
  const missing = PARENTS.filter(id => !addresses[id]);
  const strangers = Object.keys(secret()).filter(id => id !== 'kid' && !isParent(id));
  return [
    ...missing.map(id => `OTTO_PARENTS has no usable address for "${id}", so the kiosk doesn't offer them`),
    ...strangers.map(id => `OTTO_PARENTS has "${id}", who isn't in the settings' parents`),
  ];
}

export function storedMessageParticipants(record: { participants?: unknown; from?: unknown; to?: unknown }): ParentId[] {
  if (record.participants !== undefined) {
    const ids: unknown = record.participants;
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) return [];
    // Someone since taken off the list is no longer part of the conversation.
    const result = ordered(ids);
    return isParent(record.from) && !result.includes(record.from) ? [] : result;
  }
  if (isParent(record.from)) return [record.from];
  if (record.from !== 'otto-device') return [];
  // Rows this old name no participants, and are from when the parents were always these two.
  if (record.to === 'both') return ordered(['dad', 'mom']);
  return isParent(record.to) ? [record.to] : [];
}

/** Whose address an inbound email is from. More than one when they share it; none for a stranger. */
export function parentsForEmail(value: string): ParentId[] {
  const address = configuredEmail(value);
  const addresses = parentAddressMap();
  return address ? PARENTS.filter(id => addresses[id] === address) : [];
}

export function kidEmail(): string | undefined { return configuredEmail(secret().kid); }

/** Face Chat's link when OTTO_MEET_URL is unset: Google Meet starts a fresh meeting. */
export const DEFAULT_MEET_URL = 'https://meet.google.com/new';

/**
 * The Face Chat link: OTTO_MEET_URL when set (it must stay on the Google Meet origin; an invalid one is
 * refused, undefined), else a fresh-meeting link. Production does not set it.
 */
export function meetUrl(): string | undefined {
  const value = process.env.OTTO_MEET_URL?.trim();
  if (!value || value === DEFAULT_MEET_URL) return DEFAULT_MEET_URL;
  if (value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.origin === 'https://meet.google.com' && !url.username && !url.password && !url.search && !url.hash &&
        /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)) {
      return url.origin + url.pathname.replace(/\/$/, '');
    }
  } catch { /* invalid override */ }
  return undefined;
}
