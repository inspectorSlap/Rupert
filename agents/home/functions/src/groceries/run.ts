// One plan for one shop's findings, start to finish.
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { homeDay } from '../platform/home';
import { readList } from '../shopping/list';
import { itemId, keyOf, refreshFeed } from './feed';
import { findingsHash, type OnList } from './findings';
import { marketDigest, readMarket } from './market';
import { INSTRUCTIONS, planShop } from './plan';
import type { Plan } from './plan-shape';
import { readShop, type Shop } from './shop';
import { claimPlan, parseFindings, readPlan, settlePlan } from './store';

/** Tell the tablet. A feed that can't be built never costs the plan: the next change builds it again. */
async function tell(db: Firestore, nowMs: number): Promise<void> {
  await refreshFeed(db, nowMs).catch((err) => { logger.error('groceries: the feed was not built', { err: (err as Error)?.message }); });
}

/** A plan made again keeps what a person ticked on the last one, whether or not Rupert says it again. Pure. */
export function keepChosen(plan: Plan, last: Plan | undefined, shop: Shop | null, day: string): Plan {
  const has = new Set(plan.items.map(keyOf));
  const chosen = (last?.items ?? []).filter((i) => !has.has(keyOf(i)) && shop?.edits[itemId(day, keyOf(i))]?.in === true);
  return chosen.length ? { ...plan, items: [...plan.items, ...chosen] } : plan;
}

export async function planShopOnce(
  db: Firestore, data: unknown, nowMs: number, plan: typeof planShop = planShop,
): Promise<{ status: 'skipped' | 'done' | 'failed'; leftOut?: number; error?: string }> {
  const findings = parseFindings(data);
  const { day } = findings, today = homeDay(nowMs);
  // Asked for a day that has passed, there is nothing to plan.
  if (day < today) return { status: 'skipped' };
  const list = (await readList(db)).map((l): OnList => ({ name: l.name, quantity: l.quantity, unit: l.unit, added: homeDay(Date.parse(l.addedAt)) }));
  const market = await readMarket(db, nowMs);
  const hash = findingsHash(findings, list, [INSTRUCTIONS, marketDigest(market)]);
  const last = await readPlan(db, day);
  if (!(await claimPlan(db, day, hash, nowMs))) return { status: 'skipped' };
  await tell(db, nowMs);
  try {
    const planned = await plan(findings, { today, list }, market);
    // Read now, so a tick made while he was planning counts.
    await settlePlan(db, day, hash, { ...planned, plan: keepChosen(planned.plan, last?.plan, await readShop(db, day), day) });
    await tell(db, nowMs);
    return { status: 'done', leftOut: planned.plan.leftOut.length };
  } catch (err) {
    const error = (err as Error)?.message ?? String(err);
    await settlePlan(db, day, hash, { error });
    await tell(db, nowMs);
    return { status: 'failed', error: error.slice(0, 300) };
  }
}
