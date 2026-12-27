import { settings } from '../profile/settings';
import { etDate } from '../brain/freshness';
import { placeLabel, type PlaceSource } from '../location/stop-identity';

export const RECENT_WEEK_DAYS = 7;
export const RECENT_LOOKBACK_DAYS = 90;

export interface RecentStop {
  arrivedAt: string;
  leftAt?: string | null;
  placeName?: string | null;
  placeSource?: PlaceSource | null;
  signal?: { dwellMin?: number | null } | null;
}
export interface RecentPlace {
  place: string; label: string; confidence: PlaceSource;
  visitsThisWeek: number; dwellMinThisWeek: number; visitsPriorDays: number;

  lastVisitBeforeWeek?: string;
}
export interface RecentUnnamedStop { arrived: string; dwellMin: number | null }
export interface RecentVisits { date: string; places: RecentPlace[]; unnamed: RecentUnnamedStop[] }

const DAY_MS = 86_400_000;
const dayIndex = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
const RANK: Record<PlaceSource, number> = { confirmed: 3, likely: 2, guess: 1 };

function dwellOf(s: RecentStop): number | null {
  if (typeof s.signal?.dwellMin === 'number') return s.signal.dwellMin;
  return s.leftAt ? Math.round((Date.parse(s.leftAt) - Date.parse(s.arrivedAt)) / 60_000) : null;
}

export function summarizeRecentVisits(stops: RecentStop[], date: string): RecentVisits {
  const places = new Map<string, RecentPlace>();
  const priorVisits = new Map<string, number>();
  const lastPrior = new Map<string, string>();
  const unnamed: RecentUnnamedStop[] = [];
  for (const s of stops) {
    const ageDays = dayIndex(date) - dayIndex(etDate(s.arrivedAt));
    if (ageDays < 0 || ageDays >= RECENT_LOOKBACK_DAYS) continue;
    const name = s.placeName?.trim() || null;
    const key = name?.toLowerCase() ?? null;
    if (ageDays >= RECENT_WEEK_DAYS) {
      if (key) {
        priorVisits.set(key, (priorVisits.get(key) ?? 0) + 1);
        const last = lastPrior.get(key);
        if (!last || Date.parse(s.arrivedAt) > Date.parse(last)) lastPrior.set(key, s.arrivedAt);
      }
      continue;
    }
    if (!name || !key) { unnamed.push({ arrived: s.arrivedAt, dwellMin: dwellOf(s) }); continue; }
    const tier: PlaceSource = s.placeSource ?? 'guess';
    const p = places.get(key) ?? { place: name, label: name, confidence: tier, visitsThisWeek: 0, dwellMinThisWeek: 0, visitsPriorDays: 0 };
    p.visitsThisWeek++;
    p.dwellMinThisWeek += dwellOf(s) ?? 0;
    if (RANK[tier] > RANK[p.confidence]) p.confidence = tier;
    places.set(key, p);
  }
  const rows = [...places].map(([key, p]) => ({
    ...p,
    label: placeLabel({ placeName: p.place, placeSource: p.confidence }) ?? p.place,
    dwellMinThisWeek: Math.round(p.dwellMinThisWeek),
    visitsPriorDays: priorVisits.get(key) ?? 0,
    ...(lastPrior.has(key) ? { lastVisitBeforeWeek: lastPrior.get(key) } : {}),
  })).sort((a, b) => b.visitsThisWeek - a.visitsThisWeek || b.dwellMinThisWeek - a.dwellMinThisWeek || a.place.localeCompare(b.place));
  unnamed.sort((a, b) => a.arrived.localeCompare(b.arrived));
  return { date, places: rows, unnamed };
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: settings.static.timezone, hour: 'numeric', minute: '2-digit' });

export function formatRecentVisits(rv: RecentVisits | null | undefined): string {
  if (!rv) return 'RECENT PLACES: not available (the location read failed).';
  const lines = [
    ...rv.places.map(p => `- ${p.label} (${p.confidence}): ${p.visitsThisWeek} visit${p.visitsThisWeek === 1 ? '' : 's'}, ${p.dwellMinThisWeek} min this week; ${p.visitsPriorDays} in the 83 days before${p.lastVisitBeforeWeek ? `; last before that: ${etDate(p.lastVisitBeforeWeek)} ${clock(p.lastVisitBeforeWeek)}` : ''}`),
    ...rv.unnamed.map(u => `- unnamed stop, arrived ${clock(u.arrived)}, ${u.dwellMin ?? 'unknown'} min`),
  ];
  return ['RECENT PLACES (last 7 days; "before" = the 83 days before that):', ...(lines.length ? lines : ['- no stops this week'])].join('\n');
}
