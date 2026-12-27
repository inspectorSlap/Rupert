# PM

A client writes, “Could you fix the figures before Friday? Let’s go over them tomorrow.” That’s one email, a piece of work, a meeting and a promise to keep. PM follows all four. You can ask where things stand in Google Chat or on the PM dashboard.

## From the first request to the last reply

PM reads the thread, identifies the client and decides whether to open a ClickUp ticket or update one that already exists. He can draft an acknowledgement in Gmail while the work is underway. When the ticket closes, it can draft the follow-up that tells the client what changed. The default setup leaves you in charge of sending.

![PM's Pipeline page. Each request runs from the client's email to a ticket, a receipt, progress and completion, with what became of every draft.](pictures/pipeline.webp)

*The Pipeline page, with invented clients.*

What if you answered the email yourself and promised a fix without making a ticket? Turn on **Attention**: it is off until you set `attentionScanEnabled` to `true` in Firestore, in `settings/appConfig`. His [follow-through check](functions/src/attention/detectors/followthrough.ts) looks for requests or commitments in the conversation that have slipped past the task list. Review the finding, dismiss it or promote it. The [importance check](functions/src/attention/detectors/importance.ts) also looks for mail and upcoming meetings worth a closer look.

## How PM writes like you

**Life holds your writing voice.** He keeps [personal and professional profiles](../life/README.md#your-writing-voice) separate. PM reads the published professional guide from the skills bucket. The guide describes how you open and close an email, how you phrase a request and how your tone changes when you have to push back or deliver bad news.

For each [client draft](functions/src/gmail/drafts.ts), PM combines several kinds of evidence.

- **What happened?** The current ticket status shapes what PM can say. A receipt, an update on work underway and a completed fix call for different replies.
- **Who’s reading?** PM can draw on the recipient’s profile, your professional background and the writing guide. A familiar client and a new contact can get different explanations of the same change.
- **How have you handled this before?** PM [retrieves up to three examples](functions/src/hil/retriever.ts) for that brand when available. When you edit a draft and send it, [PM compares the two versions](functions/src/gmail/draft-outcome.ts). What you actually sent can inform a future reply. The **Pipeline** page shows how often you use or revise drafts.

When you republish the [guide in Life](../life/src/voices/publisher.ts), Life sends `VOICE_UPDATED` through the Exchange. PM [clears the cached copy](functions/src/swarm/se-commands.ts) so the next read loads the new version from storage. The Exchange message carries the guide ID, file path, kind and update time. PM reads the Markdown from storage.

To connect the profiles, point PM’s `deployment.skillsBucket` at Life’s `skillsBucket` and give PM read access to the published professional files. Match Life’s `professionalVoiceId` to PM’s `operator.slug` followed by `_professional`. For example, `robin` reads `voices/robin_professional.md`. The two sample profiles use different names. If the [reader](functions/src/skills/voice-reader.ts) can’t load the guide, PM uses his default writing instructions.

## From a conversation to a calendar and a task list

PM finds free times, can place [tentative holds](functions/src/calendar/holds.ts) while people decide and books the agreed slot with Zoom or Google Meet. His [conflict monitor](functions/src/proactive/modules/calendar-conflicts.ts) can flag overlapping meetings in Google Chat and release superseded holds. The warnings are off until you set `proactiveEngineEnabled` to `true` in the same place.

Afterward, PM can find the Wispr Flow recording or work from a transcript you upload. Review the proposed tickets before sending them to ClickUp. The [duplicate check](functions/src/transcript/duplicate-guard.ts) compares titles with open tasks in the destination list, including differences in case and spacing.

## Ask about work from Life

On the way home, ask Life how the client’s numbers changed. [PM runs the query](#client-data-questions) under his own BigQuery permissions and sends the rows through the Exchange for that answer. Life can use Python to turn them into a chart. See the [Exchange routes](../exchange/functions/src/routes.ts) for who can send each request.

[Architecture](../../docs/architecture.md#pm) shows the connections. [Integrations](../../docs/integrations.md#work-pm) lists the services for the included single-mailbox setup.

## Settings

PM needs a profile, five Google Chat values and his [keys](../../docs/credentials.md).

**The profile.** Copy [`functions/pm-profile.example.json`](functions/pm-profile.example.json) to a private file and fill it in.

| Section | Holds |
| --- | --- |
| `operator` | Your name, pronouns, mailbox, and the addresses allowed to sign in |
| `organization` | Its name, domain, and the descriptions used in prompts |
| `deployment` | The project, function addresses, Exchange, [lens](../../docs/models.md) and web app settings |
| `clients` | Brands, ClickUp lists, known senders, and a test client |
| `clickup`, `mail`, `sms` | Workspaces, lists and routing |
| `meetings` | Which service supplies meeting links |
| `schedule` | Your time zone, and your working days and hours until you change them on the dashboard |
| `appConfig` | Starting values for settings you later change on the dashboard |
| `prompts`, `examples` | Wording about your clients |

PM won't start without a valid operator address. Some of the profile can be seen on the dashboard before anyone signs in: your name, brand labels and example contacts.

**Google Chat.** [`functions/env.example`](functions/env.example) lists the five `GCHAT_` values. They tell PM which app, person and spaces to trust. Blank values refuse everyone. They go under `agents.pm.env` in the [installation file](../../docs/deploy.md#the-installation-file).

**The mailbox and ClickUp.** Copy [`env.example`](env.example) to `agents/pm/.env`, fill in what you have, then from `functions` run `npm run setup:oauth` to connect Google and `npm run setup:clickup` to find your list IDs. Git ignores that file, and nothing deploys it.

### Time zone and working days

- **`schedule.timezone`** is a name such as `Europe/Berlin`. PM reads, shows, searches and books in this one zone, runs his scheduled jobs in it, and follows its clock changes. Without it he uses `America/New_York`. He won't start with a name he doesn't know. Set it to the same zone as your Google Calendar: PM doesn't read the calendar's own setting. To change it, edit the profile and deploy.
- **`schedule.workingDays`** is a list such as `["sun", "mon", "tue", "wed", "thu"]`. Without it, Monday to Friday. PM offers no meetings on other days, holds automatic replies until the next working day, and leaves other days out when he judges how busy you are. Once PM is running, change them on the dashboard under Configure, Scheduling, beside your preference for each day.

### Ticket statuses

Every ClickUp list can name its statuses differently, and some lists have no staging step. Under Configure, Ticket statuses, PM shows the real statuses of each list you set up. Say what each one means, tick when the client should get a reply, and save:

| Meaning | What PM does with it |
| --- | --- |
| Waiting, Being worked on | Open work. A new email about it goes on the same ticket. A reply says it is logged, or under way |
| Your team is checking it | Open work. A reply mustn't say anything is finished |
| Ready for the client to check | Open work. A reply may say it is done, but not that it is live |
| Live | Finished. A reply may say it is live |
| Closed | Finished with. PM moves a ticket here when you have answered the client yourself |

For a list that skips staging, give no status "Ready for the client to check" and tick only Live.

- **Until you save a list, PM goes by status names.** He drafts at the names in Draft Trigger Statuses, or at the brand's own in `appConfig.perBrandDraftTriggers`. The page starts from those, with a suggested meaning for each status. Nothing acts on a suggestion.
- **A status added in ClickUp later** is marked New. PM drafts no reply at it until you give it a meaning.
- **Each ticked meaning gets one reply** as the ticket moves forward: one when it is ready to check, another when it is live. Two statuses with the same meaning get one between them.
- **A ticket with the direct-release tag** gets its reply when it is live, on a list that drafts replies at all. Name the brands that use the tag in `clickup.directReleaseBrands`, and the page shows it on their lists.
- Saving a list drafts nothing for tickets that had already closed.

### Meeting links

Set `meetings.provider` to `zoom` or `google-meet`. PM won't start with any other name.

- **Zoom** needs its three secrets.
- **Google Meet** needs none. PM adds the link to the calendar event. Your calendar must allow Google Meet, and your Google account decides which guests can join without asking.

A booking finishes with the service it started with. When you switch, list the old one in `meetings.finishing`, such as `["zoom"]`, until its open bookings are done. The saved personal room link is plain text, so change it on its own.

## Deploy

Use [Deploy](../../docs/deploy.md) for all the agents. To deploy only PM from this checkout instead, save the profile as `functions/pm-profile.private.json` and the values as `functions/.env.<project id>`, choose the project in an untracked `.firebaserc`, and run `npm run deploy` from `functions`. It stops if the settings don't match, and waits for a database index before going on.

### First steps after deploying

PM ignores new mail until he has been told to watch the mailbox. Sign in to his dashboard, open the browser's console, and copy your sign-in token:

```js
copy(await firebase.auth().currentUser.getIdToken())
```

It lasts an hour. Then paste it at the prompt here:

```sh
PM=https://us-central1-your-pm-project.cloudfunctions.net
read -rs TOKEN
call() { curl -sS -X POST "$PM/$1" -H @<(printf 'authorization: Bearer %s' "$TOKEN") -H 'content-type: application/json' -d "$2"; }

call seedConfig '{}'
call seedSenders '{}'
call setupWatch '{}'
call setupBigQuery '{}'
call registerClickUpWebhook '{"teamId":"your-clickup-workspace-id"}'
```

- Gmail reports new mail through a Pub/Sub topic called `rupert-gmail-notifications`. Create it and [let Gmail publish to it](https://developers.google.com/workspace/gmail/api/guides/push) before `setupWatch`.
- The last call prints a secret. Save it as `CLICKUP_WEBHOOK_SECRET` and deploy again. Until then PM refuses every ClickUp event. Call it once for each workspace.
- To use meeting recordings, connect Wispr Flow on the dashboard under Configure, Meetings.

## Client data questions

Life can ask PM about data in BigQuery. PM checks the query against your policy, runs it as a separate read-only account, and returns the rows. PM doesn't store or log them, and no model sees them on PM's side.

This is off until both are set:

- `PM_EXCHANGE_INVOKER`: the Exchange's service account, the only one allowed to ask.
- `PM_QUERY_POLICY`: the limits. The [staging script](../../docs/deploy.md) fills this in from `policy`.

```json
{"reader": "pm-reports@my-project.iam.gserviceaccount.com", "project": "my-project", "tables": ["my-project.sales.orders"]}
```

| `tables` | Allows |
| --- | --- |
| `["my-project.sales.orders"]` | Exact tables |
| `["my-project.analytics_123.events_*"]` | Every table whose name starts with `events_`, including ones added later |
| `["my-project.analytics_123.*"]` | A whole dataset |
| `"all"` | Whatever the reader account can read |

- **The reader account is the real limit.** Give it read-only access to client data and nothing else. PM's own account must be allowed to act as it.
- A list can mix the first three forms. An empty one refuses everything. Anything but exact tables also needs permission to list tables, which BigQuery Data Viewer includes.
- With a list, a question is one `SELECT`. `INFORMATION_SCHEMA`, external queries, ML functions and saved functions are refused, because they can reach past the list.
- With `"all"`, multi-step queries run too. Only the account's read-only access stops one from changing data. It finds datasets in the policy's project and wherever the reader has a role on the project. Name a dataset yourself if the reader was given only that.
- `maximumBytesBilled` caps what one question may scan. `location` fixes the BigQuery region. A query can run for 280 seconds.

Life needs his own switch on as well. See [Life](../life/README.md#reports-that-use-client-data).

## Good to know

- PM's status goes to Life every 15 minutes. [Architecture](../../docs/architecture.md#who-can-see-what) says what is in it.
- PM's health isn't on his own dashboard. Look in Life. His system alerts also go through Life, so if the Exchange is down they are only logged.
- **Without an Exchange** he [works alone](../../docs/architecture.md#choose-your-agents). His system alerts go to the Google Chat space where you talk to him, or to `GCHAT_WEBHOOK_URL` if he can't post there, and he also tells you about broken jobs. Say something to him in that space first, so he knows it. Call `pmHealthNow` to see his health.
- Phone texts need something on your phone that forwards them, signed with `SMS_WEBHOOK_SECRET`.
- PM can ask Life to run a Python script, but only one [you have approved](../life/README.md#let-pm-run-a-script). The tool shows up in PM's chat once `PM_PYTHON_EXCHANGE_URL` is set, even when no script is approved, and then every request is refused.
- For spoken conversations, use [Life on the phone](../../phone/README.md). PM’s own speech adapters are placeholders. His writing voice works independently.

### Connect it to existing data

If you point PM at a database that already has PM records, keep the `operator.slug`, `clients.testBrand.slug` and `clickup.directReleaseTag` values those records use. Changing the profile doesn't change stored records.

## Work on it

From `agents/pm/functions`:

```sh
npm ci
npm run verify
npm run build
```

The build uses code shared by the whole repository, so keep this folder inside it. [Testing](../../docs/testing.md#more-for-one-agent) lists the checks that need an emulator. The [feature notes](../life/src/self/features/pm.md) say what each part does and doesn't do.
