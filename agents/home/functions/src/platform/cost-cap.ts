// The monthly cost cap. A Google
// budget only sends alerts, so the cap is this: the budget publishes its running cost to Pub/Sub several times a day, and at
// the cap RupertHome unlinks its own project from billing. Everything billed in the project then stops until operator links it
// again; the house keeps showing its last good copy. Cost data arrives hours late, so a burst can pass the cap first.
import { GoogleAuth } from 'google-auth-library';
import { logger } from 'firebase-functions/v2';
import { z } from 'zod';
import { PROJECT_ID } from './runtime';

export const CAP_USD = 15;
/** The budgets that may trip the cap. Any other budget sent to the topic is ignored. The first is for a billing account in US
 *  dollars. Google bills in the account's own currency, so elsewhere the cap is the amount of the budget itself. */
export const CAP_BUDGET = `${PROJECT_ID} monthly $${CAP_USD}`;
export const OWN_CAP_BUDGET = `${PROJECT_ID} monthly cap`;

const BudgetNoticeSchema = z.object({ budgetDisplayName: z.string(), costAmount: z.number().min(0), currencyCode: z.string().regex(/^[A-Z]{3}$/), budgetAmount: z.number().optional() });

/** What the cap is for this notice, or null when the budget is another's. */
function capOf(n: z.infer<typeof BudgetNoticeSchema>): number | null {
  if (n.budgetDisplayName === CAP_BUDGET && n.currencyCode === 'USD') return CAP_USD;
  if (n.budgetDisplayName !== CAP_BUDGET && n.budgetDisplayName !== OWN_CAP_BUDGET) return null;
  if (!n.budgetAmount || n.budgetAmount <= 0) throw new Error(`cost cap: the notice for "${n.budgetDisplayName}" names no amount`);
  return n.budgetAmount;
}

/** Pure. Throws on a notice it can't read: an unread cost must never pass for a low one. */
export function overCap(notice: unknown): boolean {
  const n = BudgetNoticeSchema.parse(notice), cap = capOf(n);
  return cap !== null && n.costAmount >= cap;
}

const billingToken = () => new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-billing'] }).getAccessToken();

export async function unlinkBilling(token: () => Promise<string | null | undefined> = billingToken, fetchFn: typeof fetch = fetch): Promise<void> {
  const res = await fetchFn(`https://cloudbilling.googleapis.com/v1/projects/${PROJECT_ID}/billingInfo`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ billingAccountName: '' }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`cost cap: billing not unlinked (HTTP ${res.status})`);
}

export async function enforceCap(notice: unknown, unlink: () => Promise<void> = unlinkBilling): Promise<boolean> {
  if (!overCap(notice)) return false;
  const { costAmount: cost, currencyCode: currency } = BudgetNoticeSchema.parse(notice);
  logger.error('cost cap reached: unlinking this project from billing', { cost, currency });
  await unlink();
  return true;
}
