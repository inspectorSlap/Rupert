// What a ClickUp list's statuses mean. Each list has its own names for them, so a person says which is which on the dashboard
// (Configure, Ticket statuses). A list nobody has done that for is handled by the names in the settings, as before.
import * as logger from 'firebase-functions/logger';
import { z } from 'zod';
import { db } from '../firestore/admin';
import { getClickUpListsList } from '../firestore/db';
import { getConfig } from '../firestore/config';
import { CACHE_TTL_MS, CLICKUP_ERROR_TRUNCATE_CHARS } from '../utils/constants';
import { makeCache } from '../utils/cache';
import { settings } from '../profile/settings';

/** In the order a ticket goes through them. */
export const MEANINGS = ['waiting', 'working', 'checking', 'ready', 'live', 'closed'] as const;
export type Meaning = typeof MEANINGS[number];

/** The words the drafting rules and the draft judge already know each meaning by. */
export const STATUS_WORD: Record<Meaning, string> = {
  waiting: 'to do', working: 'in progress', checking: 'in review', ready: 'validate', live: 'deployed', closed: 'closed',
};
const OPEN: readonly Meaning[] = ['waiting', 'working', 'checking', 'ready'];
const FINISHED: readonly Meaning[] = ['live', 'closed'];

export interface ListStatus { name: string; type: string; color: string }
/** What a person saved for one list. `meanings` is keyed by the status in lower case. */
export interface StatusMap { meanings: Map<string, Meaning>; draftOn: Meaning[]; savedAtMs: number }

const COLLECTION = 'clickupStatusMeanings';
const keyOf = (status: string | null | undefined): string => (status ?? '').trim().toLowerCase();

export const meaningOf = (map: StatusMap, status: string | null | undefined): Meaning | undefined => map.meanings.get(keyOf(status));

export const statusesMeaning = (map: StatusMap, wanted: readonly Meaning[]): string[] =>
  [...map.meanings].filter(([, meaning]) => wanted.includes(meaning)).map(([status]) => status);

/** Open for finding the ticket again or listing it. A status nobody has explained counts as open until ClickUp closes the ticket. */
export const isOpen = (map: StatusMap, status: string, closedInClickUp: boolean): boolean => {
  const meaning = meaningOf(map, status);
  return meaning ? OPEN.includes(meaning) : !closedInClickUp;
};
/** Whether a ticket moved on to a later meaning, so the client has something new to hear. */
export const movedOn = (map: StatusMap, from: string, to: string): boolean =>
  MEANINGS.indexOf(meaningOf(map, to)!) > MEANINGS.indexOf(meaningOf(map, from)!);

export const isFinished = (map: StatusMap, status: string): boolean => FINISHED.includes(meaningOf(map, status)!);

const mapsCache = makeCache<Map<string, StatusMap>>();

/** The saved lists, by ClickUp list id. A failed read is an error: going by the old names instead could write to a client. */
export async function getStatusMaps(): Promise<Map<string, StatusMap>> {
  const cached = mapsCache.get(CACHE_TTL_MS.SHORT);
  if (cached) return cached;
  const snap = await db.collection(COLLECTION).get();
  return mapsCache.set(new Map(snap.docs.map(doc => {
    const { statuses, draftOn, savedAtMs } = doc.data() as { statuses: { status: string; meaning: Meaning }[]; draftOn: Meaning[]; savedAtMs: number };
    return [doc.id, { meanings: new Map(statuses.map(s => [s.status, s.meaning])), draftOn, savedAtMs }];
  })));
}

