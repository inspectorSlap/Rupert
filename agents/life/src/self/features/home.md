# RupertHome: the household agent

What `agents/home` does and doesn't do, one topic at a time.

<!-- spec id=home aliases="ruperthome|rupert home|home agent|house agent|household agent" -->
### RupertHome
- **Does:** Looks after the house's own data: the weather at home, what the household buys, the plan for the weekly shop, store prices, and the shopping cart.
  - It serves the tablets in the house through one endpoint that the house calls.
  - He reports his health to Life every few minutes, if the installation has an Exchange, and answers Life's questions about the groceries and recipes (`questions`). The rest of his work needs no other agent.
  - One model call, the weekly grocery plan. Everything else is code and arithmetic.
- **Triggers:** Its own schedules, records changing in its own database, and calls from the house.
- **Code:** `agents/home/functions/src/index.ts`, `agents/home/functions/src/firestore/collections.ts`, `agents/home/functions/src/platform/runtime.ts`, `agents/home/analysis/main.py`
- **Settings:** `RUPERT_HOME_MODEL` (direct or the lens), `HOME_EXCHANGE_URL`, `HOME_LOCATION`, `HOME_WAREHOUSE_PROJECT`, `HOME_TIMEZONE`, `HOME_STORE`, `HOME_STORE_ZONE`.
- **Data:** Its own project and Firestore. No other agent opens them; Life asks.
- **Depends on:** home-data, grocery-plan, exchange, exchange:exchange
- **Does not:**
  - Take a change from chat. Rupert in chat can read the grocery list, the plan, prices, the cart and the recipes, but not change them.
  - Hold {{child}}'s day or the household notes {{operator}} gives in chat. Those are Life's.
  - Include the tablets, their software, the small computer in the house that feeds them, or room controls. Those run in the house, from the `surfaces` folder.
<!-- /spec -->

<!-- spec id=home-data aliases="home data|house endpoint|topics|publications|what the tablets show|house credential" -->
### What the house can fetch
- **Does:** One private endpoint that the house calls; nothing ever calls into the house.
  - `/home-data` gives the published topics. Weather is the only one published today.
  - `/groceries` gives the grocery feed and takes the changes people make on a tablet. `/groceries/orders` gives past orders.
  - `/cart` takes the shopping cart as last read and answers with the next step to make in it.
  - `/recipes` takes the recipes the house keeps and answers with the ones still to send (`recipes`).
  - An answer that hasn't changed since the last call comes back as "not modified".
  - A topic's revision only goes up, and an older fetch never replaces a newer one.
- **Triggers:** A call from the house.
- **Code:** `agents/home/functions/src/house/handler.ts`, `agents/home/functions/src/house/credentials.ts`, `agents/home/functions/src/house/contact.ts`, `agents/home/functions/src/publications/store.ts`, `agents/home/functions/src/contracts/home-data-v1.ts`, `agents/home/functions/scripts/mint-house-credential.cjs`
- **Settings:** `npm run mint:house` in a terminal makes a credential for one channel: home-data, groceries, cart or recipes. The token goes to a new private file and is never printed.
- **Data:** `publications`, `houseCredentials` (a hash of each token, never the token), `houseContact` (when the house last called).
- **Limits:** Two credentials per channel can work at once, so one can be replaced without a gap. Sizes are `MAX_TOPIC_BYTES`, `MAX_BUNDLE_BYTES` and `MAX_TOPICS` in `home-data-v1.ts`.
- **Does not:**
  - Publish a calendar. The format has a place for one, but nothing fills it.
  - Let one channel's credential open another.
  - Push anything to a tablet; the house sees a change the next time it asks.
<!-- /spec -->

<!-- spec id=weather aliases="forecast|temperature|openweather|weather at home|house weather" -->
### Weather for the house
- **Does:** Fetches the weather at home and publishes it for the tablets: now, today's high and low, the next hours and the next days, in Fahrenheit.
  - A failed fetch is tried once more. If that fails too, the topic says the weather is unavailable and why, rather than showing old numbers as current.
