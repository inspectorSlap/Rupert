#!/usr/bin/env node
// The household's shopping list and purchase history, from a terminal. From functions/:
//   npm run shopping -- import ~/Downloads/orders.csv --dry-run     what a file holds, writing nothing
//   npm run shopping -- import ~/Downloads/orders.csv               add it to the history; list items it answers are bought
//   npm run shopping -- history                                     what is bought most, and when last
//   npm run shopping -- export                                      copy the history to BigQuery now, as each night does
//   npm run shopping -- needs --on 2026-12-19                       what one shop that day should hold to last the week; asks
//                                                                   Rupert to plan it. Each night does this by itself
//   npm run shopping -- plan                                        Rupert's plan for the next shop, at the store's prices;
//                                                                   an asterisk marks an old price
//   npm run shopping -- day                                         when the next shop is; with a day (2026-12-17), move it there
//   npm run shopping -- prices                                      ask the store for today's prices now, as each morning does
//   npm run shopping -- list
//   npm run shopping -- add "whole milk" --qty 2 --store Greengrocer
//   npm run shopping -- bought "whole milk"      or: remove "whole milk"
// An import with lines it can't read writes nothing unless --skip-bad says to go on without them.
// `--store` on an import names the store for a CSV without a store column. Dates are read in this computer's time
// zone, or in HOME_TIMEZONE when it is set.
// `--dates day-first` or `--dates month-first` says how 03/04/2026 is meant, when nothing in the file settles it.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { DateTime } = require('luxon');
const { database, warehouse } = require('./database.cjs');
const { readOrderFile } = require('../lib/shopping/import.js');
const { readOrders, recordOrders, tally } = require('../lib/shopping/history.js');
const { FindingsSchema, needed } = require('../lib/groceries/findings.js');
const { readShopDay } = require('../lib/groceries/day.js');
const { moveShop } = require('../lib/groceries/move.js');
const { openSuggestion, readShop } = require('../lib/groceries/shop.js');
const { currentPlan, saveFindings } = require('../lib/groceries/store.js');
const { exportPurchases } = require('../lib/warehouse/purchases.js');
const { checkPrices } = require('../lib/prices/run.js');
const { STORE } = require('../lib/prices/stores.js');
const { refreshFeed } = require('../lib/groceries/feed.js');
const { readMarket } = require('../lib/groceries/market.js');
const { addToList, leaveList, readList, settleList } = require('../lib/shopping/list.js');

const REPO = path.resolve(__dirname, '..', '..');
const ZONE = process.env.HOME_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
const dayOf = (iso) => DateTime.fromISO(iso, { zone: ZONE }).toISODate();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const show = (l) => `  ${l.quantity}${l.unit && l.unit !== 'each' ? ` ${l.unit}` : ''} x ${l.name}${l.store ? ` (${l.store})` : ''}`;

async function importFile(file, { store, dates, dry, skipBad }) {
  const full = path.resolve(file);
  // Purchases are private: an export left in the checkout is one `git add` from being published.
  if (!path.relative(REPO, full).startsWith('..')) throw new Error('keep order files outside the repository');
  const { orders, problems } = readOrderFile(fs.readFileSync(full, 'utf8'), ZONE, { store, dates });
  const days = orders.map((o) => o.day).sort();
  console.log(`${plural(orders.length, 'order')}, ${plural(orders.reduce((n, o) => n + o.items.length, 0), 'item')}${days.length ? `, ${days[0]} to ${days.at(-1)}` : ''}`);
  for (const p of problems.slice(0, 20)) console.log(`  can't read ${p}`);
  if (problems.length > 20) console.log(`  and ${problems.length - 20} more`);
  if (!orders.length) throw new Error('nothing in this file could be read');
  // A skipped CSV row would record its order short, and a recorded order is never rewritten: so a person decides.
  if (problems.length && !skipBad && !dry) throw new Error('nothing was written. Fix those lines, or add --skip-bad to import the rest without them');
  if (dry) return console.log('dry run: nothing was written');
  const db = database();
  const { added, unchanged, conflicts } = await recordOrders(db, orders);
  console.log(`added ${added.length}; already there ${unchanged}`);
  for (const o of conflicts) console.log(`  left as it was: the order from ${o.store} on ${o.day} is already recorded with different details`);
  const settled = await settleList(db, added, dayOf, Date.now());
  if (settled.length) console.log(`now bought on the list: ${settled.join(', ')}`);
  await refreshFeed(db, Date.now());
}

