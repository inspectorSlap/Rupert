import { settings } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import { COL, SUB } from '../firestore/collections';
import { SIGNALS, type SignalId } from './registry';
import type { SignalOutputs, Provenance } from './value';

function clean<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clean) as unknown as T;
  if (v && typeof v === 'object' && !(v as any).toMillis && !(v instanceof Date)) {
    return Object.fromEntries(Object.entries(v as any).filter(([, x]) => x !== undefined).map(([k, x]) => [k, clean(x)])) as T;
  }
  return v;
}

async function setRootFields(signal: SignalId, fields: Record<string, unknown>): Promise<void> {
  const root = db.collection(COL.signalOutputs).doc(signal);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(root);
    tx.set(root, { ...(snap.exists ? snap.data() : {}), ...clean(fields) });
  });
}

export async function publishSignalOutput<Id extends SignalId>(
  signal: Id, key: string, value: SignalOutputs[Id], provenance: Omit<Provenance, 'derivedAt'>,
): Promise<void> {
  let stored: unknown = value;
  if (signal === 'household' && settings.childKey !== 'child') {
    const { child, ...rest } = value as SignalOutputs['household'];
    stored = { ...rest, [settings.childKey]: child };
  }
  const record = clean({ key, value: stored, provenance: { ...provenance, derivedAt: new Date().toISOString() } });
  const root = db.collection(COL.signalOutputs).doc(signal);
  if (SIGNALS[signal].key === 'latest') {
    await setRootFields(signal, { signal, kind: SIGNALS[signal].kind, current: record, updatedAt: admin.firestore.Timestamp.now() });
    return;
  }
  await root.collection(SUB.series).doc(key).set(record);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(root);
    const curKey: string | undefined = snap.get('current.key');
    if (!curKey || key >= curKey) {
      tx.set(root, { signal, kind: SIGNALS[signal].kind, current: record, updatedAt: admin.firestore.Timestamp.now() });
    }
  });
}

export async function publishSignalCheckIn(signal: 'ai-usage', lastCheckIn: { status: string; at: string }): Promise<void> {
  await setRootFields(signal, { lastCheckIn });
}

export async function patchDisplayReading(signal: 'solar', adapterId: string, reading: SignalOutputs['solar']['readings'] extends Record<string, infer R> | undefined ? R : never): Promise<void> {
  const root = db.collection(COL.signalOutputs).doc(signal);
  await root.update(new admin.firestore.FieldPath('current', 'value', 'readings', adapterId), clean(reading),
    'updatedAt', admin.firestore.Timestamp.now()).catch((err: any) => {
    if (err?.code !== 5) throw err;
  });
}
