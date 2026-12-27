// A file of past orders as Orders. Pure: text in, orders out. Two shapes are read:
//   JSON lines  one order a line, as the open-source Instacart history export writes them
//   CSV         one item a line, with a header row; the columns are found by name
// A row that can't be read is reported with its line number; the caller decides whether to go on without it.
import { DateTime } from 'luxon';
import { z } from 'zod';
import { OrderSchema, type BoughtItem, type Order } from './history';

export interface Imported { orders: Order[]; problems: string[] }
const why = (err: unknown): string => err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : String((err as Error).message);

const ExportLine = z.object({
  order_id: z.string().min(1),
  skipped: z.boolean().optional(),
  retailer_name: z.string().nullish(),
  delivered_at: z.string().nullish(),
  items: z.array(z.object({
    name: z.string().nullish(), product_id: z.union([z.string(), z.number()]).nullish(),
    quantity: z.union([z.string(), z.number()]).nullish(), quantity_type: z.string().nullish(),
  })).default([]),
});

function quantity(raw: unknown): number {
  const s = String(raw ?? '').trim();
  const n = s === '' ? 1 : Number(/^(\d+,\d{1,2}|0,\d+)$/.test(s) ? s.replace(',', '.') : s);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`"${s}" is not a quantity`);
  return n;
}

