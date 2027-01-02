import { childFromStored } from '../household/stored';
import { db, admin } from '../firestore/admin';
import { withStopIdentities } from '../location/stop-identity';
import { COL, SUB } from '../firestore/collections';
import { SIGNALS, type SignalId, type DailyId } from './registry';
import type { SignalValue, SignalOutputs, Provenance, DailyValue, DailyOutputs } from './value';
import { mintSignalValue, mintDailyValue } from './internal/mint';
import { scrubLegacySolarOutput } from './solar-view';
import { RAW } from './raw-collections';

type DayId = { [K in SignalId]: (typeof SIGNALS)[K]['key'] extends 'day' ? K : never }[SignalId];

function mint<Id extends SignalId>(signal: Id, rec: any): SignalValue<Id> | null {
  if (!rec || rec.value == null) return null;
  if (signal === 'household') return mintSignalValue(signal, String(rec.key), childFromStored(rec.value) as SignalOutputs[Id], rec.provenance as Provenance);
  return mintSignalValue(signal, String(rec.key), (signal === 'solar' ? scrubLegacySolarOutput(rec.value) : rec.value) as SignalOutputs[Id], rec.provenance as Provenance);
}

const root = (id: SignalId) => db.collection(COL.signalOutputs).doc(id);

export const SignalReader = {

  async current<Id extends SignalId>(id: Id): Promise<SignalValue<Id> | null> {
    const snap = await root(id).get();
    return snap.exists ? mint(id, snap.get('current')) : null;
  },


  async day<Id extends DayId>(id: Id, date: string): Promise<SignalValue<Id> | null> {
    const snap = await root(id).collection(SUB.series).doc(date).get();
    return snap.exists ? mint(id, snap.data()) : null;
  },


  async series<Id extends DayId>(id: Id, window: { from: string; to: string }): Promise<SignalValue<Id>[]> {
    const snap = await root(id).collection(SUB.series)
      .where('key', '>=', window.from).where('key', '<=', window.to).orderBy('key', 'asc').get();
    return snap.docs.map(d => mint(id, d.data())).filter((v): v is SignalValue<Id> => v != null);
  },


  async daily<Id extends DailyId>(id: Id, window: { from: string; to: string }): Promise<DailyValue<Id>[]> {
    const snap = await root(id).collection(SUB.daily)
      .where('key', '>=', window.from).where('key', '<=', window.to).orderBy('key', 'asc').get();
    return snap.docs.map(d => d.data()).filter(r => r?.value != null)
      .map(r => mintDailyValue(id, String(r.key), r.value as DailyOutputs[Id], r.provenance as Provenance));
  },


  async recent<Id extends DayId>(id: Id, n: number, opts: { onOrBefore?: string } = {}): Promise<SignalValue<Id>[]> {
    let q: FirebaseFirestore.Query = root(id).collection(SUB.series);
    if (opts.onOrBefore) q = q.where('key', '<=', opts.onOrBefore);
    const snap = await q.orderBy('key', 'desc').limit(Math.max(1, n)).get();
    return snap.docs.map(d => mint(id, d.data())).filter((v): v is SignalValue<Id> => v != null);
  },


  async latestEndedSleepDate(now: Date = new Date()): Promise<string | null> {
    for (const n of await SignalReader.recent('sleep', 10)) {
      const end = n.value.endTime;
      if (end && new Date(end).getTime() <= now.getTime()) return String(n.value.sessionDate ?? n.key);
    }
    return null;
  },


  async locationWindow(sinceIso: string, limit = 200): Promise<SignalValue<'location'>> {
    const [cur, snap] = await Promise.all([
      SignalReader.current('location'),
      db.collection(RAW.locationHistory).where('type', '==', 'stop').where('arrivedAt', '>=', sinceIso)
        .orderBy('arrivedAt', 'desc').limit(limit).get(),
    ]);
    return mintSignalValue('location', 'window', {
      device: cur?.value.device ?? null,
      stops: await withStopIdentities(snap.docs.map(d => ({ id: d.id, ...(d.data() as any) }))),
      stopsSince: sinceIso,
    }, { from: [`${RAW.locationHistory}?type=stop&arrivedAt>=${sinceIso}`], sources: ['rupert_director'], derivedAt: new Date().toISOString() });
  },


  async feedHealth(): Promise<{ adapterId: string; status: 'ok' | 'empty' | 'error'; count: number; error: string | null; at: string | null; everyMin: number | null; refused: string[] }[]> {
    const snap = await db.collection(RAW.adapterState).get();
    return snap.docs.filter(d => d.get('lastPoll')).map(d => {
      const p = d.get('lastPoll');
      return { adapterId: d.id, status: p.status, count: p.count ?? 0, error: p.error ?? null, at: p.at?.toDate?.().toISOString() ?? null, everyMin: typeof p.everyMin === 'number' ? p.everyMin : null, refused: p.refused ?? [] };
    });
  },


  async phoneStepFeed(): Promise<{ receivedAt: string | null; records: number }> {
    const snap = await db.collection(RAW.phoneStepRecords).orderBy('receivedAt', 'desc').limit(1).get();
    const d = snap.docs[0];
    if (!d) return { receivedAt: null, records: 0 };
    return { receivedAt: d.get('receivedAt')?.toDate?.().toISOString() ?? null, records: (d.get('records') ?? []).length };
  },


  async thresholdEvents(id: 'solar', window: { start: Date; end: Date }): Promise<Record<string, unknown>[]> {
    const scriptName = SIGNALS[id].script;
    const s = await db.collection(COL.scripts).where('functionName', '==', scriptName).limit(1).get();
    if (s.empty) return [];
    const snap = await db.collection(COL.signalThresholdEvents)
      .where('scriptId', '==', s.docs[0].id)
      .where('at', '>=', admin.firestore.Timestamp.fromDate(window.start))
      .where('at', '<=', admin.firestore.Timestamp.fromDate(window.end))
      .orderBy('at', 'asc').get();
    return snap.docs.map(d => ({ ...d.data(), at: d.get('at')?.toDate?.().toISOString() ?? null }));
  },
};

export type { SignalValue, SignalOutputs } from './value';
export type { SignalId } from './registry';
