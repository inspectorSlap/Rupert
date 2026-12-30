# Home

Home asks a practical question before the weekly shop. **What will we need before we go back?** If you buy milk on Saturday and make a second trip for more on Wednesday, copying Saturday’s receipt would send you back to the store again. Home looks at the whole week.

## How Home learns the shopping rhythm

1. **Start with receipts.** [Import past orders](#first-steps-after-deploying) and export them to BigQuery. The [Python analysis](analysis/weekly_needs.py) looks at how often each product appears across weeks, the usual quantity and when you last bought it. It separates likely needs from things you might want to check.
2. **Account for the pantry.** A bulk purchase of a long-keeping product can cover several weeks. If you bought three times the usual amount of ground coffee, Home estimates when you’ll run low again. He treats perishables differently. Stock is an estimate from receipts. On the tablet you can change the suggested quantity, swap a product or take it off the plan.
3. **Ask what the numbers missed.** The [model reviews the plan](functions/src/groceries/plan.ts) for sales, seasonal ideas, things to check at home and items that might run out before shopping day. The calculated items, quantities and prices stay in the plan. The model can suggest moving the trip. You decide.
4. **Move the shop without losing edits.** When you [pick a new day](functions/src/groceries/move.ts), Home carries your changes forward and recalculates for that date. Keep the original day and the same suggestion stays quiet until something else becomes pressing.

## How good were the predictions?

The planner can grade itself against your purchase history. With the warehouse configured, run `python3 analysis/weekly_needs.py --replay` from this folder. This reads BigQuery and may incur query costs. The replay uses arithmetic alone.

After six weeks of history, each eligible date becomes a pretend shopping day. The script sees only earlier purchases, makes its picks and checks what the household actually bought over the following seven days. It reports how often “probably” and “maybe” items were bought and how many repeat purchases it caught. Adjacent windows overlap. Use this to see where the plan earns your trust and where to check the cupboard yourself.

## From the kitchen to the cart

Search for an item on a [kitchen tablet](../../surfaces/README.md). Home [checks familiar products first](functions/src/groceries/looks.ts) and can search the store for something new. A [rotating selection of store products](functions/src/prices/shelf.ts) gives the planner ideas beyond your previous orders. An asterisk marks an [older price](functions/src/prices/price.ts) when a recent check is unavailable.

Suppose two people are putting the list together. One changes a quantity on a tablet and the connection drops. Home [remembers the change by ID](functions/src/groceries/changes.ts), so a retry gets the same answer without applying the edit twice.

For Instacart, supply a task that reads the cart and sends it to the [house endpoint](#the-house-endpoint). [Home returns one change](functions/src/groceries/cart.ts) and checks the next reading to see whether it worked. The tablet can show a failed change and its reason. You handle checkout.

If your task is a [Claude scheduled task](https://code.claude.com/docs/en/routines), Home can start it when someone changes the cart on a tablet, so the change doesn't wait for the next scheduled run:

1. On the task's page at [claude.ai/code/routines](https://claude.ai/code/routines), choose **Edit**, add an **API** trigger and generate its token. Claude shows it once. It can start this task and do nothing else.
2. Store the token as `CART_TASK_KEY` in Home's project.
3. Set `HOME_CART_TASK` to the task's ID, which starts with `trig_`, and deploy Home.

Anthropic calls this trigger experimental and allows 30 starts an hour. When a start fails, the change waits for the next one or for the task's schedule.

## Where the house fits

Alongside groceries and past orders, Home prepares a [local forecast](functions/src/weather/project.ts) with up to 12 upcoming hours and five days ahead. The Raspberry Pi fetches them and relays taps from the rooms. The [recipe collection](../../surfaces/recipes/README.md) lives on the Pi, alongside the room gateways. [Architecture](../../docs/architecture.md#home) shows how the house connects to the swarm.

## Settings

Environment settings, under `agents.home.env` in the [installation file](../../docs/deploy.md#the-installation-file):

| Setting | |
| --- | --- |
| `RUPERT_HOME_MODEL` | `direct`, or leave it out for a [lens](../../docs/models.md) |
| `APERTURE_ENDPOINT` | The lens address, if you use one |
| `HOME_EXCHANGE_URL` | The staging script fills this in. Empty means Home [works alone](../../docs/architecture.md#choose-your-agents), and a broken job shows only in his logs |
| `HOME_WAREHOUSE_PROJECT` | The project whose BigQuery holds the copy of past purchases |
| `HOME_TIMEZONE` | Where you live, such as `Europe/Berlin`. The nightly jobs run by it and the shopping day follows it. Without it Home uses `HOME_STORE_ZONE`, then New York |
| `HOME_STORE` | The id of [your store reader](#add-a-store). Left out, or `none`, prices are off |
| `HOME_STORE_ZONE` | The shop's time zone, if it differs from yours |
| `HOME_CART_TASK` | The ID of [the task that fills your cart](#from-the-kitchen-to-the-cart), to start it when the cart changes on a tablet. Needs `CART_TASK_KEY`. Left out, changes wait for the task's schedule |

With prices off, Home plans from what you paid before and marks those prices with an asterisk. A search on a tablet then finds only what Home already holds.

His keys are in [Credentials](../../docs/credentials.md).

### Add a store

Home comes without a store reader. **Before you write or use one, read the store's terms and get its written consent if they ask for it.** Many do, whether or not the pages are public.

Wegmans is an example. It lists the addresses it has for programs in its [llms.txt](https://www.wegmans.com/llms.txt), and its [terms](https://www.wegmans.com/terms) still ask for written consent before a program gathers what is there.

1. **Make a folder** outside this repository with an `index.js`, and return a [`StoreKind`](functions/src/prices/kind.ts):

   ```js
   exports.store = ({ load }) => {
     const { Refused } = load('prices/kind');

     return {
       id: 'greengrocer',
       name: 'Greengrocer', // as the tablets show it
       pictures: { host: 'pictures.greengrocer.example', path: '/shelf/' }, // the only place photos may come from
       picks: [], // departments to gather new things from each day, if you want that
       open: () => ({
         product: async (sku) => null, // one product's name, size, photo and price
         listing: async (sku) => null, // the same, with its aisle and rating
         departments: async () => [], // every product's address
       }),
     };
   };
   ```

   Product numbers are digits, and each product address ends in `/shop/product/123-Plum-Jam`: Home finds products by those words. Prices are in cents, for one or for a pound.
2. **Throw `Refused`** when the store says no, so that Home stops asking for the day.
3. **Name the folder** as `agents.home.store` in the [installation file](../../docs/deploy.md#the-installation-file), and set `HOME_STORE` to its id. If the two don't match, Home refuses to start.
4. **Give the same photo address to the tablets' gateway**, as `pictures` in its [`groceries.json`](../../surfaces/gateway/README.md), before the first photo arrives. Without it the gateway refuses the whole feed.
5. If Home already read another store, delete the `storeProducts` and `storeShelf` collections. They hold that store's product numbers.

## First steps after deploying

Run these from `agents/home/functions`. They use your active `gcloud` sign-in and write to the project in `GCLOUD_PROJECT`.

1. **Import past orders.** The plan needs a history. Use an Instacart export, or a CSV with a date and an item name. Keep the file outside this repository.

   ```sh
   export GCLOUD_PROJECT=your-home-project HOME_WAREHOUSE_PROJECT=your-home-project
   npm run shopping -- import ~/orders.csv --dry-run
   ```

   A date like 03/04/2026 is read by the other dates in the file: one 26/12/2026 shows that the day comes first. If none settles it, the import asks you to add `--dates day-first` or `--dates month-first`. On a computer set to a US time zone it takes the month first without asking. Prices can carry any currency sign and a decimal comma, but Home shows every price with a dollar sign.

   Leave out `--dry-run` to save it. Nothing imports orders by itself, so do this again after each shop.
2. **Copy the history to BigQuery** with `npm run shopping -- export`. After that it runs every morning.
3. **Make a credential for each thing the tablets use**, as below.

`scripts/shopping.cjs` lists the other commands at the top: the plan, the list, prices and the shopping day.

## The house endpoint

The house calls Home. Home never calls the house. Everything is on the `house` function:

| Call | Credential | Does |
| --- | --- | --- |
| `GET /home-data` | `home-data` | The weather |
| `GET /groceries` | `groceries` | The plan, list, cart and prices |
| `POST /groceries` | `groceries` | What people changed on a tablet |
| `GET /groceries/orders` | `groceries` | Past orders |
| `POST /recipes` | `recipes` | Takes [the recipes the house keeps](../../surfaces/protocol/house-recipes-v1.md), and answers with the ones Home lacks |
| `POST /cart` | `cart` | Takes the Instacart cart as it was just read, and answers with the one next step |

Send the credential as `Authorization: Bearer <token>`. Send back the `ETag` as `If-None-Match`, and an answer that hasn't changed comes back as an empty 304. The formats are in [`contracts`](functions/src/contracts).

Make a credential like this. The token goes into a new file and is never shown:

```sh
npm run mint:house -- --home home-1 --channel home-data --out ~/home-data.token
```

## Asking in chat

Ask Life "is rice on the list?" and he asks Home [over the Exchange](../exchange/README.md). Home answers with the list, the cart, the plan, the next shops and the last order, and [looks through products and past purchases](functions/src/groceries/answer.ts) for the words you used. Life can only read. Changes are still made on a tablet.

He can also ask for a recipe the kitchen keeps. [Connect the recipes page to Home](../../surfaces/docs/build/5-connect.md#weather-and-groceries) and the Pi sends a copy whenever one changes.

Home needs a webhook for this. If you registered him without one, [make him a `SWARM_WEBHOOK_SECRET` and register him again](../exchange/README.md#add-an-agent) with `/swarmSignal` before you deploy him.

## Spending cap

Home can cut his own project off from billing when it reaches 15 US dollars in a month, or an amount you choose. The 15 dollars are fixed in [`cost-cap.ts`](functions/src/platform/cost-cap.ts). Everything billed in that project then stops until you link billing again.

It works only if you set it up: a budget that publishes to the `cost-cap` topic, and a service account called `cost-cap` that may unlink billing. Google's cost figures arrive hours late, so a sudden burst can pass the cap.

The budget's name decides the amount:

| Name | Home stops at |
| --- | --- |
| `<project id> monthly $15` | 15 US dollars, for an account billed in dollars |
| `<project id> monthly cap` | The amount of the budget, in the currency you are billed in |

## Work on it

From `agents/home`:

```sh
npm --prefix functions ci
npm --prefix functions run verify
npm --prefix functions run test:emulator
(cd analysis && python3 -B -m unittest)
```

The third needs Java and the Firebase CLI. The [feature notes](../life/src/self/features/home.md) say what each part does and doesn't do.