/** A currency beside a price: "$", "US$", "EUR", "kr". */
const CURRENCY = /^(?:[A-Z]{0,3}\p{Sc}|[A-Z]{3}|kr\.?|zł|Fr\.?|Rs\.?)|(?:[A-Z]{0,3}\p{Sc}|[A-Z]{3}|kr\.?|zł|Fr\.?)$/gu;
/** "$1,204.50" or "1.204,50 €" as cents; null when there is no price. A comma before one or two last digits is a decimal comma. */
function cents(raw: string): number | null {
  if (!raw) return null;
  const bare = raw.trim().replace(CURRENCY, '').replace(/[\s'’]/g, '');
  const s = /^[\d.]*\d,\d{1,2}$/.test(bare) ? bare.replace(/\./g, '').replace(',', '.') : bare.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error(`"${raw}" is not a price`);
  return Math.round(Number(s) * 100);
}

function fromExport(lines: string[], zone: string): Imported {
  const out: Imported = { orders: [], problems: [] };
  lines.forEach((text, i) => {
    if (!text.trim()) return;
    try {
      const raw = ExportLine.parse(JSON.parse(text));
      if (raw.skipped) throw new Error('the export could not read this order');
      const delivered = DateTime.fromISO(raw.delivered_at ?? '', { zone });
      if (!delivered.isValid) throw new Error('no delivery date');
      out.orders.push(OrderSchema.parse({
        source: 'instacart', ref: raw.order_id, store: raw.retailer_name ?? '', day: delivered.toISODate(), deliveredAt: delivered.toUTC().toISO(),
        items: raw.items.map((it) => ({ name: it.name ?? '', productId: it.product_id == null ? null : String(it.product_id), quantity: quantity(it.quantity), unit: it.quantity_type || null, paidCents: null, regularCents: null })),
      }));
    } catch (err) { out.problems.push(`line ${i + 1}: ${err instanceof SyntaxError ? 'not JSON' : why(err)}`); }
  });
  return out;
}

/** RFC 4180: quoted fields may hold commas, line breaks and doubled quotes. Each row keeps the line it starts on. Where the
 *  comma is the decimal sign, spreadsheets put a semicolon between fields: the header row says which. */
export function csvRows(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  const head = text.trimStart().split('\n', 1)[0]!, between = head.split(';').length > head.split(',').length ? ';' : ',';
  let cells: string[] = [], cell = '', quoted = false, line = 1, start = 1;
  const endRow = () => { cells.push(cell); if (cells.some((c) => c.trim())) rows.push({ line: start, cells }); cells = []; cell = ''; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (c === '\n') line += 1;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { cell = ''; quoted = true; }
    else if (c === between) { cells.push(cell); cell = ''; }
    else if (c === '\n') { endRow(); start = line; }
    else if (c !== '\r') cell += c;
  }
  if (quoted) throw new Error(`a quote opened in the row at line ${start} is never closed`);
  endRow();
  return rows;
}

/** Header names, letters only, in order of preference. */
const COLUMNS = {
  day: ['deliverydate', 'delivered', 'deliveredat', 'orderdate', 'purchasedate', 'date'],
  name: ['itemname', 'productname', 'item', 'product', 'name', 'description', 'title'],
  quantity: ['quantity', 'qty', 'itemquantity', 'count'],
  unit: ['unit', 'quantitytype', 'uom'],
  store: ['store', 'retailer', 'storename', 'retailername', 'merchant', 'seller'],
  ref: ['orderid', 'ordernumber', 'orderno', 'order'],
  productId: ['productid', 'itemid', 'sku'],
  source: ['source', 'platform', 'service'],
  // Whole-line prices only: a column called just "price" or "total" may be one unit's, or the whole order's.
  paid: ['paid', 'linetotal', 'itemtotal'],
  regular: ['regulartotal', 'regular'],
} as const;
type Column = keyof typeof COLUMNS;

/** Whether 03/04/2026 is March 4 or 3 April. */
export type DateOrder = 'month-first' | 'day-first';
const WORDED = ['MMM d, yyyy', 'MMMM d, yyyy', 'd MMM yyyy'];
const DATES = { 'month-first': ['M/d/yyyy', 'M/d/yy', ...WORDED, 'M-d-yyyy', 'M-d-yy'], 'day-first': ['d/M/yyyy', 'd/M/yy', 'd-M-yyyy', 'd-M-yy', ...WORDED] };
/** With dots the day always comes first. */
const DOTTED = ['d.M.yyyy', 'd.M.yy'];
/** Zones whose people write the month first. Everyone else is asked when a file doesn't settle it. */
const US_ZONE = /^(US\/|America\/(New_York|Detroit|Chicago|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Menominee|Indiana\/|Kentucky\/|North_Dakota\/|Puerto_Rico)|Pacific\/(Honolulu|Guam|Pago_Pago))/;

/** One date with a number above 12 in it settles the whole file. */
export function dateOrder(dates: string[], zone: string): DateOrder {
  let dayFirst: string | undefined, monthFirst: string | undefined, either: string | undefined;
  for (const raw of dates) {
    const m = /^(\d{1,2})([/-])(\d{1,2})\2(?:\d{2}|\d{4})$/.exec(raw.trim());
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[3]);
    if (a > 12 && a <= 31 && b <= 12) dayFirst ??= raw;
    else if (b > 12 && b <= 31 && a <= 12) monthFirst ??= raw;
    else if (a !== b) either ??= raw;
  }
  if (!!dayFirst !== !!monthFirst) return dayFirst ? 'day-first' : 'month-first';
  if (US_ZONE.test(zone) || (!dayFirst && !either)) return 'month-first';
  throw new Error(dayFirst ? `"${dayFirst}" has the day first and "${monthFirst}" the month. Say --dates day-first or --dates month-first`
    : `"${either}" could be day first or month first, and nothing in the file settles it. Say --dates day-first or --dates month-first`);
}

function day(raw: string, zone: string, order: DateOrder): string {
  const s = raw.trim();
  // A date with a time and an offset is a moment, and belongs to the home's day; a plain date is already a day.
  const found = [DateTime.fromISO(s, { zone }), ...[...DATES[order], ...DOTTED].map((f) => DateTime.fromFormat(s, f, { locale: 'en-US' }))].find((d) => d.isValid);
  if (!found) throw new Error(`"${s}" is not a date`);
  return found.toISODate()!;
}

function fromCsv(text: string, zone: string, defaults: ImportDefaults): Imported {
  const [head, ...rows] = csvRows(text);
  const names = (head?.cells ?? []).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const at = {} as Record<Column, number>;
  for (const col of Object.keys(COLUMNS) as Column[]) at[col] = COLUMNS[col].map((n) => names.indexOf(n)).find((i) => i >= 0) ?? -1;
  const missing = (['day', 'name'] as const).filter((c) => at[c] < 0);
  if (missing.length) throw new Error(`this CSV needs a header row with a date and an item name; no ${missing.map((c) => (c === 'day' ? 'date' : 'item name')).join(' or ')} column in: ${(head?.cells ?? []).join(', ')}`);

  const dates = defaults.dates ?? dateOrder(rows.map((r) => r.cells[at.day] ?? ''), zone);
  const out: Imported = { orders: [], problems: [] };
  const orders = new Map<string, Omit<Order, 'items'> & { items: BoughtItem[] }>();
  for (const { line, cells } of rows) {
    const get = (c: Column): string => (at[c] < 0 ? '' : (cells[at[c]] ?? '').trim());
    try {
      const store = get('store') || defaults.store || '';
      if (!store) throw new Error('no store (add a store column, or say --store)');
      const on = day(get('day'), zone, dates);
      const source = !get('source') || /instacart/i.test(get('source')) ? 'instacart' : 'other';
      const ref = get('ref') || `${store} ${on}`;
      const order = orders.get(`${source} ${ref}`) ?? { source, ref, store, day: on, deliveredAt: null, items: [] };
      if (order.store !== store || order.day !== on) throw new Error(`order ${ref} has two stores or two dates`);
      const item = { name: get('name'), productId: get('productId') || null, quantity: quantity(get('quantity')), unit: get('unit') || null, paidCents: cents(get('paid')), regularCents: cents(get('regular')) };
      OrderSchema.parse({ ...order, items: [item] });
      order.items.push(item);
      orders.set(`${source} ${ref}`, order);
    } catch (err) { out.problems.push(`line ${line}: ${why(err)}`); }
  }
  out.orders = [...orders.values()].map((o) => OrderSchema.parse(o));
  return out;
}

export interface ImportDefaults { store?: string; dates?: DateOrder }

/** `zone` is the home's time zone: a delivery late in the evening belongs to the home's day, not to UTC's. */
export function readOrderFile(text: string, zone: string, defaults: ImportDefaults = {}): Imported {
  const body = text.replace(/^﻿/, '');
  if (!body.trim()) throw new Error('the file is empty');
  return body.trimStart().startsWith('{') ? fromExport(body.split('\n'), zone) : fromCsv(body, zone, defaults);
}
