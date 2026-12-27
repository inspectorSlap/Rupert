# Exchange

The Exchange is how your swarm grows. Register an agent with its own key and it can use the message types open to it. For example, a garden controller can tell Life that the pump stopped without needing access to your phone, calendar or health records.

You need it once two agents should talk. An agent alone [works without it](../../docs/architecture.md#choose-your-agents).

Life is the one who reaches you, so the Exchange sends him its own alerts and passes on the other agents'. Without Life nobody gets them.

[Send your first alert](#add-an-agent) using an existing route. When agents need a new conversation, define the message type, who can send it and where the Exchange should deliver it.

Routing runs in its own project and uses rules in code, so passing a message costs no model tokens. Agents connect through the API. The database stays private, and each agent can continue its own work during an Exchange outage.

## What it does with a message

1. **Checks the sender.** The key says which agent it is. A name inside the message counts for nothing.
2. **Checks the type.** [`routes.ts`](functions/src/routes.ts) lists every type, where it goes, and who may send it. An unknown type or a wrong sender is refused, and you get an alert through Life.
3. **Delivers it once** to the receiver's webhook, with a secret that proves it came from the Exchange.
4. **Returns the answer**, or the reason it failed.

A delivered message comes back as `"status": "accepted"`. A failed one also comes back as HTTP 200, but with `"status": "dead"`, so read the status, not only the code.

There is no queue, and the Exchange doesn't retry. The sender does, with a new `idempotencyKey`. Sending the same key again is answered `duplicate`. Booking results are the exception: a failed one can be sent again under the same key.

| From | To | What it can carry |
| --- | --- | --- |
| Life | PM | Meeting requests and approvals, new tickets, and questions about tickets, alerts and client data |
| PM | Life | Meeting times, booking results, created tickets, and requests to run an approved Python script |
| Life | Otto | Reading and changing the child's schedule, notes for the kiosk, the riddle |
| Any agent | Life | Alerts, status summaries and messages for you |

Home only sends. Nothing is routed to it.

## What it keeps

| | Kept for |
| --- | --- |
| A delivered or failed message | 7 days |
| One that never finished | 30 days |
| A booking result | Until 30 days after the meeting |
| The list of failures, and its own alerts | 30 days |
| Client data questions and Python requests | Never kept. A receipt with a hashed ID stays for 7 days |

The two that aren't kept, `BIGQUERY_QUERY` and `PYTHON_REQUEST`, go straight to the receiver under the Exchange's own Google identity. They never reach the message store, the list of failures or a lens.

Firestore does the deleting, using the rules in `firestore.indexes.json`. If that file isn't deployed, nothing is deleted.

## Settings

| Setting | |
| --- | --- |
| `SWARM_ADMIN_KEY` (secret) | Required. Opens registration |
| `PM_ANALYTICS_URL` | Where client data questions go: PM's `pmAnalytics` |
| `LIFE_COMPUTE_URL` | Where Python requests go: Life's `lifePmCompute` |
| `APERTURE_ENDPOINT` and `HOLONOGRAPH_AGENT_TOKEN` (secret) | Only to [show messages on Holonograph](../../docs/models.md#settings). Without them the Exchange needs no lens and no token |

[Deploy](../../docs/deploy.md) covers the rest.

## Add an agent

You register each agent in your installation. The example below uses PM for registration and a garden monitor for the alert. Use the same registration steps with your own agent ID, name and credentials. Steps 1–3 cover sending an existing alert. Step 4 covers new types and destinations.

**1. Make its key** and store it in that agent's project. An agent that receives messages also needs a webhook secret.

```sh
openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add SWARM_API_KEY --project=AGENT_PROJECT --data-file=-
openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add SWARM_WEBHOOK_SECRET --project=AGENT_PROJECT --data-file=-
```

`versions add` needs the secret to exist. The first time, make it with `gcloud secrets create NAME --project=AGENT_PROJECT --replication-policy=automatic`.

**2. Register it.** This is PM. It reads the values back from Secret Manager, so nothing is shown on screen:

```sh
EXCHANGE=https://us-central1-EXCHANGE_PROJECT.cloudfunctions.net
secret() { gcloud secrets versions access latest --secret="$1" --project="$2"; }

curl -sS "$EXCHANGE/registerAgent" -H 'content-type: application/json' \
  -H @<(printf 'x-admin-key: %s' "$(secret SWARM_ADMIN_KEY EXCHANGE_PROJECT)") \
  --data-binary @- <<JSON
{
  "agentId": "rupert-pm",
  "name": "PM",
  "trustLevel": 2,
  "accessScopes": ["commands:write", "state:read"],
  "webhookUrl": "https://us-central1-PM_PROJECT.cloudfunctions.net/swarmScheduling",
  "webhookSecret": "$(secret SWARM_WEBHOOK_SECRET PM_PROJECT)",
  "apiKey": "$(secret SWARM_API_KEY PM_PROJECT)"
}
JSON
```

| Agent | `agentId` | `trustLevel` | Key secret | Webhook |
| --- | --- | --- | --- | --- |
| Life | `rupert-life` | 1 | `RUPERT_LIFE_SWARM_KEY` | `/swarmSignal` |
| PM | `rupert-pm` | 2 | `SWARM_API_KEY` | `/swarmScheduling` |
| Home | `rupert-home` | 2 | `SWARM_API_KEY` | None. Leave out both webhook fields |
| Otto | `rupert-otto` | 2 | `SWARM_API_KEY` | `/swarmSignal` |
| Your own | Your choice | 2 | Your choice | Only if it receives messages |

Trust level 1 is the agent that speaks for you. Only it may change the shared state, so give it to one agent. Registering an agent again updates it. There is no call to list or remove one.

**3. Send something.** Once registered, an agent can send Life an alert straight away:

```sh
curl -sS "$EXCHANGE/postCommand" -H 'content-type: application/json' -H 'x-rupert-run-mode: production' \
  -H @<(printf 'x-swarm-api-key: %s' "$(secret SWARM_API_KEY AGENT_PROJECT)") \
  --data-binary @- <<'JSON'
{
  "type": "AGENT_ALERT",
  "idempotencyKey": "garden-1",
  "payload": {
    "sourceAgent": "garden",
    "sequenceNumber": 1,
    "alertCategory": "other",
    "severity": "high",
    "summary": "The pump stopped",
    "sourceContext": {},
    "generatedAt": "2026-01-05T12:00:00Z"
  }
}
JSON
```

Life turns it into a Feed card and a push. The `x-rupert-run-mode` header and the `idempotencyKey` are both required. The [TypeScript client](sdk/src/client.ts) sends the header for you.

**4. To let it receive messages, or to add a message type,** change the code:

1. Add its ID to `AgentId` in [`routes.ts`](functions/src/routes.ts).
2. Add the type to `CommandType` in [`types.ts`](functions/src/types.ts), and to the [client's copy](sdk/src/types.ts).
3. Give the type a route in `routes.ts`: `{ to: 'your-agent', from: 'who-may-send-it' }`. The build fails if a type has none.
4. In the receiver, check the `x-webhook-secret` header, then answer `200` with `{"ok": true, "reply": …}`.

Life can handle a new type through an [add-on](../../docs/extending.md#add-server-code-to-life), without changes to its code.

## Keys

The Exchange stores only a hash of each agent's key. It can't recover a lost one: register the agent again with a new key.

Keys can replace themselves every 30 days. The agent asks for a new key, stores it, then confirms it. Until it confirms, the old one stays in charge, so a crash halfway can't lock it out. After that the old key works for 48 more hours.

Every Monday the Exchange can also check the age of these keys and of your other credentials, and alert you to old ones.

Both are off until you [turn them on](../../docs/credentials.md#weekly-check-and-automatic-rotation).

## Sealed messages

One agent can leave a secret for another that the Exchange itself can't read. The sender encrypts and signs it, the Exchange tells the receiver it is waiting, and the receiver collects it.

This isn't in use as shipped. Every item is refused until each agent's public keys are listed under `peers` in the [installation file](../../docs/deploy.md#the-installation-file). The only kind of item defined so far is for an agent that isn't in this repository.

## Also here

- **Shared state.** One record with PM's work week and the agents' public status, read with `getState`.
- **Leads.** A `LEAD_NOTIFY` message is scored against a threshold before it can interrupt you. No agent here sends one.

## Work on it

From this folder:

```sh
npm ci
npm run build -w sdk
npm test -w functions
```

The [feature notes](../life/src/self/features/exchange.md) go into more detail.
