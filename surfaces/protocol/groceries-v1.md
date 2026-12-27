# groceries-v1: the house's groceries on a tablet

Status: 2026-12-13. The last step of the groceries, the Pi to a tablet. What RupertHome tells the Pi is
[`groceries/house-groceries-v1.md`](groceries/house-groceries-v1.md). Schema: [`schemas/groceries-v1.json`](schemas/groceries-v1.json).

## Negotiation

`groceries-v1` in the tablet's `actions`, after `home-data-v1`. **Every gateway that knows the word takes it**,
with or without groceries of its own: a lost file must never cost a tablet its lights. One without sends nothing.

## What the gateway says

| Frame | When |
|---|---|
| `groceries` | first after the capabilities (once anything is known), then at every change: `state`, `fetched_at`, `waiting`, `plan` |
| `groceries_list` | with it: the lines that are needed |
| `groceries_found` | the answer to `groceries_find`, and again when the store has answered |
| `groceries_picture` | a product's photo in parts of 45,000 bytes; no parts: there is none |
| `groceries_refused` | a change under this `id` will not happen: `gone`, `invalid`, `limit`, or `busy` (ask again) |

- `state`: `live`, or `away` while RupertHome cannot be reached. What was last known stays, with `fetched_at`.
- `waiting`: how many changes the Pi has taken and RupertHome has not. They are already shown as made.
- A plan row: `id`, `product` (null: a name only), `name`, `size`, `section`, `in`, `quantity`, `unit`, `cents` (today's
  price with any sale; with `dated` true the last one known, shown with an asterisk; null: not known), `usual`, `best`,
  `regular` (without the sale, or null: `cents` below it is a sale, until the day `sale_ends` or null), `picture` (a handle, or null), `why`,
  `keeps_days`, `swap` (`{product, name}` or null), `weeks`, `bought` (weeks it was bought in) `of` (weeks known),
  `kin` (at most 4 `{product, name}`), `new` (never bought before).
- A list row: `id`, `product`, `name`, `size`, `quantity`, `unit`, `cents`, `regular`, `sale_ends`, `dated`, `picture`, `added_at`, `waiting` (only the
  Pi has it so far: it cannot be changed yet).
- A frame is at most 65,536 bytes. A plan that would not fit loses rows from its end, and the gateway logs it.

## What the tablet asks

| Frame | |
|---|---|
| `groceries_change` | `id` (a new uuid) and `do`: `set`, `swap`, `to_list`, `want` or `line`, with that change's fields (house-groceries-v1) |
| `groceries_find` | `text`, and `store`: false looks in what the Pi holds and answers at once; true has the store searched once as well (up to a minute) |
| `groceries_picture_get` | one picture, by its handle |

A change says how things should **be**. The Pi writes it down, shows it at once in the next `groceries` frames, and
sends it on until RupertHome has answered, across a lost internet connection and a restart. The same `id` again is
the same change. This is the one thing a tablet says that is kept for later: a list is not a lamp.

## The other shops: `groceries-shops-v1`

Schema: [`schemas/groceries-shops-v1.json`](schemas/groceries-shops-v1.json). Its own word in `actions`, right after `groceries-v1`
and only with it, so a tablet and a gateway from before it go on as they were: nothing of `groceries-v1` changed.

| Frame | |
|---|---|
| `groceries_shops` | with the plan, once RupertHome sends what is in it, and at every change. `suggest` (`{day, why}` or null), `later` (at most 2 `{day, due}`, a guess), `when` (for a plan row's or list row's `id`: `by`, `wait`, `why`) and `orders` (at most 30, the newest first: `id`, `day`, `store`, `count`, `cents`, `unpriced`, `pictures`) |
| `groceries_order_get`, `groceries_order` | one past order by its `id`: its items, with what each line cost (`paid`, or null when that is not known). No items: the gateway does not have it |
| `groceries_day` | `id` (a new uuid) and `day`: shop on that day. A change like the others: shown at once (the plan's `day`, its state `making`, no suggestion), kept, sent on, refused with `groceries_refused`. The plan's own day keeps it |

`cents` is the sum of an order's lines that have a price, without tax, tip or fees; `unpriced` is how many have none. Until `groceries_shops` has come, a tablet offers none of this.
The past orders are held in memory: after a restart without the internet they come back with it.

A tablet never learns an address, and none of these words orders or touches a cart.

## The shopping service's cart: `groceries-cart-v1`

Schema: [`schemas/groceries-cart-v1.json`](schemas/groceries-cart-v1.json). Its own word in `actions`, right after
`groceries-shops-v1` (or `groceries-v1`) and only with `groceries-v1`. Where a family's list is their store's cart at a shopping service, RupertHome
reads it and sends it to the Pi (`cart` in [`house-groceries-v1`](groceries/house-groceries-v1.md)).

| Frame | |
|---|---|
| `groceries_cart` | once RupertHome sends the cart, and at every change: `state` (`read`, `never`, `failed`), `read_at` (when it was last read, or null), `rows`, `as_listed` (the ids of past orders that are the cart as it was when it emptied: "as it was on the list") |
| `groceries_cart_set` | from the tablet: `changes`, 1 to 80, each `id` (a new uuid), `row` (the cart's row, or null for a thing not in it), `product` or null, `name`, `quantity` (0 takes it off), `unit`. One that will not happen comes back as `groceries_refused` under its own `id`; the others are kept |

A row is the cart **as it will be**: `id` (for the screen), `row` (the cart's own row id, or null for a thing added here and not yet
in the cart), `product`, `name`, `size`, `quantity` (what was asked, or what the cart holds), `held` (what the cart held when it was
read; 0 for an add), `unit`, the price as in a list row (`cents`, `regular`, `sale_ends`, `dated`), `picture`, `keeps_days` (from the
plan's item for the same thing), `item` and `line` (that plan item and list line, so a tablet does not offer them again), `going`
(null: as read; `going`: asked here, until RupertHome reports it done; `failed`: it did not go, and the cart still holds `held`) and
`why` (RupertHome's words for a failure, or null).

The Pi writes a change down first and shows it at once, as with the other changes; the last word about one thing replaces one
not yet sent, and one taken back before it went is not sent at all. A change to the cart is refused `gone` while RupertHome does
not send the cart (it would not know the word) and for a row the cart no longer has. Nothing here orders, checks out, clears the
cart, or changes an address, a store or a delivery.