const NAMES: [Meaning, RegExp][] = [
  ['ready', /^(validate|validation|approved|staged|staging|on staging|uat|(ready for )?client (review|approval)|ready for client)$/],
  ['live', /^(deployed|complete|completed|live|released|published|in production)$/],
  ['checking', /^((in |internal |code )?review|(in )?qa|(in )?testing|(ready for )?internal (review|qa))$/],
  ['working', /^(in progress|in development|in design|doing|working|active)$/],
  ['waiting', /^(to do|todo|open|new|backlog|queued|planned|blocked|on hold|waiting|paused)$/],
  ['closed', /^(closed|done|cancelled|canceled|archived|won't do|duplicate)$/],
];

/** A starting point for a person to confirm. Nothing acts on it. */
export function suggestMeaning({ name, type }: Pick<ListStatus, 'name' | 'type'>): Meaning | null {
  const known = NAMES.find(([, pattern]) => pattern.test(keyOf(name)));
  if (known) return known[0];
  return type === 'open' ? 'waiting' : type === 'closed' || type === 'done' ? 'closed' : null;
}

const statusesCache = new Map<string, { at: number; statuses: ListStatus[] }>();

/** A list's own statuses, from ClickUp, in its order. */
export async function readListStatuses(listId: string, fresh = false): Promise<ListStatus[]> {
  const cached = statusesCache.get(listId);
  if (!fresh && cached && Date.now() - cached.at < CACHE_TTL_MS.SHORT) return cached.statuses;
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');
  const res = await fetch(`https://api.clickup.com/api/v2/list/${encodeURIComponent(listId)}`, { headers: { Authorization: token } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp read list failed ${res.status}: ${text.slice(0, CLICKUP_ERROR_TRUNCATE_CHARS)}`);
  }
  const data = await res.json() as { statuses?: { status: string; type?: string; color?: string; orderindex?: number | string }[] };
  const statuses = [...(data.statuses ?? [])]
    .sort((a, b) => Number(a.orderindex ?? 0) - Number(b.orderindex ?? 0))
    .map(s => ({ name: s.status, type: s.type ?? 'custom', color: s.color ?? '#cccccc' }));
  statusesCache.set(listId, { at: Date.now(), statuses });
  return statuses;
}

/** The statuses to look for an existing ticket in, or null for a list nobody has explained. */
export async function openStatusNames(listId: string): Promise<string[] | null> {
  const map = (await getStatusMaps()).get(listId);
  if (!map) return null;
  try {
    return (await readListStatuses(listId)).filter(s => isOpen(map, s.name, s.type === 'closed' || s.type === 'done')).map(s => s.name);
  } catch (err) {
    logger.warn('Could not read the list\'s statuses; using the saved ones', { listId, err: (err as Error).message });
    return statusesMeaning(map, OPEN);
  }
}

/** The status that closes a ticket on this list. A list nobody has explained keeps "Closed". */
export async function closingStatus(listId: string): Promise<string> {
  const map = (await getStatusMaps()).get(listId);
  if (!map) return 'Closed';
  const statuses = await readListStatuses(listId);
  const closing = [...statuses.filter(s => s.type === 'closed'), ...statuses.filter(s => s.type !== 'closed')];
  const found = closing.find(s => meaningOf(map, s.name) === 'closed') ?? closing.find(s => s.type === 'closed');
  if (!found) throw new Error('No status on this ClickUp list closes a ticket');
  return found.name;
}

/** The names that draft a reply on a list nobody has explained: its brand's own, or everyone's. */
export function namedTriggers(
  brandId: string | undefined, cfg: { draftTriggerStatuses: string[]; perBrandDraftTriggers?: Record<string, string[]> },
): string[] {
  return (brandId && cfg.perBrandDraftTriggers?.[brandId]) || cfg.draftTriggerStatuses;
}

export interface StatusPageList {
  listId: string; name: string; brandId: string;
  saved: boolean;
  /** Set when ClickUp could not be read. The statuses are then the saved ones. */
  error?: string;
  statuses: { name: string; color: string; meaning: Meaning | null; suggested: boolean }[];
  draftOn: Meaning[];
  /** The statuses that draft a reply today, in lower case. */
  draftsNow: string[];
  /** The direct-release tag, on a list whose tickets carry it. */
  directReleaseTag?: string;
}

/** Everything the page shows: each configured list with its real statuses, and either what was saved or a suggestion. */
export async function statusPage(fresh = false): Promise<StatusPageList[]> {
  const [lists, cfg, maps] = await Promise.all([getClickUpListsList(), getConfig(), getStatusMaps()]);
  return Promise.all(lists.filter(list => list.clickupListId).map(async list => {
    const map = maps.get(list.clickupListId);
    const triggers = namedTriggers(list.brandId, cfg).map(keyOf);
    const base = {
      listId: list.clickupListId, name: list.displayName, brandId: list.brandId, saved: !!map,
      draftsNow: map ? statusesMeaning(map, map.draftOn) : triggers,
      ...(settings.clickup.directReleaseBrands?.includes(list.brandId) ? { directReleaseTag: settings.clickup.directReleaseTag } : {}),
    };
    let found: ListStatus[];
    try {
      found = await readListStatuses(list.clickupListId, fresh);
    } catch (err) {
      return {
        ...base, error: (err as Error).message, draftOn: map?.draftOn ?? [],
        statuses: [...map?.meanings ?? []].map(([name, meaning]) => ({ name, color: '#cccccc', meaning, suggested: false })),
      };
    }
    const statuses = found.map(status => {
      const saved = map && meaningOf(map, status.name);
      return { name: status.name, color: status.color, meaning: saved ?? suggestMeaning(status), suggested: !saved };
    });
    return {
      ...base, statuses,
      draftOn: map?.draftOn ?? MEANINGS.filter(meaning => statuses.some(s => s.meaning === meaning && triggers.includes(keyOf(s.name)))),
    };
  }));
}

const SavedMeanings = z.object({
  listId: z.string().regex(/^[\w-]{1,100}$/),
  statuses: z.array(z.object({ status: z.string().trim().min(1).max(200), meaning: z.enum(MEANINGS) }).strict()).min(1).max(200),
  draftOn: z.array(z.enum(MEANINGS)).max(MEANINGS.length),
}).strict();

export class StatusMeaningsRejected extends Error {}

async function requireConfiguredList(listId: string): Promise<void> {
  if (!(await getClickUpListsList()).some(list => list.clickupListId === listId)) throw new StatusMeaningsRejected('That list is not set up under Routing');
}

export async function saveStatusMeanings(input: unknown): Promise<void> {
  const parsed = SavedMeanings.safeParse(input);
  if (!parsed.success) throw new StatusMeaningsRejected('Give each status one of the meanings on the page');
  const { listId, draftOn } = parsed.data;
  const statuses = parsed.data.statuses.map(({ status, meaning }) => ({ status: keyOf(status), meaning }));
  if (new Set(statuses.map(s => s.status)).size !== statuses.length) throw new StatusMeaningsRejected('A status was given twice');
  await requireConfiguredList(listId);
  await db.collection(COLLECTION).doc(listId).set({ statuses, draftOn: MEANINGS.filter(m => draftOn.includes(m)), savedAtMs: Date.now() });
  mapsCache.invalidate();
  logger.info('ClickUp status meanings saved', { listId, statuses: statuses.length, draftOn });
}

/** Back to the names in the settings. */
export async function forgetStatusMeanings(listId: unknown): Promise<void> {
  const parsed = SavedMeanings.shape.listId.safeParse(listId);
  if (!parsed.success) throw new StatusMeaningsRejected('Name a list');
  await db.collection(COLLECTION).doc(parsed.data).delete();
  mapsCache.invalidate();
}
