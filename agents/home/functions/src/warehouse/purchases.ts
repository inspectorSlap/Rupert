// What the household bought, copied to BigQuery for analysis: `home.purchases` in operator's personal analytics project, one
// row per order line. A one-way copy of `shoppingOrders`, rebuilt whole each night: a load job costs nothing and the rows
// are few. Nothing reads it back into Firestore. RupertHome is the dataset's only writer; Life may read it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BigQuery, TableField } from '@google-cloud/bigquery';
import type { Order } from '../shopping/history';
import { nameKey } from '../shopping/item';

export const WAREHOUSE = { project: process.env.HOME_WAREHOUSE_PROJECT || 'demo-home-warehouse', dataset: 'home', location: 'US' } as const;

const FIELDS = [
  { name: 'source', type: 'STRING', mode: 'REQUIRED' },
  { name: 'order_ref', type: 'STRING', mode: 'REQUIRED' },
  { name: 'line', type: 'INTEGER', mode: 'REQUIRED', description: 'Position in the order, from 1.' },
  { name: 'store', type: 'STRING', mode: 'REQUIRED' },
  { name: 'day', type: 'DATE', mode: 'REQUIRED', description: "The home's day it was bought or delivered." },
  { name: 'name', type: 'STRING', mode: 'REQUIRED' },
  { name: 'product_key', type: 'STRING', mode: 'REQUIRED', description: 'The name without case, accents or punctuation: equal for the same product.' },
  { name: 'product_id', type: 'STRING' },
  { name: 'quantity', type: 'FLOAT', mode: 'REQUIRED' },
  { name: 'unit', type: 'STRING', description: 'each, lb, or null when the source gave none.' },
  { name: 'paid_cents', type: 'INTEGER', description: 'For the whole line.' },
  { name: 'regular_cents', type: 'INTEGER', description: 'What the line would have cost off sale. Null when it was not on sale, or not known.' },
  { name: 'exported_at', type: 'TIMESTAMP', mode: 'REQUIRED' },
] satisfies TableField[];
type Field = (typeof FIELDS)[number]['name'];
export type PurchaseRow = Record<Field, string | number | null>;

/** One row per order line. Pure. */
export const purchaseRows = (orders: Order[], exportedAt: string): PurchaseRow[] => orders.flatMap((o) => o.items.map((i, n) => ({
  source: o.source, order_ref: o.ref, line: n + 1, store: o.store, day: o.day,
  name: i.name, product_key: nameKey(i.name), product_id: i.productId, quantity: i.quantity, unit: i.unit,
  paid_cents: i.paidCents, regular_cents: i.regularCents, exported_at: exportedAt,
})));

/** Replace `home.purchases` with these rows, in one step: a reader sees the old copy or the new one. */
async function load(bq: BigQuery, rows: PurchaseRow[]): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purchases-'));
  try {
    const file = path.join(dir, 'rows.ndjson');
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n'));
    await bq.dataset(WAREHOUSE.dataset).table('purchases').load(file, {
      sourceFormat: 'NEWLINE_DELIMITED_JSON', writeDisposition: 'WRITE_TRUNCATE', createDisposition: 'CREATE_IF_NEEDED',
      schema: { fields: FIELDS }, location: WAREHOUSE.location,
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Copy every order. An empty history is never copied: it would blank a good table. Returns how many rows there are. */
export async function exportPurchases(deps: { orders: () => Promise<Order[]>; bq: BigQuery; now: () => number }): Promise<number> {
  const rows = purchaseRows(await deps.orders(), new Date(deps.now()).toISOString());
  if (!rows.length) throw new Error('the purchase history is empty; the warehouse copy stands');
  await load(deps.bq, rows);
  return rows.length;
}
