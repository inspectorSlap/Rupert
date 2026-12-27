# Life

Life is the part of the swarm you call Rupert. Ask “On days I walk farther, do I sleep better that night or the next?” Life can [compare daily steps with sleep and recovery over the following three nights](src/analysis/library/load-recovery-lag-v1.py) in Python. Or let Rupert bring the question to you when he spots something unusual.

## Inside a morning brief

Imagine your heart rate variability (HRV) dropped overnight. Is that unusual **for you**? Is it part of a trend? What else changed? Here’s how Life decides what’s worth a place in your morning card.

1. **Establish your baseline.** Life gathers the signals available for the day, including sleep, activity, weather, your calendar and workload from PM. His [Python library](src/analysis/library) checks personal baselines, sleep regularity, the lag between exertion and recovery, and 30- and 90-day trends.
2. **Find leads.** The [insight miner](src/miner/leads.ts) checks thresholds, records, near misses and trends in code. It can flag an unusual reading even when you haven’t crossed a fixed alarm threshold. The miner starts checking for personal records once it has 14 prior readings for a metric.
3. **Investigate anomalies.** The miner groups related leads by theme and gives the strongest ones first claim on your research budget. [Investigators](src/miner/investigate.ts) can work in parallel, pull a series of readings and run Python to test a possible explanation against your history.
4. **Write the brief.** The [writer](src/miner/writer.ts) puts the findings alongside the day ahead. Tap the card to ask a follow-up like “Chart the last six weeks and highlight my highest step counts.” If the writer fails, Life can still send a plain account of what the checks found.

**Choose where to spend tokens.** In **Signals → Rupert → Morning brief research**, set a daily budget for the investigators, or ask Rupert in chat. The [planner](src/miner/budget.ts) starts at $1 a day and accepts $0 to $20. Set it to $0 to keep the checks and the writer while skipping new model investigations. The planner estimates costs before starting work. Actual token costs can vary, and the writer and other model calls have separate costs.

## Choose what starts the brief

Your morning brief starts when Rupert knows you're up. Choose what tells him in **Signals → Wake Detection**:

| Choice | Good for | Needs |
| --- | --- | --- |
| **Sleep, then steps on the phone** | Not being woken by a trip to the kitchen at 3 AM. This is the default | A sleep tracker and [the phone app](../../phone/README.md) |
| **When a sleep has ended** | A phone that stays on the nightstand | A sleep tracker |
| **First steps of the day on the phone** | No sleep tracker | The phone app |
| **At a set time** | No devices at all | Nothing |

Each has its own limits on the same card, such as how long a sleep counts and what time to use.

**Where sleep comes from** is a separate choice, in **Signals → Sleep Quality**: an Ultrahuman ring, or your phone. The phone brings whatever Health Connect or Samsung Health holds, so a watch or another ring works if its app writes sleep there. Nightly HRV still comes only from the Ultrahuman ring.

