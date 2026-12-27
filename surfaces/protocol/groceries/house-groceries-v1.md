# house-groceries-v1: RupertHome and the Pi

The house's side of the groceries. Two parts came after the first version: **new** (the suggested day, when a thing is needed, later
shops, past orders) and **new 12-20** (the cart, `cart_set`, `fromCart`). It says what RupertHome
(Google Cloud) tells the Pi, and what a person changed on a tablet. The Pi dials out; nothing dials
in. The last step, Pi to tablet, is [`groceries-v1`](../groceries-v1.md). The oracle is
[`validate.py`](validate.py) (standard library only) with [`examples.json`](examples.json): a
publisher keeps its own schema and tests it against both.

Its own channel and its own credential, `groceries`, beside `home-data`: it can change the list, which
the weather's credential must never be able to do. It cannot order or check out, and no word of this contract means
one of those. **New 12-20:** it can ask for one thing in the shopping service's cart to be set to a number (`cart_set`); it never
clears the cart, checks out, or changes the address, the store or the delivery, and the address is never in it.

## `GET /groceries`

`Authorization: Bearer`, `If-None-Match`, a strong `ETag`, `private, no-store`, as `/home-data`. At most
262,144 bytes of JSON. Unknown or missing fields refuse the whole answer, and the Pi keeps its last good one.

```json
{"version": 1, "revision": 41, "at": "2026-12-13T23:10:00Z",
 "plan": {"day": "2026-12-19", "state": "ready", "headline": "…", "listed": false, "suggest": {"day": "2026-12-17", "why": "…"},
          "items": [{"id": "i3f2a9c1", "product": "p81b2c3d", "name": "Bananas", "section": "fresh", "in": true,
                     "quantity": 2.1, "unit": "lb", "why": null, "keepsDays": 5, "swap": null, "weeks": null, "new": false,
                     "by": null, "wait": false, "whenWhy": null}]},
 "list": [{"id": "l77aa01b", "product": null, "name": "Birthday candles", "quantity": 1, "unit": "each", "addedAt": "2026-12-13T20:01:00Z",
           "by": null, "wait": false, "whenWhy": null}],
 "products": [{"id": "p81b2c3d", "name": "Bananas", "size": "per lb", "usualCents": 69, "bestCents": 69, "nowCents": 69,
               "nowAt": "2026-12-13T22:00:00Z", "dated": false, "regularCents": null, "saleEnds": null,
               "picture": "https://pictures.greengrocer.test/shelf/12345.jpg",
               "weeksBought": 12, "weeks": 13, "lastBought": "2026-12-09", "kin": []}],
 "looks": [{"id": "6b1d…uuid", "text": "rizo", "state": "done", "products": ["p0c44e21"]}],
 "later": [{"day": "2026-12-26", "due": ["p81b2c3d"]}], "orders": 7}
```

- **new**: an answer has all of `suggest`, `by`, `wait`, `whenWhy`, `later` and `orders`, or none of them. The Pi takes both, so
  either side can be updated first.

- `revision` only rises. A lower one than the Pi holds is refused; the same one changes nothing.
- **Ids** match `^[a-z][a-z0-9]{3,40}$`, are the sender's, and name the same thing for as long as it exists:
  a product by its key, a list line by its record, a plan item by day and product.
- **plan**: null when there is none. `state` `ready` or `making` (a new one is on its way; the items are the last
  good ones, or empty). At most 80 `items`, in the order to show them.
  - `section`, one only, the first that fits: `check`, `fresh`, `ahead`, `usual`, `adds`, `maybe`.
  - `in`: it will be bought. A `maybe` and a `new` one start false, everything else true. What a person set stays set when the
    plan is made again for the same day.
  - `quantity`, `unit` (`each` or `lb`): for `ahead` the amount to buy ahead. `weeks`: how long that lasts, else null.
  - `why` 1 to 160 characters or null; `keepsDays` 1 to 6 or null; `swap`: a product that keeps, or null.
  - `new`: the house has never bought it; it is Rupert's idea, with its `why`.
  - `listed`: its items were put on the list (`to_list`). The tablet no longer shows or asks for this.
  - **new** `suggest`: another day Rupert suggests, with his reason in his own words (1 to 160 characters), or null. Never the
    plan's own day. Only a person moves the shop (`day`).