const dollars = (cents) => (cents === null ? '' : `  $${(cents / 100).toFixed(2)}`);
/** "$5.19 (was $6.39, to Dec 26)", or "$2.89*" when the price is an old one. */
const priced = (p, unit) => {
  if (!p) return '';
  const sale = p.nowCents < p.regularCents ? ` (was $${(p.regularCents / 100).toFixed(2)}${p.saleEnds ? `, to ${DateTime.fromISO(p.saleEnds).toFormat('MMM d')}` : ''})` : '';
  return `${dollars(p.nowCents)}${unit === 'lb' ? '/lb' : ''}${p.dated ? '*' : ''}${sale}`;
};
const amount = (x) => (x.quantity === null ? '' : `${x.quantity}${x.unit === 'lb' ? ' lb' : ''} x `);

async function needs(on) {
  const script = path.join(REPO, 'analysis', 'weekly_needs.py');
  const out = execFileSync('python3', [script, '--json', ...(on ? ['--on', on] : [])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  const findings = FindingsSchema.parse(JSON.parse(out));
  for (const p of needed(findings)) console.log(`  ${p.status.padEnd(9)} ${amount(p)}${p.name}`);
  await saveFindings(database(), findings, Date.now());
  console.log('saved. Rupert plans it where his groceryPlan function is deployed; read it with: npm run shopping -- plan');
}

async function plan() {
  const db = database();
  const r = await currentPlan(db);
  if (!r) return console.log('no plan yet');
  if (r.status !== 'done') return console.log(`the plan for ${r.day} ${r.status === 'failed' ? `failed: ${r.error}` : 'is still being made'}`);
  const { headline, items, list, notes, leftOut } = r.plan;
  const suggestedDay = openSuggestion(r.plan, await readShop(db, r.day));
  const market = await readMarket(db, Date.now());
  const price = (i) => {
    if (!i.sku) return market.prices.get(i.key);
    return market.shelf.find((o) => o.sku === i.sku)?.price ?? { nowCents: i.usualCents, regularCents: i.usualCents, saleEnds: null, dated: true };
  };
  console.log(`the shop on ${r.day}: ${headline}`);
  if (suggestedDay) console.log(`\nRupert suggests shopping on ${suggestedDay.day} instead: ${suggestedDay.why}\n  to move it: npm run shopping -- day ${suggestedDay.day}\n  to keep it: npm run shopping -- day ${r.day}`);
  const when = (i) => (i.neededBy ? `needed by ${i.neededBy}` : i.waitForSale ? 'wait for a sale' : 'this shop');
  if (list.length) console.log('\non the list');
  for (const l of list) console.log(`  ${l.name}: ${when(l)}${l.whenWhy ? `. ${l.whenWhy}` : ''}`);
  for (const [title, some] of [
    ['probably', items.filter((i) => i.likely === 'probably')], ['maybe', items.filter((i) => i.likely === 'maybe')], ['Rupert would add', items.filter((i) => i.from === 'rupert' && i.kind !== 'idea')], ['something new to try', items.filter((i) => i.kind === 'idea')],
  ]) {
    if (some.length) console.log(`\n${title}`);
    for (const i of some) {
      const marks = [i.buyAhead && `buy ${i.buyAhead.quantity}: ${i.buyAhead.weeks} weeks' worth`, i.checkFirst && 'check at home first', (i.neededBy || i.waitForSale) && when(i)].filter(Boolean);
      console.log(`  ${amount(i)}${i.name}${priced(price(i), i.unit)}${marks.length ? `  [${marks.join('; ')}]` : ''}`);
      if (i.why) console.log(`      ${i.why} (${i.likely} confidence)`);
    }
  }
  if (items.some((i) => price(i)?.dated)) console.log("\n* the last price known, not today's");
  const short = items.filter((i) => i.shortLife);
  if (short.length) console.log("\nwon't last to the next shop");
  for (const i of short) console.log(`  ${i.name}: about ${i.shortLife.keepsDays} days${i.shortLife.instead ? `; ${i.shortLife.instead} would last` : ''}`);
  for (const n of notes) console.log(`\nnote: ${n.text}`);
  if (leftOut.length) console.log(`\nleft out of his answer, because it broke a rule: ${leftOut.join('; ')}`);
  return undefined;
}

async function main() {
  const { values, positionals: [command, name] } = parseArgs({
    allowPositionals: true, options: { 'dry-run': { type: 'boolean' }, 'skip-bad': { type: 'boolean' }, store: { type: 'string' }, dates: { type: 'string' }, qty: { type: 'string' }, on: { type: 'string' } },
  });
  const needsName = () => { if (!name) throw new Error(`${command} needs a ${command === 'import' ? 'file' : 'name in quotes'}`); return name; };
  if (values.dates && !['day-first', 'month-first'].includes(values.dates)) throw new Error('--dates is day-first or month-first');
  switch (command) {
    case 'import': return importFile(needsName(), { store: values.store, dates: values.dates, dry: values['dry-run'], skipBad: values['skip-bad'] });
    case 'history': {
      const orders = await readOrders(database());
      console.log(plural(orders.length, 'order'));
      for (const b of tally(orders).slice(0, 40)) console.log(`  ${plural(b.days.length, 'time').padEnd(9)} last ${b.days.at(-1)}  ${b.name}`);
      return undefined;
    }
    case 'export': {
      const db = database();
      return console.log(`copied ${plural(await exportPurchases({ orders: () => readOrders(db), bq: warehouse(), now: Date.now }), 'row')} to BigQuery`);
    }
    case 'needs': return needs(values.on);
    case 'plan': return plan();
    case 'day': {
      if (!name) {
        const next = await readShopDay(database());
        return console.log(next ? `the next shop is on ${next.day}${next.by === 'person' ? ', as set by a person' : ''}` : 'no day yet; it is settled each night');
      }
      if (!(await moveShop(database(), name, Date.now()))) throw new Error('the shop can be on any day from today to two weeks from now, as YYYY-MM-DD');
      return console.log(`the next shop is on ${name}. If anything changed, Rupert plans it again in a minute or two: npm run shopping -- plan`);
    }
    case 'prices': {
      if (!STORE) return console.log('prices are off: HOME_STORE is none');
      const r = await checkPrices(database(), Date.now);
      if (!r) return console.log('the store was asked in the last half hour. Try again later');
      await refreshFeed(database(), Date.now());
      const stopped = r.prices.stopped ?? r.shelf?.stopped;
      return console.log(`asked ${r.prices.asked + (r.shelf?.asked ?? 0)}; ${r.prices.priced} priced; ${r.prices.unmatched} not found; ${r.shelf?.added ?? 0} new things on the shelf${stopped ? `; stopped early: ${stopped}` : ''}`);
    }
    case 'list': {
      const lines = await readList(database());
      console.log(lines.length ? lines.map(show).join('\n') : 'the list is empty');
      return undefined;
    }
    case 'add': {
      const quantity = Number(values.qty ?? 1);
      if (!(quantity > 0)) throw new Error('--qty needs a number above 0');
      const { line, already } = await addToList(database(), { name: needsName(), quantity, store: values.store ?? null }, Date.now());
      await refreshFeed(database(), Date.now());
      return console.log(`${already ? 'already on the list' : 'added'}:\n${show(line)}`);
    }
    case 'bought': case 'remove': {
      const left = await leaveList(database(), needsName(), command === 'bought' ? 'bought' : 'removed', Date.now());
      if (left) await refreshFeed(database(), Date.now());
      return console.log(left ? `${command === 'bought' ? 'marked bought' : 'taken off the list'}: ${name}` : `not on the list: ${name}`);
    }
    default: throw new Error('say one of: import, history, export, needs, plan, day, prices, list, add, bought, remove');
  }
}
main().catch((err) => { console.error(`failed: ${err.message}`); process.exitCode = 1; });
