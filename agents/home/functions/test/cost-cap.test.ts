import { describe, expect, it, vi } from 'vitest';
import { CAP_BUDGET, enforceCap, OWN_CAP_BUDGET, unlinkBilling } from '../src/platform/cost-cap';

const notice = (over = {}) => ({ budgetDisplayName: CAP_BUDGET, costAmount: 15, budgetAmount: 15, currencyCode: 'USD', ...over });
const run = async (n: unknown) => {
  const unlink = vi.fn(async () => undefined);
  await enforceCap(n, unlink);
  return unlink.mock.calls.length;
};

describe('the $15 cap', () => {
  it('stops billing at the cap, and not a cent before', async () => {
    expect(CAP_BUDGET).toMatch(/ monthly \$15$/);
    expect([await run(notice({ costAmount: 14.99 })), await run(notice()), await run(notice({ costAmount: 40 }))]).toEqual([0, 1, 1]);
  });

  it('goes by the cost, not the alert that came with it: 50% is an alarm, not the cap', async () => {
    expect(await run(notice({ costAmount: 7.5, alertThresholdExceeded: 0.5 }))).toBe(0);
  });

  it("ignores another project's budget, and fails loudly on a notice it can't read", async () => {
    expect(await run(notice({ budgetDisplayName: 'rupert-life', costAmount: 500 }))).toBe(0);
    for (const bad of [null, {}, notice({ costAmount: '20' }), notice({ currencyCode: '€' })]) await expect(run(bad)).rejects.toThrow();
  });

  it('in another currency is the amount of the budget itself', async () => {
    const own = { budgetDisplayName: OWN_CAP_BUDGET, currencyCode: 'INR', budgetAmount: 1200 };
    expect([await run(notice({ ...own, costAmount: 1199 })), await run(notice({ ...own, costAmount: 1200 }))]).toEqual([0, 1]);
    // Fifteen of another currency can be cents, so the dollar cap is never read as fifteen of those.
    expect([await run(notice({ currencyCode: 'INR', budgetAmount: 1200, costAmount: 20 })), await run(notice({ currencyCode: 'EUR', budgetAmount: 14, costAmount: 14 }))]).toEqual([0, 1]);
    expect(await run(notice({ budgetDisplayName: 'rupert-life', currencyCode: 'EUR', costAmount: 500 }))).toBe(0);
    for (const none of [undefined, 0]) await expect(run(notice({ ...own, budgetAmount: none }))).rejects.toThrow('names no amount');
  });

  it('keeps to 15 dollars whatever the dollar budget says', async () => {
    expect([await run(notice({ budgetAmount: 50 })), await run(notice({ budgetAmount: 5, costAmount: 6 }))]).toEqual([1, 0]);
  });

  it('unlinks only its own project, and says when Google refused', async () => {
    const f = vi.fn(async (_u: string, _i: RequestInit) => new Response('{}'));
    await unlinkBilling(async () => 't', f as never);
    expect(f.mock.calls[0]![0]).toBe('https://cloudbilling.googleapis.com/v1/projects/demo-ruperthome/billingInfo');
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'PUT', body: '{"billingAccountName":""}' });
    await expect(unlinkBilling(async () => 't', (async () => new Response('', { status: 403 })) as never)).rejects.toThrow('403');
  });
});
