import { settings } from '../profile/settings';

export const DIRECT_RELEASE_TAG = settings.clickup.directReleaseTag;

export const DIRECT_RELEASE_TRIGGER_STATUSES: readonly string[] = ['deployed'];

export const DIRECT_RELEASE_LABEL = DIRECT_RELEASE_TAG.toUpperCase();

export const DIRECT_RELEASE_FIELD = 'is' + DIRECT_RELEASE_TAG.split(/[^a-z0-9]+/i).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('');

type TagLike = string | { name?: string | null } | null | undefined;

export function hasDirectReleaseTag(tags: readonly TagLike[] | null | undefined): boolean {
  if (!tags) return false;
  return tags.some((t) => {
    const name = typeof t === 'string' ? t : (t?.name ?? '');
    return name.trim().toLowerCase() === DIRECT_RELEASE_TAG;
  });
}