- **new**, on each plan item and each list line: `by`, the day it is needed when it can't wait for the shop, or null; `wait`, it is
  only worth buying on sale; `whenWhy`, the reason (1 to 160 characters) or null. Never both `by` and `wait`, and no reason
  without one of them. An item that waits for a sale starts with `in` false, and true once it is on sale.
- **list**: at most 120 lines that are needed, oldest first.
- **products**: at most 400: every one named above, then those bought before, the most often first. `size`, the
  prices, `picture` and `lastBought` are null until known.
  `kin`: at most 4 other products of the same kind the house buys (another flavour).
  - `usualCents`, `bestCents`, `nowCents` are for one, or for one pound when `unit` is `lb`.
  - `nowCents` is what one costs, any sale applied. `dated` true: it is the last price known and not today's, and `nowAt`
    says from when (the tablet shows an asterisk). On sale: `nowCents` is below `regularCents`, the store's own price without
    the sale, until the day `saleEnds`, null when not known.
  - `picture`: an https address under the store's one host and path, without a query, and no other host. Which store is the
    gateway's setting (`pictures` in `groceries.json`); without it, every `picture` must be null.
    The Pi asks for a small one when a tablet draws it and keeps no copy on disk.
- **new later**: at most 2 shops after the next, in order, each with at most 6 products usually `due` then (they are among
  `products`). It is a guess and is shown as one.
- **new orders**: the `revision` of the past orders, or null when there are none. The Pi asks for them when it changes.
- **new 12-20 cart**: optional, see below. An answer with it or without it is taken.
- **looks**: the last 4 store searches. `looking`, `done` (at most 12 products, each in `products`) or `failed`.
- Text is plain: printable characters, no controls. Names 1 to 200, the headline at most 200.

## The shopping service's cart (new 12-20)

Where a family's list is their store's cart at a shopping service,
RupertHome has it read by a task that has the service's cart tool, and sends it as `cart` in `GET /groceries`:

```json
"cart": {"readAt": "2026-12-13T22:58:00Z", "state": "read",
         "rows": [{"id": "cpopcorn", "product": "ppopcorn", "name": "Skylark White Cheddar Popcorn", "size": "6 oz", "quantity": 2, "unit": "each"}],
         "pending": [{"change": "<uuid>", "do": "set", "row": "cpopcorn", "product": "ppopcorn", "name": "Skylark White Cheddar Popcorn",
                      "quantity": 1, "unit": "each", "state": "waiting", "why": null}]}
```

- `state`: `never` (not read yet; `readAt` null, no rows), `read` (as it was at `readAt`), `failed` (the last read did not work:
  the rows are still those of `readAt`, or none when it has never been read). The tablet says when it was read.
- **rows**: at most 150, as the service lists them. `id` (the id pattern above) names the same thing in the cart for as long as it
  is there. `product`: the house's product it is, matched by RupertHome (by name, from the store's own data), else null; when not
  null it is among `products`, which is where its price, sale and picture come from. `size` from the cart, or null. `quantity`
  and `unit` as the cart holds it. Who put it there is not said, and nothing depends on it.
- **pending**: at most 80, what a person asked of the cart on a tablet (`cart_set`) and how far it is, oldest first: `change` is
  that change's `id`; `do` is `set`; `row`, `product`, `name`, `quantity` (0: take it off), `unit` as asked; `state` `waiting` (not
  started), `sending` (the task is on it), `done` (the cart read after it holds it: shown until the rows have it) or `failed`,
  with `why` (1 to 160 characters, plain words a person can read; only with `failed`). A newer `cart_set` for the same thing (the
  same `row`, else the same `product`, else the same `name`) takes the older one's place here. A row's `product` and
  `row` need not still exist.
- **What the task may do, and nothing else**: add a thing, or raise how many; lower or remove a row only for a `cart_set` that a
  person made on a tablet for that row (`row`), and take back only what it added itself for a `cart_set` with `row` null and
  `quantity` 0. It never clears the cart, checks out, orders, or changes the address, the store, the delivery or anything a person
  added at the service that no `cart_set` names.
