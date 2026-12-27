// The only reader and writer of `groceryFindings` (what the script found, by day of the shop) and `groceryPlans` (Rupert's
// plan for it). Saving findings is what asks for a plan: entry/groceries.ts runs on the write.
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COL } from '../firestore/collections';
import { readShopDay } from './day';
import { FindingsSchema, type Findings } from './findings';
import { PlanSchema, type Plan, type Planned } from './plan-shape';

/** Longer than planning can run. After this an unfinished one may be taken over. */
const CLAIM_MS = 5 * 60_000;

const StoredSchema = z.object({
  day: z.iso.date(), hash: z.string(), status: z.enum(['running', 'done', 'failed']), startedAt: z.instanceof(Timestamp),
  plan: PlanSchema.optional(), model: z.string().optional(), error: z.string().optional(),
});
export type StoredPlan = z.infer<typeof StoredSchema>;

/** `askedAt` makes asking again for the same day a change, so a failed plan can be retried. */
export async function saveFindings(db: Firestore, findings: Findings, nowMs: number): Promise<void> {
  const f = FindingsSchema.parse(findings);
  await db.collection(COL.groceryFindings).doc(f.day).set({ ...f, askedAt: Timestamp.fromMillis(nowMs) });
}

export function parseFindings(data: unknown): Findings {
  const { askedAt: _, ...f } = data as Record<string, unknown>;
  return FindingsSchema.parse(f);
}

export async function readFindings(db: Firestore, day: string): Promise<Findings | null> {
  const doc = await db.collection(COL.groceryFindings).doc(day).get();
  return doc.exists ? parseFindings(doc.data()) : null;
}

const planRef = (db: Firestore, day: string) => db.collection(COL.groceryPlans).doc(day);

/** Take the planning of these findings. False when it is done or someone else has it: the trigger can fire twice. */
export async function claimPlan(db: Firestore, day: string, hash: string, nowMs: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(planRef(db, day));
    const r = doc.exists ? StoredSchema.parse(doc.data()) : undefined;
    if (r?.hash === hash && (r.status === 'done' || (r.status === 'running' && nowMs - r.startedAt.toMillis() < CLAIM_MS))) return false;
    // The last good plan stays while the next is made, so there is something to show.
    tx.set(planRef(db, day), { day, hash, status: 'running', startedAt: Timestamp.fromMillis(nowMs), ...(r?.plan ? { plan: r.plan } : {}) });
    return true;
  });
}

/** Settle the plan, unless newer findings for the day have taken its place. */
export async function settlePlan(db: Firestore, day: string, hash: string, outcome: Planned | { error: string }): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const doc = await tx.get(planRef(db, day));
    if (doc.get('hash') !== hash || doc.get('status') !== 'running') return false;
    tx.update(planRef(db, day), 'error' in outcome ? { status: 'failed', error: outcome.error.slice(0, 500) } : { status: 'done', ...outcome });
    return true;
  });
}

/** Keep the last day's plan to show while the new day's is made. One already made for that day stays. */
export async function carryPlan(db: Firestore, plan: Plan, day: string, nowMs: number): Promise<void> {
  await db.runTransaction(async (tx) => {
    const doc = await tx.get(planRef(db, day));
    // Its hash is no findings' hash, so the first findings for the day take it over.
    if (doc.exists) return;
    // What couldn't wait for the old day may well wait for the new one.
    const inTime = <T extends Pick<Plan['list'][number], 'neededBy' | 'whenWhy'>>(i: T): T => (i.neededBy && i.neededBy >= day ? { ...i, neededBy: null, whenWhy: null } : i);
    tx.set(planRef(db, day), {
      day, hash: 'carried', status: 'running', startedAt: Timestamp.fromMillis(nowMs), plan: { ...plan, suggestedDay: null, items: plan.items.map(inTime), list: plan.list.map(inTime) },
    });
  });
}

export async function readPlan(db: Firestore, day: string): Promise<StoredPlan | null> {
  const doc = await planRef(db, day).get();
  return doc.exists ? StoredSchema.parse(doc.data()) : null;
}

/** The plan for the next shop; the latest there is until that one is asked for. */
export async function currentPlan(db: Firestore): Promise<StoredPlan | null> {
  const next = await readShopDay(db);
  return (next && await readPlan(db, next.day)) ?? latestPlan(db);
}

/** The plan for the latest shop, whatever became of it. */
export async function latestPlan(db: Firestore): Promise<StoredPlan | null> {
  const snap = await db.collection(COL.groceryPlans).orderBy('day', 'desc').limit(1).get();
  return snap.empty ? null : StoredSchema.parse(snap.docs[0]!.data());
}
