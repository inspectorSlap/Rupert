// The BigQuery copy of the purchase history. Every order here is made up, and BigQuery is a stand-in.
import fs from 'node:fs';
import type { BigQuery } from '@google-cloud/bigquery';
import { describe, expect, it } from 'vitest';
import { OrderSchema } from '../src/shopping/history';
import { exportPurchases, purchaseRows } from '../src/warehouse/purchases';

const AT = Date.parse('2026-12-14T10:50:00Z');
const orders = [OrderSchema.parse({
  source: 'instacart', ref: '7', store: 'Sample Market', day: '2026-12-01', deliveredAt: null, items: [
    { name: 'Rosé Jam', productId: null, quantity: 2, unit: 'each', paidCents: 600, regularCents: 800 },
    { name: 'Apples', productId: '42', quantity: 1.3, unit: 'lb', paidCents: null, regularCents: null },
  ],
})];

function fakeBigQuery(fail = false) {
  const loads: { target: string; rows: unknown[]; options: Record<string, unknown>; file: string }[] = [];
  const bq = { dataset: (d: string) => ({ table: (t: string) => ({ load: async (file: string, options: Record<string, unknown>) => {
    loads.push({ target: `${d}.${t}`, rows: fs.readFileSync(file, 'utf8').split('\n').map((l) => JSON.parse(l) as unknown), options, file });
    if (fail) throw new Error('load failed');
  } }) }) } as unknown as BigQuery;
  return { bq, loads };
}

describe('the purchases copy', () => {
  it('has one row per order line, with the key products are matched by', () => {
    expect(purchaseRows(orders, 'T')).toEqual([
      { source: 'instacart', order_ref: '7', line: 1, store: 'Sample Market', day: '2026-12-01', name: 'Rosé Jam', product_key: 'rose jam', product_id: null, quantity: 2, unit: 'each', paid_cents: 600, regular_cents: 800, exported_at: 'T' },
      { source: 'instacart', order_ref: '7', line: 2, store: 'Sample Market', day: '2026-12-01', name: 'Apples', product_key: 'apples', product_id: '42', quantity: 1.3, unit: 'lb', paid_cents: null, regular_cents: null, exported_at: 'T' },
    ]);
  });

  it('replaces the whole table, with every column declared, and leaves no file behind', async () => {
    const { bq, loads } = fakeBigQuery();
    expect(await exportPurchases({ orders: async () => orders, bq, now: () => AT })).toBe(2);
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ target: 'home.purchases', options: { writeDisposition: 'WRITE_TRUNCATE' }, rows: purchaseRows(orders, '2026-12-14T10:50:00.000Z') });
    const declared = (loads[0]!.options.schema as { fields: { name: string }[] }).fields.map((f) => f.name);
    expect(declared.sort()).toEqual(Object.keys(loads[0]!.rows[0] as object).sort());
    expect(fs.existsSync(loads[0]!.file)).toBe(false);
  });

  it('never blanks a good copy, and reports a failed load', async () => {
    const empty = fakeBigQuery();
    await expect(exportPurchases({ orders: async () => [], bq: empty.bq, now: () => AT })).rejects.toThrow('empty');
    expect(empty.loads).toHaveLength(0);
    const broken = fakeBigQuery(true);
    await expect(exportPurchases({ orders: async () => orders, bq: broken.bq, now: () => AT })).rejects.toThrow('load failed');
    expect(fs.existsSync(broken.loads[0]!.file)).toBe(false);
  });
});