- **Triggers:** Every 25 minutes.
- **Inputs:** OpenWeather, with RupertHome's own key and the home's fixed location.
- **Outputs:** The `weather` topic, read by the house.
- **Code:** `agents/home/functions/src/weather/refresh.ts`, `agents/home/functions/src/weather/openweather.ts`, `agents/home/functions/src/weather/project.ts`, `agents/home/functions/src/weather/location.ts`, `agents/home/functions/src/entry/weather.ts`
- **Settings:** `HOME_LOCATION` (coordinates and a label, and a time zone if it isn't `HOME_TIMEZONE`), `OPENWEATHER_API_KEY`.
- **Depends on:** home-data
- **Limits:** `HOURS` and `DAYS` in `project.ts` say how far ahead it goes; `WEATHER_TTL_S` in `refresh.ts` says how long a reading counts as fresh.
- **Does not:**
  - Carry severe weather alerts; it asks OpenWeather to leave them out.
  - Follow {{operator}}'s phone. It is always the weather at home, and Life fetches its own weather separately.
  - Publish the coordinates, only the label.
<!-- /spec -->

<!-- spec id=shopping aliases="shopping list|grocery list|purchase history|what we buy|order history|import orders|purchases warehouse|purchases table|warehouse" -->
### Shopping list and purchase history
- **Does:** Keeps the household's past grocery orders and one shopping list.
  - Orders are imported from a file: an Instacart history export, or a CSV with a date and an item name. A file with bad lines writes nothing unless told to skip them. Whether 03/04 is March 4 or 3 April is learned from the file's other dates, or asked. Importing the same order twice changes nothing.
  - The list has one line per product, whoever added it. Adding it again keeps the larger amount.
  - An imported order marks the lines it covers as bought, if they were added before that order.
  - Every morning the whole history is copied to BigQuery, one row per thing bought, for the weekly needs script to read.
- **Triggers:** Someone runs `npm run shopping` in a terminal (import, history, export, needs, plan, day, prices, list, add, bought, remove), someone changes the list on a tablet, or the morning copy at 05:50, home time.
- **Code:** `agents/home/functions/src/shopping/import.ts`, `agents/home/functions/src/shopping/history.ts`, `agents/home/functions/src/shopping/list.ts`, `agents/home/functions/src/warehouse/purchases.ts`, `agents/home/functions/scripts/shopping.cjs`
- **Settings:** `HOME_WAREHOUSE_PROJECT` names the project that holds the copy.
- **Data:** `shoppingOrders`, `shoppingList`; BigQuery `home.purchases`, rebuilt whole each time.
- **Limits:** An order that disagrees with one already kept is left as it was and reported. The copy refuses to run on an empty history, so it can't wipe itself. A failed copy shows only as a failed run.
- **Does not:**
  - Import orders by itself. If nobody imports, the history stops at the last import.
  - Copy the shopping list to BigQuery, only what was bought.
  - Delete list lines; they are marked bought or removed.
<!-- /spec -->

<!-- spec id=grocery-plan aliases="grocery shopping|groceries|weekly shop|weekly shop plan|grocery recommendations|buy ahead|weekly needs|running out|restock|what do we need|how much to buy|shopping day" -->
### The weekly grocery plan
- **Does:** Advises what to buy at the next main shop, and how much.
  - A script first works out, by arithmetic alone, what the household is likely to need: how often each thing is bought, when it was last bought, and whether there is still stock.
  - The model then reviews that and may add a few things (needed, goes with something, in season, on sale), offer ideas from the store's shelf, say what to buy ahead or check first, and suggest another day when something can't wait.
  - The model judges what keeps from what it knows of food. No list tells it.
  - Code has the last word on the rest. The script's own items stay, with its amounts and prices. An addition or a buy-ahead that breaks a rule is left out and the reason is kept.
  - The shop is set for a week after the last main one until a person moves it.
- **Triggers:** Every night at 06:15, home time, or when a person moves the shopping day. The model is called only if the findings, the list, the sales or its instructions have changed.
- **Inputs:** The BigQuery copy of past purchases, the shopping list, store prices and the store's shelf.
- **Outputs:** A plan for that day, shown on the tablets and by `npm run shopping -- plan`. When a plan is made again, what a person ticked or changed is kept.
- **Code:** `agents/home/analysis/weekly_needs.py`, `agents/home/functions/src/groceries/plan.ts`, `agents/home/functions/src/groceries/run.ts`, `agents/home/functions/src/groceries/day.ts`, `agents/home/functions/src/groceries/safe-days.ts`, `agents/home/functions/src/judges/worker.ts`
- **Surfaces:** `home.grocery-shopping-v1` makes the plan. `home.grocery-shopping.quality-v1` judges it afterwards, only when a lens is used.
- **Settings:** `RUPERT_HOME_MODEL`: `direct` with `ANTHROPIC_API_KEY`, otherwise the lens. The model is `MODEL` in `plan.ts`.
- **Data:** `groceryDay`, `groceryFindings`, `groceryPlans`, `groceryShops`, `judge_jobs`.
- **Depends on:** shopping, store-prices, tablet-groceries
- **Limits:**
  - If the BigQuery copy is empty or older than `STALE_HOURS` in `weekly_needs.py`, no new findings are made and the last plan stays.
  - A failed plan keeps its reason and is made again only when findings are next saved. There is no second model to fall back on.
  - A person can move the shop up to `MAX_AHEAD_DAYS` ahead (`day.ts`).
  - Raw poultry, ground meat and fish are counted as good for two days at most, cooked food for four (`safe-days.ts`).
- **Does not:**
  - Order or buy anything, or move the shop by itself; it only suggests another day.
  - Advise on cooking or storing food.
  - Know what is in the kitchen. It works from what was bought and when.
  - Get judged in direct mode.
<!-- /spec -->

<!-- spec id=tablet-groceries aliases="groceries tablet|kitchen tablet|grocery feed|store search|tick|later shops" -->
### Groceries on the tablets
- **Does:** Gives the tablets the plan, the list, the cart, prices and past orders, and acts on what people tap.
  - People can tick or untick something, change an amount, swap for a similar product, put the ticked things on the list, add or remove a list line, move the shopping day, search the store, and set how many of a thing the cart should hold.
  - Each change is acted on once and answered done or refused. Sending it again gets the same answer.
  - "Maybe" items and ideas start unticked, and so does a thing waiting for a sale until the sale starts.
  - It also shows the next few shops with their usual things. That is a guess, not a plan.
- **Triggers:** The feed is rebuilt after a change on a tablet, a new plan, a cart reading, a list change or an import in the terminal, and the morning price check.
- **Code:** `agents/home/functions/src/groceries/feed.ts`, `agents/home/functions/src/groceries/changes.ts`, `agents/home/functions/src/groceries/shop.ts`, `agents/home/functions/src/groceries/looks.ts`, `agents/home/functions/src/contracts/house-groceries-v1.ts`
- **Data:** `groceryFeed`, `groceryChanges`, `groceryShops`, `storeLooks`.
- **Depends on:** home-data, grocery-plan, shopping, instacart-cart, store-prices
- **Limits:** Store searches have a daily limit, `MAX_A_DAY` in `looks.ts`. What fits on a tablet is capped in `house-groceries-v1.ts`.
- **Does not:**
  - Let one change it doesn't understand hold up the others; that one is refused by itself.
  - Swap a thing for something unlike it.
  - Log what was typed in a store search.
<!-- /spec -->

<!-- spec id=instacart-cart aliases="cart|instacart|instacart cart|shopping cart|cart task" -->
### The Instacart cart
- **Does:** Keeps a copy of the household's Instacart cart and works out the one next step that brings it in line with what people asked for on the tablets.
  - A scheduled Claude task with the Instacart cart tool reads the cart, sends it here, and makes the one call it is given. The task decides nothing.
  - The next reading shows whether that step worked. If not, the tablet shows the change as failed, with the reason.
  - It can add a thing or raise its amount. It lowers or removes a row only when a person asked for that row on a tablet, or to take back what the task itself added.
  - A weight in pounds is turned into a count from the store's price. If that isn't known, the change fails and asks for it to be added on Instacart.
  - With `HOME_CART_TASK` set, a change on a tablet starts the task at once. Changes made before that run reads the cart, or while it is making a call, go with it. A later one starts another run.
- **Triggers:** Each time the task posts the cart to `/cart`. A change to the cart on a tablet.
- **Code:** `agents/home/functions/src/groceries/cart.ts`, `agents/home/functions/src/groceries/cart-start.ts`, `agents/home/functions/src/house/handler.ts`
- **Data:** `groceryCart`, `cartChanges`.
- **Depends on:** home-data, tablet-groceries, store-prices
- **Limits:**
  - The task is not in this repo. Until someone sets it up, there is no cart and changes to it wait.
  - Claude allows a task 30 such starts an hour. If a start fails, that is only in the logs, and the change waits for the next start or the task's own schedule.
  - One step per reading, so several changes take several rounds. A step whose run was lost is given up after `LOST_MS`, and a waiting change is dropped after `WAIT_MS`, both in `cart.ts`.
  - When the cart empties, its last contents are shown as the newest past order until the real order is imported.
- **Does not:**
  - Check out, place an order, clear the cart, or change the address, store or delivery time.
  - Remove a wrong product that Instacart's own search put in. It names it and leaves it for a person.
  - Add the emptied cart to the purchase history.
<!-- /spec -->

<!-- spec id=store-prices aliases="prices|on sale|sale|sales|todays price|product pictures|asterisk|store shelf" -->
### Store prices
- **Does:** Looks up today's delivery price for what the household buys at its one store, with any sale and its last day, the size and a picture.
  - It matches a product by its name and the price last paid. One it can't match is left unmatched and looked for again later.
  - It also gathers a changing shelf of things the household has never bought, for the plan's ideas.
  - With no price from the store, the last price paid is shown.
- **Triggers:** Every morning at 05:00, home time, or `npm run shopping -- prices`.
- **Outputs:** Prices for the plan and the tablets. An older price is marked with an asterisk.
- **Code:** `agents/home/functions/src/prices/run.ts`, `agents/home/functions/src/prices/refresh.ts`, `agents/home/functions/src/prices/price.ts`, `agents/home/functions/src/prices/shelf.ts`, `agents/home/functions/src/prices/stores.ts`, `agents/home/functions/src/entry/prices.ts`
- **Settings:** `HOME_STORE` names the store. Left out, or `none`, prices are off, and a search finds only what is already held. `HOME_STORE_ZONE`: the shop's time zone.
- **Data:** `storeProducts`, `storeShelf`, `storeRuns`.
- **Limits:**
  - The code that reads a store isn't included. The household adds its own when it deploys, and the README says to get the store's written consent first.
  - It asks one product at a time with a pause, up to `MAX_ASKED` in `refresh.ts`, and stops if the store refuses or keeps failing. What it had learned is kept.
  - A price counts as current for `FRESH_MS` in `price.ts`.
- **Does not:** Sign in to the store, use coupons, touch a cart, or compare stores.
<!-- /spec -->

<!-- spec id=exchange aliases="home status|home health|home heartbeat|home key rotation|home exchange key" -->
### RupertHome's status and his Exchange key
- **Does:** Tells Life how RupertHome is doing, and replaces his own Exchange key.
  - An empty `HOME_EXCHANGE_URL` means there is no Exchange. Then he does neither, and a broken job shows only in his logs.
  - The report covers the weather, whether the house has called lately, whether the model can be reached, and each scheduled job. His colour is the worst of them. Life tells {{operator}} when a job breaks.
  - When his key is due, he makes a new one, stores it in his own Secret Manager and confirms it. If confirming keeps failing, the old key is put back.
- **Triggers:** The report goes every `PERIOD_MIN` minutes (`status.ts`). Rotation runs on the schedule set for this agent from the Exchange's key tool.
- **Outputs:** The status shows on Life's Swarm health page.
- **Code:** `agents/home/functions/src/exchange/url.ts`, `agents/home/functions/src/exchange/status.ts`, `agents/home/functions/src/platform/jobs.ts`, `agents/home/functions/src/exchange/client.ts`, `agents/home/functions/src/exchange/key.ts`, `agents/home/functions/src/entry/exchange.ts`
- **Messages:** Sends `AGENT_STATUS_SUMMARY` to Life. What he receives is in `questions`.
- **Settings:** `HOME_EXCHANGE_URL`, `SWARM_API_KEY`, `SWARM_WEBHOOK_SECRET`.
- **Data:** `scheduledJobs`: how each job's last run ended.
- **Depends on:** exchange:exchange, home-data, weather, life:swarm-health
- **Limits:** The house counts as quiet after `HOUSE_QUIET_MS`. A report that gets no answer is tried once more; after that the next one goes at its normal time.
- **Does not:** Push when the weather, the house or the model goes red; the colour shows it. Report on the grocery plan or the cart, whose failures show in the logs or on the plan. Call a price check that stopped early a failure.
<!-- /spec -->

<!-- spec id=questions aliases="ask home|home groceries|home recipes|home query|is it on the list|on my grocery list|what did we buy|grocery question|recipe question" -->
### Questions about the groceries and the recipes
- **Does:** Answers Life, so {{operator}} can ask Rupert in chat what is on the grocery list or how a recipe goes.
  - Groceries: the list, the cart and when it was last read, the plan with what is ticked and what isn't, what is usually due at the next shops, and the last order. It is what the tablets show, kept in the same place.
  - Asked about a thing by name, it also gives the products and past purchases whose names share a word with it, the closest first, with prices.
  - Recipes: the names of all of them, or by a word in the name or the ingredients, the closest few whole.
- **Triggers:** `HOME_QUERY` from Life, through the Exchange.
- **Code:** `agents/home/functions/src/exchange/swarmSignal.ts`, `agents/home/functions/src/exchange/ask.ts`, `agents/home/functions/src/groceries/answer.ts`, `agents/home/functions/src/recipes/answer.ts`, `agents/home/functions/src/entry/exchange.ts`
- **Messages:** Receives `HOME_QUERY` and answers in the same call.
- **Settings:** `SWARM_WEBHOOK_SECRET`, the same one he is registered with at the Exchange.
- **Depends on:** exchange, tablet-groceries, instacart-cart, recipes, life:household-questions
- **Limits:** A search gives at most `MAX_FOUND` products and as many purchases (`groceries/answer.ts`), and `MAX_WHOLE` whole recipes (`recipes/answer.ts`). The cart is as it was when the cart task last read it.
- **Does not:**
  - Change anything, or search the store or the web.
  - Answer any agent but Life.
  - Know the household's lights or doorbell. Those are in the house, and nothing here can ask it.
<!-- /spec -->

<!-- spec id=recipes aliases="recipe|cookbook|kitchen recipes|recipe copy" -->
### His copy of the household's recipes
- **Does:** Keeps a copy of the recipes the family sends to the kitchen, so Rupert can answer from them.
  - The Pi's recipe service sends it: when the service starts, and when a recipe is added, changed, removed or put back.
  - A recipe removed in the house is marked here and left out of answers, never deleted. Put back, it counts again.
- **Triggers:** `POST /recipes` from the Pi, on the house endpoint.
- **Code:** `agents/home/functions/src/recipes/book.ts`, `agents/home/functions/src/contracts/house-recipes-v1.ts`, `agents/home/functions/src/house/handler.ts`
- **Settings:** a `recipes` credential for the house (`npm run mint:house`).
- **Data:** `recipes`, and `emitterState/recipes`: when the house last sent word.
- **Depends on:** home-data, questions
- **Limits:** 2000 recipes, `MAX_RECIPES_BYTES` a letter (`house-recipes-v1.ts`).
- **Does not:** Change a recipe or send one to the kitchen; the house's copy is the one people change. Keep earlier versions. Put a recipe's ingredients on the grocery list.
<!-- /spec -->

<!-- spec id=cost-cap aliases="cap|home budget|home cost|home spending limit|monthly cost" -->
### RupertHome's spending cap
- **Does:** Stops RupertHome's own Google Cloud project from spending past a monthly amount by unlinking it from billing.
  - Everything RupertHome does then stops, until {{operator}} links billing again.
- **Triggers:** A Google budget notice that says the month's cost has reached the cap.
- **Code:** `agents/home/functions/src/platform/cost-cap.ts`, `agents/home/functions/src/entry/cost-cap.ts`
- **Settings:** `CAP_USD` in `cost-cap.ts`, or the budget's own amount when it is named `monthly cap` or billing isn't in US dollars. The budget itself and the `cost-cap` service account must be set up in Google Cloud, or nothing is capped.
- **Limits:** Google's cost figures run hours late, so spending can pass the cap before it acts.
- **Does not:**
  - Count model calls billed outside this project.
  - Cap any other agent, or act on any other budget's notice.
  - Turn billing back on by itself.
<!-- /spec -->
