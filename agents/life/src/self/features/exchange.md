# The Exchange: how the agents talk

What `agents/exchange` does and doesn't do, one topic at a time.

<!-- spec id=exchange aliases="se|swarm exchange|rupert swarm exchange|rupertswarmexchange|message bus|endpoints" -->
### The Exchange
- **Does:** Carries every message between the agents. Each agent has its own key, and the Exchange decides who may send what to whom.
  - It checks the sender, passes the message to the receiving agent, and hands back the answer in the same call.
  - It keeps a small shared state, pages {{operator}} through Life when something can't be delivered, and watches the age of keys and credentials.
- **Triggers:** A call from an agent, plus its own schedules for the daily summary, key and credential checks, and the sealed-item sweep.
- **Code:** `agents/exchange/functions/src/index.ts`, `agents/exchange/functions/src/coordinator.ts`, `agents/exchange/functions/src/routes.ts`, `agents/exchange/functions/src/types.ts`
- **Data:** Its own project and Firestore. The database rules refuse every direct client; only its functions read or write.
- **Depends on:** routing, delivery, agent-keys, alerts
- **Limits:** It is optional: agents without one work alone. If it is down, no agent can reach another. Each carries on alone, without the others' answers.
- **Does not:**
  - Call a model or judge what a message says.
  - Have a page or anything to open in a browser.
  - Come with agents registered. The installer registers each one.
<!-- /spec -->

<!-- spec id=routing aliases="routes|route table|message types|command types|who may send what|who can send what|scheduling messages|status messages|pm queries|otto admin" -->
### Who may send what
- **Does:** Holds one table of message types. Each type has a fixed destination, and most have one allowed sender.
  - Life to PM: scheduling requests, booking confirmations, ticket requests, voice updates, and questions about ClickUp, work alerts and work data.
  - PM to Life: scheduling options, booking results, questions back, created tickets, and requests to run an approved Python script.
  - Any agent to Life: alerts, status summaries and messages for {{operator}}.
  - Any agent to Otto: admin requests. Life is the only one that sends them here.
  - Life to Home: questions about the groceries and recipes.
  - Handled inside the Exchange: PM's work-week figures, a change to the shared state, and lead notices.
  - The sender's name comes from its key, never from the message.
- **Code:** `agents/exchange/functions/src/routes.ts`, `agents/exchange/functions/src/coordinator.ts`, `agents/exchange/functions/src/types.ts`
- **Messages:**
  - From Life: `SCHEDULING_REQUEST`, `BOOKING_CONFIRM`, `TICKET_CREATE`, `VOICE_UPDATED`, `CLICKUP_QUERY`, `WORK_ALERTS_QUERY`, `BIGQUERY_QUERY`, `OTTO_ADMIN`, `HOME_QUERY`, `STATE_OVERRIDE`.
  - From PM: `SCHEDULING_OPTIONS`, `BOOKING_CONFIRMED`, `CLARIFICATION_NEEDED`, `TICKET_CREATED`, `PYTHON_REQUEST`, `WORK_WEEK_UPDATE`.
  - From any agent: `AGENT_ALERT`, `AGENT_STATUS_SUMMARY`, `OPERATOR_ALERT`.
- **Depends on:** delivery, client-data, shared-state, alerts
- **Limits:** The table also lists message types for a coding agent that isn't in this repo, and `VOICE_PROPOSAL`, which nobody receives and which is refused.
- **Does not:**
  - Accept an unknown type or a wrong sender. Both are refused and raise an alert.
  - Check most messages' contents. It checks booking results and the two client-data types; the receiver checks the rest.
<!-- /spec -->

<!-- spec id=delivery aliases="deliveries|retries|retry|dead letters|dead letter|undelivered|idempotency|duplicates|duplicate|replies|reply|ordering|run mode|test mode" -->
### Delivery, answers and retries
- **Does:** Delivers a message once, while the sender waits, and returns the receiver's answer.
  - If the receiver is missing, unreachable or answers with an error, the message is marked `dead`, kept with its reason, and alerted. The sender is told why.
  - A repeat with the same key is answered `duplicate` and not delivered again, even if the first one died. To try again, the sender uses a new key.
  - Booking results are the exception. A failed one can be sent again under the same key, and a repeat with different details is refused, so a booking is never lost or doubled.
  - Every message says its run mode. Test, eval and replay messages are marked as such, and only Life, PM and the Exchange may use those modes; anyone else's count as production.
