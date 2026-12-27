import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { RAW } from '../signals/raw-collections';
import { runLocationEngine, resolveConfig, type Fix } from '../location/location-signal';
import { planStopRepair, inheritedIdentity, planHash, etDateOfMs, type StoredStop, type RepairPlan } from '../location/stop-repair';
import { effectivePlace, placeLabel, readStopIdentities, type StopIdentity } from '../location/stop-identity';
import { listConfirmedPlaces } from '../location/place-corpus';
import { listRoutinePlaces } from '../location/routine-places';
import { HOME_LAT, HOME_LNG } from '../utils/constants';
import { buildStopDoc, LOCATION_SIGNAL_SCRIPT_ID } from './location';
import { refreshLocation } from './refresh';


const DAY_MS = 86_400_000;
const isDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const shiftDate = (d: string, days: number) => new Date(Date.parse(`${d}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const etClock = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: settings.static.timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

async function loadFixes(from: string, to: string): Promise<Fix[]> {
  const snap = await db.collection(RAW.rawHealthIngests).where('sessionDate', '>=', from).where('sessionDate', '<=', to)
    .select('payload.location', 'ingestedAt').get();
  const fixes: Fix[] = [];
  for (const d of snap.docs) {
    const loc = d.get('payload.location');
    const tMs = d.get('ingestedAt')?.toMillis?.() ?? null;
    if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number' && tMs) {
      fixes.push({
        lat: loc.lat, lng: loc.lng, tMs,
        ...(loc.accuracyMeters != null ? { accuracyM: loc.accuracyMeters } : {}),
        ...(loc.activityStatus ? { activity: loc.activityStatus } : {}),
      });
    }
  }
  return fixes.sort((a, b) => a.tMs - b.tMs);
}

export interface RepairRequest { from: string; to: string; dryRun?: boolean; approvedPlanHash?: string }

interface PartView {
  arrivedAt: string; leftAt: string; arrivedEt: string; leftEt: string; dateEt: string; leftDateEt: string;
  dwellMin: number; lat: number; lng: number; wanderRadiusM: number; exitReason: string;
  place: string | null; placeSource: string; inherited: Omit<StopIdentity, 'stopId'> | null;
}

export async function repairLocationStops(req: RepairRequest): Promise<Record<string, unknown>> {
  if (!isDate(req.from) || !isDate(req.to) || req.from > req.to) throw new Error('from and to (YYYY-MM-DD, from <= to) required');
  const dryRun = req.dryRun !== false;

  const cfgSnap = await db.collection(COL.scripts).doc(LOCATION_SIGNAL_SCRIPT_ID).get();
  const cfg = resolveConfig(cfgSnap.exists ? (cfgSnap.data()?.config as Record<string, number>) : undefined);
  const fixes = await loadFixes(shiftDate(req.from, -1), shiftDate(req.to, 1));
  if (HOME_LAT == null || HOME_LNG == null) throw new Error('Configure home coordinates before location repair');
  const HOME = { lat: HOME_LAT, lng: HOME_LNG };
  const periods = runLocationEngine(fixes, cfg, HOME).periods;

  const storedSnap = await db.collection(RAW.locationHistory).where('type', '==', 'stop')
    .where('arrivedAt', '>=', `${shiftDate(req.from, -1)}T00:00:00Z`).where('arrivedAt', '<', `${shiftDate(req.to, 2)}T00:00:00Z`)
    .orderBy('arrivedAt', 'desc').get();
  const stored: StoredStop[] = storedSnap.docs.map(d => ({ id: d.id, ...(d.data() as any) }))
    .filter(s => s.date >= req.from && s.date <= req.to);
  const plan: RepairPlan = planStopRepair(stored, periods);
  const hash = planHash(plan);

  const identities = await readStopIdentities(plan.groups.flatMap(g => g.old.map(o => o.id)));
  const [corpus, routines] = await Promise.all([listConfirmedPlaces().catch(() => []), listRoutinePlaces().catch(() => [])]);

  const built = [];
  for (const g of plan.groups) {
    const olds = g.old.map(o => identities.get(o.id) ?? null);
    const parts = [];
    for (const [i, p] of g.parts.entries()) {
      const b = await buildStopDoc(p, { corpus, routines });
      const inherited = inheritedIdentity(g.kind, i, olds);
      parts.push({ period: p, doc: b.doc, inherited });
    }
    built.push({ group: g, parts });
  }

  const view = built.map(({ group, parts }) => ({
    kind: group.kind,
    dateEt: etDateOfMs(Date.parse(group.old[0].arrivedAt)),
    old: group.old.map(o => {
      const a = Date.parse(o.arrivedAt), l = Date.parse(o.leftAt);
      const id = identities.get(o.id) ?? null;
      const eff = effectivePlace(o as any, id);
      return {
        id: o.id, arrivedAt: o.arrivedAt, leftAt: o.leftAt, arrivedEt: etClock(a), leftEt: etClock(l),
        dateEt: etDateOfMs(a), storedDate: (o as any).date ?? null, dwellMin: o.signal?.dwellMin ?? Math.round((l - a) / 60000),
        lat: o.lat, lng: o.lng, wanderRadiusM: o.signal?.wanderRadiusM ?? null, exitReason: o.signal?.exitReason ?? null,
        place: placeLabel(eff), placeSource: eff.placeSource,
      };
    }),
    parts: parts.map(({ period: p, doc, inherited }): PartView => {
      const eff = effectivePlace(doc as any, inherited ? { stopId: '', ...inherited } : null);
      return {
        arrivedAt: String(doc.arrivedAt), leftAt: String(doc.leftAt), arrivedEt: etClock(p.startMs), leftEt: etClock(p.endMs),
        dateEt: String(doc.date), leftDateEt: etDateOfMs(p.endMs), dwellMin: p.dwellMin,
        lat: p.centroid.lat, lng: p.centroid.lng, wanderRadiusM: p.wanderRadiusM, exitReason: p.exitReason,
        place: placeLabel(eff), placeSource: eff.placeSource, inherited,
      };
    }),
  }));
  const dateErrors = view.flatMap(v => v.parts.filter(p => p.dateEt !== etDateOfMs(Date.parse(p.arrivedAt))).map(p => p.arrivedAt));
  const summary = {
    from: req.from, to: req.to, config: cfg, fixes: fixes.length, storedStops: stored.length,
    unchanged: plan.unchanged, groups: plan.groups.length, replaced: plan.groups.reduce((n, g) => n + g.old.length, 0),
    newStops: plan.groups.reduce((n, g) => n + g.parts.length, 0), planHash: hash, dateErrors,
    skipped: plan.skipped.map(s => ({ id: s.stop.id, arrivedAt: s.stop.arrivedAt, place: s.stop.placeName ?? null, reason: s.reason })),
    diff: view,
  };
  if (dateErrors.length) throw new Error(`refusing: ${dateErrors.length} part(s) dated off their arrival's local day`);
  if (dryRun) return { dryRun: true, ...summary };
  if (req.approvedPlanHash !== hash) {
    return { dryRun: false, applied: false, error: `plan changed or not approved: approvedPlanHash ${req.approvedPlanHash ?? '(none)'} != ${hash}`, ...summary };
  }

  const repairId = `loc-repair-${new Date().toISOString().slice(0, 10)}-${hash}`;
  const at = admin.firestore.Timestamp.now();
  const written: { old: string[]; new: string[] }[] = [];
  for (const { group, parts } of built) {
    const batch = db.batch();
    const oldIds = group.old.map(o => o.id);
    const newRefs = parts.map(() => db.collection(RAW.locationHistory).doc());
    parts.forEach(({ doc, inherited }, i) => {
      batch.set(newRefs[i], { ...doc, repair: { id: repairId, kind: group.kind, supersedes: oldIds, part: i + 1, of: parts.length, at } });
      if (inherited) batch.set(db.collection(COL.stopIdentities).doc(newRefs[i].id), { stopId: newRefs[i].id, ...inherited, inheritedFrom: oldIds, updatedAt: at });
    });
    for (const id of oldIds) {
      batch.update(db.collection(RAW.locationHistory).doc(id), {
        type: 'stop_superseded', supersededBy: newRefs.map(r => r.id), supersededAt: at, repairId,
        repairReason: group.kind === 'split' ? 'merged two places into one stop (pre-#207 engine)' : 'a stray departure tail moved the stop (pre-#207 engine)',
      });
    }
    await batch.commit();
    written.push({ old: oldIds, new: newRefs.map(r => r.id) });
  }
  await refreshLocation();
  logger.info('location repair applied', { repairId, groups: written.length, written });
  return { dryRun: false, applied: true, repairId, written, ...summary };
}
