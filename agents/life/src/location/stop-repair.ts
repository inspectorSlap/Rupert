import { settings } from '../profile/settings';
import type { EvalPeriod } from './location-signal';
import { haversineM } from './location-signal';
import type { StopIdentity } from './stop-identity';
import { localDay } from '../platform/local-time';

export const SAME_FIX_MS = 60_000;

export const MOVED_M = 30;

export interface StoredStop {
  id: string;
  arrivedAt: string;
  leftAt: string;
  lat: number;
  lng: number;
  source?: string | null;
  placeName?: string | null;
  signal?: { dwellMin?: number | null; wanderRadiusM?: number | null; exitReason?: string | null } | null;
}

export type RepairKind = 'split' | 'trimmed';

export interface RepairGroup {
  kind: RepairKind;

  old: StoredStop[];

  parts: EvalPeriod[];
}

export interface SkippedStop { stop: StoredStop; reason: string }

export interface RepairPlan { groups: RepairGroup[]; skipped: SkippedStop[]; unchanged: number }

const etFmt = { format: (d: Date): string => localDay(d, settings.static.timezone) };

export const etDateOfMs = (ms: number): string => etFmt.format(new Date(ms));

export function planStopRepair(stored: StoredStop[], periods: EvalPeriod[]): RepairPlan {
  const away = periods.filter(p => p.meaningful && !p.atHome).sort((a, b) => a.startMs - b.startMs);
  const stops = stored.filter(s => s.source === 'signal' && s.arrivedAt && s.leftAt)
    .sort((a, b) => a.arrivedAt.localeCompare(b.arrivedAt) || a.id.localeCompare(b.id));
  const overlapping = (s: StoredStop) => {
    const a = Date.parse(s.arrivedAt), l = Date.parse(s.leftAt);
    return away.filter(p => p.startMs <= l && p.endMs >= a);
  };

  const inScope: { stop: StoredStop; parts: EvalPeriod[]; kind: RepairKind }[] = [];
  const skipped: SkippedStop[] = [];
  let unchanged = 0;
  for (const s of stops) {
    const a = Date.parse(s.arrivedAt), l = Date.parse(s.leftAt);
    const parts = overlapping(s);
    if (!parts.length) { skipped.push({ stop: s, reason: 'the replay finds no stop here' }); continue; }
    if (Math.abs(parts[0].startMs - a) > SAME_FIX_MS) {
      skipped.push({ stop: s, reason: `the replay starts this stop ${Math.round((parts[0].startMs - a) / 60000)} min off its stored arrival (an older engine difference)` });
      continue;
    }
    if (parts.some(p => p.endMs > l + SAME_FIX_MS)) {
      skipped.push({ stop: s, reason: 'the replay extends this stop past its stored end (not the merged-stop bug)' });
      continue;
    }
    const one = parts.length === 1 ? parts[0] : null;
    const same = one && Math.abs(one.endMs - l) <= SAME_FIX_MS && haversineM(one.centroid.lat, one.centroid.lng, s.lat, s.lng) <= MOVED_M;
    if (same) { unchanged++; continue; }
    inScope.push({ stop: s, parts, kind: parts.length > 1 ? 'split' : 'trimmed' });
  }

  const groups: RepairGroup[] = [];
  const key = (parts: EvalPeriod[]) => parts.map(p => `${p.startMs}-${p.endMs}`).join('|');
  const byKey = new Map<string, RepairGroup>();
  for (const x of inScope) {
    const k = key(x.parts);
    const g = byKey.get(k);
    if (g) g.old.push(x.stop);
    else { const ng: RepairGroup = { kind: x.kind, old: [x.stop], parts: x.parts }; byKey.set(k, ng); groups.push(ng); }
  }
  const safe: RepairGroup[] = [];
  for (const g of groups) {
    const mine = new Set(g.old.map(s => s.id));
    const clash = stops.find(s => !mine.has(s.id) && overlapping(s).some(p => g.parts.includes(p)));
    if (clash) { for (const s of g.old) skipped.push({ stop: s, reason: `a re-derived part also overlaps stored stop ${clash.id}` }); continue; }
    safe.push(g);
  }
  return { groups: safe, skipped, unchanged };
}

export function inheritedIdentity(kind: RepairKind, partIndex: number, olds: (StopIdentity | null | undefined)[]):
  Omit<StopIdentity, 'stopId'> | null {
  const ids = olds.filter((x): x is StopIdentity => !!x);
  if (!ids.length) return null;
  const rejected = [...new Set(ids.flatMap(i => i.rejected ?? []))];
  const confirmedNames = new Set(ids.map(i => i.confirmed?.name).filter(Boolean));
  const confirmed = confirmedNames.size === 1 ? ids.find(i => i.confirmed)!.confirmed! : null;
  const likely = ids.find(i => i.likely)?.likely ?? null;
  const out: Omit<StopIdentity, 'stopId'> = {};
  if (rejected.length) out.rejected = rejected;
  if (confirmed && (kind === 'trimmed' || partIndex === 0)) out.confirmed = confirmed;
  if (likely && kind === 'trimmed') out.likely = likely;
  return Object.keys(out).length ? out : null;
}

export function planHash(plan: RepairPlan): string {
  const s = plan.groups.map(g => [
    g.old.map(o => o.id).sort().join(','),
    g.parts.map(p => `${p.startMs}:${p.endMs}:${p.centroid.lat.toFixed(6)}:${p.centroid.lng.toFixed(6)}`).join(';'),
  ].join('>')).join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0') + `-${plan.groups.length}`;
}