- **Triggers:** An agent posts a message.
- **Code:** `agents/exchange/functions/src/coordinator.ts`, `agents/exchange/functions/src/booking-delivery.ts`, `agents/exchange/functions/src/platform/context.ts`
- **Data:** `commands`, `deadLetters`.
- **Depends on:** routing, alerts, archive
- **Limits:**
  - A dead message still comes back as HTTP 200, with `status: dead` in the answer. Senders that look only at the HTTP code, such as Life's own status report, take it as sent.
  - A long answer is returned whole, but the stored copy is cut at `MAX_REPLY_BYTES` in `types.ts`.
  - A repeat is recognised only while the first message is still kept.
- **Does not:**
  - Queue messages or promise their order.
  - Retry a delivery itself. Any retry is the sender's.
  - Keep test messages apart. They reach the same agents; they just never page.
<!-- /spec -->

<!-- spec id=client-data aliases="client data|client data routes|work data|temporary client data|transient|no bodies|pm analytics|python request|bigquery query|compute request" -->
### Client data in passing
- **Does:** Carries two kinds of message without keeping what they say.
  - Life asks PM a question about work data and gets the rows back.
  - PM asks Life to run an approved Python script and gets the result back.
  - The Exchange passes each one on under its own Google identity, so the receiver knows it came from the Exchange, and marks answers not to be cached.
- **Code:** `agents/exchange/functions/src/pm-analytics.ts`, `agents/exchange/functions/src/coordinator.ts`, `agents/life/src/platform/pm-analytics.ts`, `agents/life/src/platform/pm-compute-receiver.ts`
- **Messages:** `BIGQUERY_QUERY` (Life to PM), `PYTHON_REQUEST` (PM to Life).
- **Settings:** `PM_ANALYTICS_URL` and `LIFE_COMPUTE_URL` say where each goes.
- **Data:** `pmReceipts` holds a hashed id and whether it was accepted, finished or failed. A receipt goes after seven days.
- **Depends on:** routing, archive, pm:pm, life:life
- **Limits:** A repeat of the same request gets `duplicate` and no answer, since none was kept.
- **Does not:**
  - Store the question, the inputs, the answer or the text of an error.
  - Appear in `commands`, in the dead letters, in the daily message counts or on the lens.
  - Page anyone when one fails. Only the agent that asked is told.
<!-- /spec -->

<!-- spec id=agent-keys aliases="api key|api keys|agent key|exchange keys|key rotation|rotate keys|authentication|key age" -->
### Agent keys and their rotation
- **Does:** Gives each agent one key, kept here only as a hash, and lets the agent replace it without a gap.
  - The agent asks for a new key with its current one, stores it in its own Secret Manager, then confirms with the new one. Until it confirms, the old key stays in charge.
  - After that the old key still works for a grace period, then stops.
  - An agent that receives messages gets a new webhook secret at the same time.
  - A weekly check pages for any key that is too old, or a new one that was never confirmed.
- **Triggers:** A monthly schedule for each agent, once set up; `agent-keys.mjs rotate <agent>` by hand; the age check on Mondays.
- **Code:** `agents/exchange/functions/src/keys.ts`, `agents/exchange/functions/src/auth.ts`, `agents/exchange/functions/src/key-age.ts`, `agents/exchange/scripts/agent-keys.mjs`
- **Settings:** `config/keys.graceHours`; without it, `DEFAULT_GRACE_HOURS` in `keys.ts`. `agent-keys.mjs status` shows where each key stands.
- **Data:** `agents` (key hashes and dates).
- **Depends on:** agent-registry, alerts, secrets
- **Limits:** Nothing rotates until `agent-keys.mjs schedule <agent>` has been run for that agent. A key is overdue after `KEY_MAX_AGE_DAYS` in `key-age.ts`.
- **Does not:**
  - Rotate an agent's key for it. The agent does that; the Exchange answers and checks.
  - Store or show a key; it can't recover one that is lost.
<!-- /spec -->

<!-- spec id=agent-registry aliases="registry|agent registration|register agent|trust and scopes|trust levels|trust level|scopes|permissions|webhooks|webhook url" -->
### The register of agents
- **Does:** Keeps one record for each agent: its name, where to deliver its messages, its trust level and what its key may do.
  - An agent may post messages, read the shared state, or both.
  - Trust level 1 is the owner's agent. Only that level may change the shared state, and it is the level lead notices go to.
