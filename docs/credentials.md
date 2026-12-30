# Credentials

What each key is for, which agent holds it, and how to replace it. No values are here, and none belongs in this repository.

- [Which keys you need](#which-keys-you-need)
- [Store a key](#store-a-key)
- [Replace a key](#replace-a-key)
- [Weekly check and automatic rotation](#weekly-check-and-automatic-rotation)

## Which keys you need

Each agent reads keys from Secret Manager in its own project. Store them under the names below. Firebase won't deploy a function whose secret doesn't exist, so a service you don't use still needs its secret, with any placeholder value. That feature then fails on its own while the rest runs.

The names are fixed by the code. The provider beside each is the one it works with today. [Integrations](integrations.md) says which others are possible.

### Always

| For | Names | Agent | Where it comes from |
| --- | --- | --- | --- |
| Model provider, called directly | `ANTHROPIC_API_KEY` | Life, PM, Home, Otto | Anthropic Console |
| Model provider, through a [lens](models.md) | `HOLONOGRAPH_AGENT_TOKEN`, a different one for each agent | Life, PM, Home, Otto | Your lens |
| Signing in to the Exchange, if you have one | `RUPERT_LIFE_SWARM_KEY` on Life, `SWARM_API_KEY` on the others | Life, PM, Home, Otto | You make it when you [register the agent](../agents/exchange/README.md#add-an-agent) |
| Proving a message came from the Exchange | `SWARM_WEBHOOK_SECRET` | Life, PM, Home, Otto | The same |
| Registering agents | `SWARM_ADMIN_KEY` | Exchange | You make it |

### By feature

| For | Provider | Names | Agent |
| --- | --- | --- | --- |
| Work mail, calendar and contacts | Google | `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`. [How to make them](google-cloud.md#google-sign-ins) | PM. Life uses the same mailbox to learn your writing voice |
| Personal calendar and mail | Google | `PERSONAL_GMAIL_CLIENT_ID`, `PERSONAL_GMAIL_CLIENT_SECRET`, `PERSONAL_GMAIL_REFRESH_TOKEN`. [How to make them](google-cloud.md#google-sign-ins) | Life |
| Task manager | ClickUp | `CLICKUP_API_TOKEN`, `CLICKUP_WEBHOOK_SECRET`, and one secret for each list, named in the PM profile, that holds the list's ID | PM |
| Video meetings | Zoom | `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, from a Server-to-Server app. Needed only if the profile names Zoom | PM |
| | Google Meet | None. It uses the work Google sign-in | PM |
| Meeting transcripts | Wispr Flow | `WISPR_TOKEN_KEY`, which you make with `openssl rand -base64 32`. It encrypts the sign-in that PM keeps after you connect on the dashboard | PM |
| Chat alerts | Google Chat | `GCHAT_WEBHOOK_URL`, the address of a webhook in your space | PM |
| Text messages | Any sender | `SMS_WEBHOOK_SECRET`, which you make and give to the sender | PM |
| AI-writing check | Pangram | `PANGRAM_API_KEY` | PM |
| Phone and health data | [The phone app](../phone/README.md) | `BRIDGE_APP_SECRET`, which you make and build into the app. It opens every phone endpoint, health and location included | Life |
| Sleep and recovery | Ultrahuman | `ULTRAHUMAN_API_KEY`. No ring? Store `none` and choose your phone in **Signals → Sleep Quality** | Life |
| Place names | Google Places | `GOOGLE_PLACES_API_KEY` | Life |
| Weather | OpenWeather | `OPENWEATHER_API_KEY`. On Life, store `none` to leave weather off | Life, Home |
| Weather's location | | `HOME_LOCATION`, JSON with `lat`, `lon` and `label`, and `timeZone` if it isn't Home's `HOME_TIMEZONE` | Home |
| Starting the cart task from a tablet | Claude | `CART_TASK_KEY`, the token of the task's API trigger. Needed only with `HOME_CART_TASK` set. [How to make it](../agents/home/README.md#from-the-kitchen-to-the-cart) | Home |
| The kiosk's mail to and from the parents | Gmail | `GMAIL_USER` and `GMAIL_APP_PASSWORD`, for a mailbox of Otto's own, and `OTTO_PARENTS`, JSON with each parent's address under their id, which is `dad` and `mom` unless [the settings](../agents/otto/README.md#parents) say otherwise, and `kid` (the child's own address, if there is one) | Otto |
| The room's lights | GE Cync | `CYNC_CREDENTIALS`, a sign-in and the one group of bulbs Otto may drive | Otto |
| | The house's own system, instead | A key the kiosk's computer makes for itself and keeps. The house has a copy. [How](../agents/otto/pi/README.md#lights-through-the-house) | The kiosk's computer |
| Otto's web addresses for administration | | `OTTO_ADMIN_KEY`, which you make. Life doesn't use it | Otto |
| 3D printer | Prusa | `PRUSA_REFRESH_TOKEN`. Life asks for it when it deploys, but nothing reads it. Use a placeholder | Life |
| Code activity | GitHub | One for each account, named in `githubAccounts` in Life's settings | Life |
| Publishing the contract to a lens | Your lens | `APERTURE_TOKEN`, its operator token | Life |
| Recording Exchange messages on a lens | Holonograph | `HOLONOGRAPH_AGENT_TOKEN`. Needed only with `APERTURE_ENDPOINT` set | Exchange |
| Sealed messages | | `SSE_IDENTITY`. Not used as shipped | Agents you add |
| Deploying from a build service | Google | `FIREBASE_SERVICE_ACCOUNT`, a key for a deploy account. Kept in the build service, not Secret Manager | Any |

On Life, the keys that chat and other general functions use must also be named in `secretNames` in its [settings](../agents/life/README.md#settings).

### In the phone app

These are in `phone/local.properties` on the computer that builds [the app](../phone/README.md#build-it), and inside the app it builds. Git ignores both. None is in Secret Manager, except that the first is a copy of Life's.

| For | Name | Where it comes from |
| --- | --- | --- |
| Calling Life | `BRIDGE_SECRET` | The same value as `BRIDGE_APP_SECRET` |
| Pushes | `FIREBASE_API_KEY` | `google-services.json` for the app, from Life's Firebase project. It names your project to Google and opens none of your data by itself |
| Rupert's voice in the car. Optional | `ELEVENLABS_API_KEY` | ElevenLabs. Give it a spending limit |
| 3D printer. Optional | `PRINTER_PASSWORD` | PrusaLink's password, from the printer's network settings |

## Store a key

This stores a value without showing it on screen or leaving it in your shell's history:

```sh
read -rs V && printf %s "$V" | gcloud secrets versions add NAME --project=PROJECT --data-file=-; unset V
```

The secret must exist first: `gcloud secrets create NAME --project=PROJECT --replication-policy=automatic`.

A function keeps the version it was deployed with. **After storing a new version, deploy that agent again.** The Exchange keys and the phone app's secret are the exceptions: the agents read those while running.

## Replace a key

In general: make the new one, store it, deploy, check that it works, then end the old one where it was made.

### By command

`agents/exchange/scripts/agent-keys.mjs` replaces the keys that are your own. Each command is safe to run again, and none deletes anything. It needs the [setup below](#weekly-check-and-automatic-rotation).

| Credential | Opens | Steps |
| --- | --- | --- |
| Each agent's Exchange key (`RUPERT_LIFE_SWARM_KEY`, `SWARM_API_KEY`) and `SWARM_WEBHOOK_SECRET` | Posting to the Exchange as that agent | Automatic, every 30 days. If one leaks: `rotate <agent>`, wait 15 minutes, `revoke-old <agent>` |
| `SWARM_ADMIN_KEY` | Registering or replacing any agent | `admin-rotate`, deploy the Exchange, `admin-finish` |
| `HOLONOGRAPH_AGENT_TOKEN`, one for each agent | Model calls and lens records as that agent | `lens-rotate <agent>`, deploy that agent, wait 15 minutes, `lens-finish <agent>`. Each one restarts the lens |
| `BRIDGE_APP_SECRET` | Life's phone endpoints | `bridge-rotate`, [build and install the app](../phone/README.md#install-it), deploy Life, wait two hours, `bridge-finish` |

The lens commands work with a lens on Cloud Run that you described under `keys.lens`. For any other lens, accept both tokens there, store the new one, deploy the agent, then remove the old one.

### By hand

| Credential | Steps |
| --- | --- |
| `ANTHROPIC_API_KEY` | Create a key in the Anthropic Console, store, deploy, then disable the old one |
| `APERTURE_TOKEN` | Replace it at the lens, store, deploy Life |
| `GMAIL_CLIENT_SECRET`, `PERSONAL_GMAIL_CLIENT_SECRET` | Add a second secret to the OAuth client in Google Cloud, store, deploy, then disable the first. Sign-ins keep working |
| `GMAIL_REFRESH_TOKEN`, `PERSONAL_GMAIL_REFRESH_TOKEN` | Remove the app from the Google account's permissions, sign in again through the OAuth client, store, deploy. That agent has no mail or calendar in between |
| `CLICKUP_API_TOKEN` | Regenerate it in ClickUp. The old one stops at once, so store and deploy straight after |
| `CLICKUP_WEBHOOK_SECRET` | Call PM's `registerClickUpWebhook`, which returns the new one. Store and deploy |
| `ZOOM_CLIENT_SECRET` | Regenerate it on the Server-to-Server app in Zoom, store, deploy |
| `GCHAT_WEBHOOK_URL` | Add a webhook in the Google Chat space, store its address, deploy, remove the old one |
| `SMS_WEBHOOK_SECRET` | Store a new value, deploy, then give it to whatever sends PM the texts |
| `PANGRAM_API_KEY` | Replace it at Pangram, store, deploy |
| `ULTRAHUMAN_API_KEY` | Replace it at Ultrahuman, store, deploy |
| `GOOGLE_PLACES_API_KEY` | Add a key with the same restrictions in Google Cloud, store, deploy, delete the old one |
| `OPENWEATHER_API_KEY` | Generate a key at OpenWeather, store, deploy, delete the old one. A new key can take two hours to work |
| `GMAIL_APP_PASSWORD` | Make a new app password on Otto's Google account, store, deploy, then remove the old one there |
| `OTTO_PARENTS`, `GMAIL_USER` | Addresses, not keys. Store a new value and deploy when one changes |
| `OTTO_ADMIN_KEY` | Store a new value, deploy |
| `CYNC_CREDENTIALS` | Sign in to Cync again and store the result, then deploy |
| `PRUSA_REFRESH_TOKEN` | Nothing to replace while it is a placeholder |
| The phone app's `FIREBASE_API_KEY`, `ELEVENLABS_API_KEY` and `PRINTER_PASSWORD` | Make a new one where it came from, put it in `phone/local.properties`, build and install the app, then end the old one |
| `FIREBASE_SERVICE_ACCOUNT` | Add a key to the deploy account, use it for a deploy, delete the old one |

### Only after a leak

- **`WISPR_TOKEN_KEY`**: after replacing it, connect Wispr Flow again.
- **`SSE_IDENTITY`**: replacing one means a new public key in every agent. Sealed messages to and from that agent stop until all of them are deployed.

## Weekly check and automatic rotation

Both are off until you do the setup below. They need the Exchange, and the alerts need Life. Then, every Monday, the Exchange alerts you through Life about:

- an agent's Exchange key over 45 days old, or a rotation that never finished
- any other listed credential past its limit: 90 days for those replaced by command, a year for those replaced by hand
- a secret in one of the listed projects that isn't on your list, or one you marked retired that is enabled again

It reads names and dates, never a value. It can't see keys kept outside Secret Manager, except the deploy accounts you name.

### Set it up

1. **List your credentials.** Copy [credentials.example.json](../agents/exchange/credentials.example.json) to a private file, change the projects to yours, and list every secret in each. [credentials.json](../agents/exchange/functions/src/credentials.json) explains the kinds. `deployer` is the service account that deploys that project. Leave it out if there is none. In a project that holds other things too, add `only` so that just the secrets named are read.
2. **Name that file** under `credentials` in the [installation file](deploy.md#the-installation-file), and add the settings below that apply.
3. **Deploy** the agents you have and the Exchange, and register the agents.
4. **Turn it on** for each agent you have:

```sh
cd agents/exchange
export RUPERT_INSTALLATION=/private/installation.json
node scripts/agent-keys.mjs schedule rupert-life
node scripts/agent-keys.mjs schedule rupert-pm
node scripts/agent-keys.mjs schedule rupert-home
node scripts/agent-keys.mjs schedule rupert-otto
node scripts/agent-keys.mjs watch
node scripts/agent-keys.mjs status
```

`schedule` lets the agent add, read and disable versions of its own Exchange secrets, sets a 30-day schedule, and rotates the key straight away. The old key keeps working for 48 hours. `status` should end with every line starting `ok`.

After adding a project to the list, run `watch` again, then prepare and deploy the Exchange so it has the new list.

| Setting in the installation file | Holds |
| --- | --- |
| `agents.<name>.gcloud` | The gcloud configuration signed in to that project. Leave it out to use the active one. The Exchange's must be able to read secret names and dates in every project |
| `agents.<name>.deploy` | The command you use to deploy that agent. The script shows it when a deploy is the next step |
| `keys.agents` | Agents of your own, by agent ID: `project`, `account`, `gcloud`, `deploy`, `key` (the secret's name), `webhook` (true if it has one), and `timer` if a Cloud Scheduler job rotates its key |
| `keys.lens` | A lens on Cloud Run that reads its agents' tokens from a secret: `project`, `service`, `url`, `identities` (that secret's name), and `gcloud` |
| `keys.bridge.properties` | The full path of your `phone/local.properties`, which has the phone app's `BRIDGE_SECRET` line |

Without `keys.lens` or `keys.bridge`, those commands refuse and `status` leaves those credentials out. The weekly check still watches them. An entry under `keys.agents` with no `account` is taken to run as its project's default compute account.