Try the whole path with invented readings using **Wake up** in the [local run](../../docs/install.md#run-it-on-your-computer).

### Add your own

The first kitchen light, the end of a night shift, a pressure mat: anything that knows you're up can start the brief. Extend [`WakeSource`](src/signals/wake-sources/source.ts), answer one question, and bind it in a [server add-on](../../docs/extending.md#add-server-code-to-life):

```js
exports.install = ({ load }) => {
  const { WakeSource, bindWakeSource } = load('signals/wake-sources');
  class KitchenLight extends WakeSource {
    id = 'kitchen-light';
    name = 'The first kitchen light';
    uses = [];
    async look(day, now) {
      const on = await firstLightOn(day);   // yours
      if (!on) return { up: false, endedAt: null, reason: 'still dark' };
      return { up: true, endedAt: on, via: this.id, reason: 'the kitchen light is on', from: [], sources: [this.id] };
    }
  }
  bindWakeSource(new KitchenLight());
};
```

Life asks every 15 minutes and whenever your phone syncs. It makes sure there is one brief a day, whatever the source says. To choose yours, set `wakeSource` to its `id` in the Wake Detection script's `config` in Firestore. To list it on the Signals page too, add it to the page's choices with a [dashboard add-on](../../docs/extending.md#add-to-lifes-web-app).

## Follow a question over time

For a one-off question, ask Life to calculate or plot something in [Python](#python). Life fetches the requested signals and passes them straight to the worker. For a calculation you want repeated, add a reviewed analysis to the library. Run it from **Signals** or chat and see the results in briefs and summaries. Rupert can also propose the next analysis for you to review.

A [research program](src/research/programs.ts) keeps a question open as new observations arrive. The included example asks whether geomagnetic storms coincide with changes in overnight HRV. With sleep, HRV and space weather feeds connected, Life compares storm exposure with your readings. The model weighs evidence for and against each hypothesis and can leave the answer open. Follow the charts and nightly findings on **Research**, annotate a night in chat, and let a finding that meets your alert criteria enter the same queue as other signals. An association alone doesn’t establish a cause.

## Between briefs

Life watches signals throughout the day. A change can prompt a push, become a Feed card, wait for a brief or stay in the log. Life also composes weekly and monthly summaries. Ask about any of it on the web, on your phone or in the car.

**Teach him as you go.** Everything here is said in chat:

- “I was sick Tuesday and Wednesday.” Life [records the days](src/ingest/life-events.ts), and later findings take them into account.
- “Stop telling me about my step count.” The change goes into your profile, and you can ask to undo it. A lasting preference in your reply to a card is picked up too.
- “Can you book a table?” Before Rupert says what he can or can't do, he looks it up in his own [feature notes](src/self/features).

**He reads the school's mail.** With [Otto](../otto/README.md) in use, approve the school's senders and Life [reads their emails and flyers](src/otto/school-mail-interpret.ts). Dress-up days, things to bring, half days and days off appear on the child's screen, and you get a push saying what was added.

For [client reports](#reports-that-use-client-data), Life asks PM through the Exchange.

Each installation serves one person. [Architecture](../../docs/architecture.md#life) shows how the parts connect, and [Integrations](../../docs/integrations.md#health-and-phone-life) shows how to add your own readings.

## Your writing voice

How do you ask a client for something that’s overdue? How would you ask a friend? Life keeps [professional and personal writing profiles](src/voices/schema.ts) separately. Each can describe your sentence patterns, characteristic phrases, greetings, sign-offs and how you handle situations like declining a request.

On the **Voice** page, **Run Bootstrap** uses [sent work mail](src/voices/extractor.ts) to build your professional guide. It filters outgoing mail and selects a sample of up to 50 messages from a search of up to 1,000 sent messages. Review the guide, edit it and republish it as [Markdown in the skills bucket](src/voices/publisher.ts). Life can also store and republish an existing personal profile. Automatic extraction from personal mail still needs a separate mail connection in the public implementation.

[PM uses the professional guide](../pm/README.md#how-pm-writes-like-you) alongside examples of your actual replies. When you republish, Life tells PM through the Exchange to refresh his copy. The [setup example](../pm/README.md#how-pm-writes-like-you) shows how to match the two agents’ profile names.

## Settings

Life needs a settings file, a web settings file if you want his app, a few environment settings, and his [keys](../../docs/credentials.md).

**The settings file.** Copy [`src/profile/defaults.json`](src/profile/defaults.json) to a private file and fill it in. Keep every field: Life won't start if one is missing or wrong, and says which. Most can stay empty. Start with these:

| Field | Holds |
| --- | --- |
| `operatorEmail` | The one Google account that can sign in. Empty means nobody can |
| `operatorName`, `subjectPronoun`, `objectPronoun`, `possessivePronoun` | How he writes about you: `she`, `her`, `her`. As shipped it says `they`, `them`, `their` |
| `childName`, `childPossessive`, `childObject` | The same for the child |
| `chatInstructions` | What Rupert is told at the start of every chat. `{{operator}}`, `{{he says}}`, `{{him}}` and `{{his}}` turn into your name and your pronouns |
| `static.timezone` | Your time zone by name, such as `Europe/Berlin`. Days begin at midnight there, across clock changes. A file that still has `timeOffset` and `midnightUtcHours` loads, and Life ignores them |
| `timeZoneLabel` | What to call that zone in messages, such as `ET` or `UK time`. Leave `UTC` and Life uses the zone's own name |
| `homeLatitude`, `homeLongitude` | Your home. Life refuses phone readings that carry a location until these are set |
| `calendarOrigins`, `dashboardOrigin` | The addresses of your web app |
| `exchangeUrl` | The Exchange's base address. The staging script fills it in. Empty means Life [works alone](../../docs/architecture.md#choose-your-agents) |
| `secretNames` | The secrets that chat, the morning card and other general functions may read. Add the names for what you use: `PERSONAL_GMAIL_*` for the calendar, `GMAIL_*` for your writing voice, `OPENWEATHER_API_KEY`, `GOOGLE_PLACES_API_KEY`, and any GitHub secrets. The staging script adds the model key |
| `skillsBucket`, `reportsBucket` | Storage for writing skills, and for reports you ask for |
| `warehouse` | The BigQuery project and dataset for long history. Empty means none |
| `githubAccounts` | GitHub users to follow, each with the name of its secret |

**The web settings.** Copy [`web.example.json`](web.example.json) and fill in your Firebase web settings, the address of PM's dashboard if you have PM (`pmUrl`; leave it out and the menu has no link), and the addresses of Life's `getSwarmState` and `requestDeviceSync` functions. Anyone who opens the site can read these before signing in, along with your email address, time zone and voice names. Put nothing private in them.

**Environment settings**, under `agents.life.env` in the [installation file](../../docs/deploy.md#the-installation-file):

| Setting | |
| --- | --- |
| `RUPERT_LIFE_MODEL` | `direct` or `lens`. See [Models](../../docs/models.md) |
| `APERTURE_ENDPOINT` | The lens address, if you use one |
| `GCHAT_WEBHOOK_URL` | Optional. A Google Chat webhook for cost alerts. Life reads it as a plain setting, not a secret. Without it those alerts are only logged |

The staging script fills in the addresses of the other agents, the Python worker and the reports bucket. After changing any setting, prepare and [deploy](../../docs/deploy.md) again.

## First steps after deploying

Create the starting records once. Each call uses the phone secret, `BRIDGE_APP_SECRET`:

```sh
LIFE=https://us-central1-your-life-project.cloudfunctions.net
read -rs SECRET
for f in seedSignals seedScripts seedTickConfigFn seedProfileData seedResearchProgram seedResearchProjectsFn; do
  curl -sS -X POST "$LIFE/$f" -H @<(printf 'authorization: Bearer %s' "$SECRET") -H 'content-type: application/json' -d '{}'
done
```

Then open the web app:

- **Set your limits** on the Signals page. The built-in monitors start with none, so they stay quiet until you do.
- **Set up [your writing voice](#your-writing-voice)**, then check that PM can read the professional guide.

Running `seedProfileData` again replaces matching fields in your profile with those in the settings file.

## The phone

[The phone app](../../phone/README.md) sends your readings, shows pushes and lets you talk to Rupert, in the car too. It is for Android, and you build it with your own settings. Its page says what it needs, how to install it and what leaves the phone.

It calls these functions with `Authorization: Bearer <BRIDGE_APP_SECRET>`. A client of your own can do the same:

| Function | Takes |
| --- | --- |
| `ingestHealth` | Steps by app, heart rate variability, sleep, resting heart rate and location. [Format](src/ingest/bridge.ts) |
| `backfillHealth` | Past days of heart rate variability and resting heart rate, once. [Format](src/ingest/backfill.ts) |
| `ingestBodyData` | Weight and body fat. [Format](src/ingest/body.ts) |
| `ingestPrusa` | Printer status and finished prints |
| `ingestAiUsage` | How much of your Claude plan is used. The phone app doesn't send this. [Format](src/ingest/ai-usage.ts) |
| `registerDevice` | The phone's Firebase push token. Life pushes to one phone |
| `completeSync` | Which sources worked, at the end of each sync. [Format](src/health/sync.ts) |
| `bridgeChat` | A chat message, with `surface` set to `bridge-app` or `android-auto`. Without it, Life assumes `bridge-app` |
| `getBrainInsights`, `getNotificationLog`, `getPendingBookingsWebhook` | Nothing. They return recent insights, pushes, and bookings waiting for you |
| `confirmBookingWebhook` | Your answer to a booking: `requestId`, and `action` as `confirm` or `abort` |

Life asks the phone for fresh readings with a push, then waits for `completeSync`. Without that report he waits out his limit and carries on.

When the ring is your sleep source, the phone's copy of a night is kept beside the ring's. When the phone is, the longest sleep that ended that day is the night. To add another source, see [`sleep-source.ts`](src/ingest/sleep-source.ts).

## Python

Life does his calculations in a separate [worker](sandbox) that has no network, no keys and is thrown away after one use. Life fetches the data and passes it in. Chat, the morning card and the reviewed analyses all use it. Without `SANDBOX_URL`, those calculations fail and the rest works.

Life logs the text of every program he runs, but not the data passed in. Don't put private values in program text.

A reviewed analysis is a Python file in [`src/analysis/library`](src/analysis/library), listed in [`library.ts`](src/analysis/library.ts). It runs before each morning card. Rupert can suggest a new one, but only code that ships with a release runs.

### Let PM run a script

PM can ask Life to run a script. Life refuses unless you approved that exact script for PM. None is approved as shipped.

Write an approval file and name it as `approvals` in the [installation file](../../docs/deploy.md#the-installation-file):

```json
{
  "script-id": {
    "sha256": "the SHA-256 of the exact source",
    "dataSources": {},
    "pm": { "inputs": ["items"], "fields": ["total"] }
  }
}
```

- `inputs` are the values PM must send, no more and no fewer. `fields` are the only results PM gets back.
- PM gets none of your personal data unless the script's own result contains it, so check what the script returns.
- Changing the script breaks the approval, by design.
- Each request runs once. If the answer is lost, PM has to ask again with a new request.

## Reports that use client data

When you ask Life about client data, he [asks PM](../pm/README.md#client-data-questions). This works only with `LIFE_PM_ANALYTICS=true`, which the staging script sets. Life doesn't save that conversation.

If you ask him for a report, it goes to its own bucket, and it and its link expire after seven days. Anyone with the link can open it until then. Name the bucket as `reportBucket` in the installation file. Life refuses to save there unless:

- public access prevention is enforced and uniform access is on
- versioning, soft delete and retention holds are off
- it isn't the ordinary reports bucket

Life deletes each report when it expires, through a Cloud Tasks queue. As a second safeguard, apply the seven-day rule in [`pm-lifecycle.json`](pm-lifecycle.json) to the bucket.

Ordinary reports go to `reportsBucket`. Their links also stop after about seven days, but the files stay.

## Good to know

- Life keeps your readings, cards and chat history until you delete them. He has no automatic clean-up.
- Life monitors the other agents. Use an external check to detect an outage of Life itself.
- Before Rupert says what he can or can't do, he looks it up in the [feature notes](src/self/features). They are also the most detailed description of Life for you.

### Connect it to existing data

If you point Life at a database that already has Life records, keep the household field name, question key, workspace labels, grounding key and confirmation source they use. Changing the settings file doesn't change stored records.

## Add to it

[Extending](../../docs/extending.md) covers chat tools, your own server code and pages in the web app. [Integrations](../../docs/integrations.md#add-a-reading-to-life) covers new readings.

## Work on it

From `agents/life`:

```sh
npm ci
npm run build
npm run lint
npm test
```

`npm run lint` keeps the parts separate: one way in for readings, one queue, one way to tell you something, one route to a model. [`eslint.config.mjs`](eslint.config.mjs) lists each rule and the files it lets through, with the reason. If your change is refused, use the route the message names. Add a file to a list only if it really is a new part of that route.

[Testing](../../docs/testing.md) lists the checks that need an emulator or Docker. When you change what a feature does, change its note in [`src/self/features`](src/self/features) too. The tests check that the files a note names exist, and that every chat tool is covered.