- **Triggers:** An installer registers or updates an agent with the admin key.
- **Code:** `agents/exchange/functions/src/registry.ts`, `agents/exchange/functions/src/pm-registry.ts`, `agents/exchange/functions/src/auth.ts`
- **Settings:** `SWARM_ADMIN_KEY` opens registration, the gatekeeper's settings and the early end of an old key.
- **Data:** `agents`.
- **Depends on:** agent-keys, routing
- **Limits:** Being registered doesn't let an agent receive messages. The route table must also name it.
- **Does not:**
  - List, disable or delete an agent; there is no call for that.
  - Judge whether an agent is alive. It takes a heartbeat and stores the time, but nothing reads it. Life judges that from the status reports.
<!-- /spec -->

<!-- spec id=secrets aliases="credential watch|credentials|credential check|secret manager|old credentials|expired credentials|admin key|replace a credential" -->
### The credential watch
- **Does:** Checks once a week that every credential in the installation is on a list and young enough.
  - It pages for one that is too old, retired but still enabled, not on the list, or unreadable. Each page covers one project and one reason.
  - Credentials are sorted by how they are replaced: by themselves, by a command, by hand, only after a leak, or retired.
  - An alert about one replaced by hand names the page with the steps: `docs/credentials.md`, or the installation's own.
  - `agent-keys.mjs` also walks a person through replacing the admin key, the agents' lens tokens and the phone app's secret, each in two steps: put the new one in, then finish.
- **Triggers:** Mondays at 14:05 UTC, or `agent-keys.mjs watch`.
- **Inputs:** The names and dates of secrets in the listed projects.
- **Code:** `agents/exchange/functions/src/credential-age.ts`, `agents/exchange/functions/src/credentials.json`, `docs/credentials.md`, `agents/exchange/scripts/agent-keys.mjs`, `scripts/stage-iam.cjs`
- **Settings:** The installation's own private list of projects, added when the packages are prepared, and `credentialSteps`, its own page of steps. The age limits are `maxAgeDays` in `credentials.json`.
- **Depends on:** agent-keys, alerts
- **Limits:** The shared code lists no projects, so it checks nothing until an installation adds its own.
- **Does not:**
  - Read a credential's value.
  - Replace anything itself. It says what is due.
  - See passwords or keys kept outside Secret Manager, except the deploy accounts' keys it is told about.
<!-- /spec -->

<!-- spec id=alerts aliases="exchange alerts|unhandled events|paging|pages|alert kinds|undelivered alert" -->
### Exchange alerts
- **Does:** Tells {{operator}} when the Exchange couldn't do its job, by sending Life a high-severity alert that Life pushes. Without Life nobody gets it.
  - It covers an unknown message type, a wrong sender, a dead delivery, a lead that reached nobody, a refused or unread sealed item, and overdue keys or credentials.
  - The same problem from the same agent pages once an hour. Repeats are counted on the same record.
  - After each of its scheduled jobs it sends Life a status with how every job is doing. Life tells {{operator}} when one breaks, when it works again, and when these reports stop.
- **Code:** `agents/exchange/functions/src/alerts.ts`, `agents/exchange/functions/src/jobs.ts`, `agents/exchange/functions/src/routes.ts`
- **Messages:** `AGENT_ALERT` and `AGENT_STATUS_SUMMARY` to Life.
- **Data:** `exchangeAlerts`, `scheduledJobs`.
- **Depends on:** archive, life:life, life:swarm-health
- **Limits:** If Life is the one that's down, the page can't arrive. The record stays here, marked undelivered.
- **Does not:**
  - Page for test, eval or replay messages; those are only recorded.
  - Try a failed page again.
  - Say when a problem is over, except for a scheduled job.
  - Page for a failed client-data request.
<!-- /spec -->

<!-- spec id=shared-state aliases="state|system state|get state|getstate|work week|state override|public status" -->
### Shared state
- **Does:** Keeps one current record that agents can read.
  - PM puts the work week in it: how full the calendar is, ticket and email volume, and a busyness score.
  - Life adds the public status of the agents.
  - A reader is also told how many minutes old the data is.
- **Triggers:** Those two messages arrive; an agent with read access asks.
- **Outputs:** Life reads it for its chat and serves it to the dashboard.
- **Code:** `agents/exchange/functions/src/coordinator.ts`, `agents/life/src/exchange/state.ts`, `agents/life/src/exchange/public-status.ts`
- **Messages:** `WORK_WEEK_UPDATE`, `STATE_OVERRIDE`.
- **Data:** `state/current`.
- **Depends on:** routing, agent-registry
- **Does not:**
  - Keep a history; each update replaces the last.
  - Limit what the owner's agent may overwrite. A state change can set any top-level field.
<!-- /spec -->