- **The cart emptied** after it held things: the order went in (or it was cleared by hand: nothing tells them apart). Its last rows
  become the newest past order, `fromCart` true, until the real order is imported over it.
- Send `cart` and `fromCart` only to a Pi that takes them: an older Pi refuses an answer with a field it does not know and keeps its
  last good one. Update the Pi first.

## `GET /groceries/orders` (new)

The past orders, with the same credential, headers and size limit. Asked for only when `orders` above is another revision than
the one the Pi holds.

```json
{"version": 1, "revision": 7, "orders": [{"id": "o5d21c7", "day": "2026-12-09", "store": "Greengrocer",
  "items": [{"product": "p81b2c3d", "name": "Bananas", "quantity": 2.4, "unit": "lb", "paidCents": 166}]}]}
```

**New 12-20:** `fromCart`, on every order or on none: true when the order is the cart as it was last read before it emptied
("as it was on the list"); its `paidCents` are what was known of each price then, or null. A real order imported later takes its place.

The latest 30, newest first, each with at most 150 items. `paidCents` is what the whole line cost, or null when that is
not known (the line is sent all the same, so an order is as big as it was); a total is the sum of the
lines, without tax, tip or fees, and is called that. `product` is null when it is not known which; it need not be among
`products`. An order the house has not imported yet is not here.

## `POST /groceries`

```json
{"version": 1, "changes": [{"id": "<uuid>", "at": "…Z", "do": "set", "item": "i3f2a9c1", "in": false, "quantity": 2.1}]}
```

1 to 20 changes, in the order they were made. Each says how things should **be**, so it is safe to say twice: the
same `id` again gets the same answer and changes nothing.

| `do` | Fields | Means |
|---|---|---|
| `set` | `item`, `in`, `quantity` | this plan item is bought or not, and how many. `in` false on `check` means there is some at home |
| `swap` | `item`, `product` | buy this product in its place (its `swap`, or one of its `kin`) |
| `to_list` | `day` | put that plan's items that are `in` on the list, and set `listed` |
| `want` | `product` or null, `name`, `quantity` | put it on the list |
| `line` | `line`, `quantity` | how many of a list line; 0 takes it off |
| `day` | `day` | **new.** Shop on that day, from today to 14 days out: the plan is made for it (`making`, with the last items shown meanwhile), and what a person set carries over; an id from before still finds its item. The plan's own day means keep it: `suggest` becomes null, and that day is not suggested again for this shop unless something else is needed sooner. A day gone by when it arrives is `invalid` |
| `cart_set` | `row` or null, `product` or null, `name`, `quantity`, `unit` | **New 12-20.** Make the cart hold `quantity` of this thing, 0 to take it off. `row`: the cart's row it is about, as last read; null for a thing not in the cart then (an add). It is shown in `cart.pending` under this change's `id` until it is done. Sent only once RupertHome sends `cart` (it knows the word). `refused` `gone`: that row is no longer in the cart; `invalid`: it cannot be found at the store |
| `look` | `text` (2 to 80) | search the store for it, once, within about a minute; the answer arrives in `looks` under this change's `id` |

The answer, 200: `{"version": 1, "results": [{"id": "<uuid>", "state": "done"}]}`, one for each change in order;
`{"state": "refused", "reason": "gone" | "invalid" | "limit"}` for one that will never work. Anything else (a timeout, a
500) settles nothing: the Pi keeps the changes and sends them again, oldest first, and shows them as made meanwhile.

## What RupertHome runs

- **Prices and pictures:** the store's own product data, at delivery prices; where it has none, the last price paid, `dated`. `look` searches its product names.
- **The plan**, by itself before each shop, and again after an order arrives.
- **New 12-20, the cart:** a scheduled task with nothing but the service's cart tool reads the cart at most hourly and
  hands RupertHome names, sizes, product ids and quantities, never the delivery address. Changes that arrive (`cart_set`) start the
  same task at once over HTTP (at most 30 times an hour; one letter of changes is one run): it reads the cart, makes each change,
  reads it again. Until that trigger works, a change waits for the next hourly run.
