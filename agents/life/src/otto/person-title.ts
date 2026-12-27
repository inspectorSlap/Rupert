import { settings } from '../profile/settings';
export const OTTO_TAG = settings.calendarTag;
export const OTTO_CHILD = settings.childName;

const TAG_RE = new RegExp(OTTO_TAG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');

export function humanCalendarTitle(title: string | undefined | null): string {
  const t = String(title ?? '');
  if (!t.toLowerCase().includes(OTTO_TAG)) return t;
  const rest = t.replace(TAG_RE, '').replace(/\s{2,}/g, ' ').replace(/^[\s:–—-]+/, '').trim();
  return rest ? `${OTTO_CHILD}: ${rest}` : `${OTTO_CHILD}'s event`;
}

export const FAMILY_IDENTITY = settings.familyIdentity;