<!-- spec id=lead-gatekeeper aliases="gatekeeper|leads|lead notify|lead alerts|lead push|interrupt threshold|snr" -->
### The lead gatekeeper
- **Does:** Decides whether a sales lead is worth interrupting {{operator}} for.
  - It multiplies the lead's urgency by its relevance and compares that with a threshold. A lead above it goes to the owner's agent, and Life pushes it.
  - Every lead is recorded, passed or not.
- **Triggers:** A `LEAD_NOTIFY` message. No agent in this repo sends one, so it stays idle unless an installation adds a sender.
- **Code:** `agents/exchange/functions/src/coordinator.ts`, `agents/exchange/functions/src/registry.ts`, `agents/life/src/swarm/signal.ts`
- **Messages:** `LEAD_NOTIFY`.
- **Settings:** `config/gatekeeper`: the threshold and an on/off switch, changed with the admin key. Switched off, every lead passes.
- **Data:** `signals`.
- **Depends on:** alerts, agent-registry
- **Does not:**
  - Read the lead or score it. The sender supplies both numbers.
  - Try again when a lead can't be delivered; that raises an alert.
<!-- /spec -->

<!-- spec id=sse aliases="secure swarm exchange|sealed exchange|sealed items|sealed item|sealed|secrets channel" -->
### Sealed items
- **Does:** Lets one agent leave a secret for another that the Exchange itself can't read.
  - The sender encrypts it for the receiver and signs it. The Exchange checks the signature and who may send that kind, stores it, and tells the receiver it is waiting.
  - Only the receiver can take it, and the sender can take it back. One-time items are deleted when taken.
  - Hourly, expired items are removed. A one-time item that expired before it was taken raises an alert.
- **Code:** `agents/exchange/functions/src/sealed/exchange.ts`, `agents/exchange/functions/src/sealed/sse.ts`, `agents/exchange/functions/src/sealed/peers.ts`, `agents/life/src/sealed/client.ts`
- **Messages:** `SEALED_READY`, sent only by the Exchange.
- **Data:** `sealed`, `sealedAudit` (who and when, never the content), `sealedRate`.
- **Depends on:** alerts, archive
- **Limits:**
  - Not in use as shipped. No agent's public keys are listed in `peers.ts`, so every item is refused until an installation adds them.
  - Only one kind of item is defined, sent to Life by a coding agent that isn't in this repo.
- **Does not:**
  - Carry ordinary data. It is for secrets only.
  - Get opened by Life here. Life notes that an item is waiting and nothing in this repo takes it.
  - Work for RupertHome, which isn't one of its agents.
<!-- /spec -->

<!-- spec id=hop-recording aliases="hops|hop|message tracing|lens recording|hop stamps" -->
### Recording messages on the lens
- **Does:** When a lens is set up, records each delivered message on it: who sent it, who it was for and its type, once as it leaves and again when the receiver answers. A message that left and never arrived shows as such.
- **Triggers:** Each delivery to another agent.
- **Code:** `agents/exchange/functions/src/seam.ts`, `agents/exchange/functions/src/coordinator.ts`
- **Settings:** `APERTURE_ENDPOINT`. Without it nothing is recorded and no lens token is needed.
- **Depends on:** delivery
- **Does not:**
  - Record what a message says.
  - Fail a delivery when the lens is down.
  - Record client-data requests, the Exchange's own alerts, or what it handles itself.
<!-- /spec -->

<!-- spec id=archive aliases="retention|daily summary|daily summarizer|summaries|cleanup|how long messages are kept|backup|backups" -->
### How long things are kept
- **Does:** Gives almost everything the Exchange stores an end date, and Firestore deletes it after that.
  - A finished message is kept for a week, one that never finished for a month, and a booking result until a month after the meeting.
  - Dead letters and alerts are kept for a month, sealed-item records for three months, and a client-data receipt for a week.
  - Each night it writes a short summary of the day: message counts by type and result, leads passed and held back, which agents were active, and how much is stored.
- **Triggers:** The end date is set when a record is written. The summary runs at 02:00 New York time, for the New York day before.
- **Code:** `agents/exchange/functions/src/retention.ts`, `agents/exchange/functions/src/summarizer.ts`, `agents/exchange/firestore.indexes.json`
- **Data:** `summaries`, which are kept for good.
- **Limits:** The periods are in `RETENTION` in `retention.ts`. The delete rules must be deployed with `firestore.indexes.json`, and Firestore may take a day or so after the date.
- **Does not:**
  - Back up or archive messages. Once deleted, they are gone.
  - Show the daily summary to anyone; no agent reads it.
  - Count client-data requests in the day's messages, only how many receipts are stored.
<!-- /spec -->
