# Integrations

You can give Rupert a new source of information, a new action or a new agent. For a reading to track over time, [add a feed to Life](#add-a-reading-to-life). For a service you want to call on demand, [add a chat tool](#give-rupert-a-new-tool-in-chat). For an independent service that decides when to speak up, [connect an agent](../agents/exchange/README.md#add-an-agent).

The tables below show the integrations included today. [Credentials](credentials.md) covers the keys for each.

- **Supported**: the code is complete and has automated tests. The tests use stand-ins, not the live service.
- **Partly**: something works, with the gap described.
- **Stub**: a file exists that only raises an error.
- **Not yet**: there is no code.

A **†** next to a provider marks a direct integration. Switching that provider means changing the code that calls it. For two examples built to take new providers, see [Life’s feeds and PM’s meeting services](#add-another-service).

## Work (PM)

| Slot | Provider | Status | What it gives you |
| --- | --- | --- | --- |
| Mail | Gmail † | Supported | Client mail becomes tickets, and replies wait as drafts |
| Calendar | Google Calendar † | Supported | Free times, bookings, holds and conflict warnings |
| Contacts | Google Contacts † | Supported | Finding people by name in chat |
| Task manager | ClickUp † | Supported | Tickets, status changes and comments. A finished ticket can draft the reply |
| Video meetings | Zoom | Supported | A meeting link on each booking |
| | Google Meet | Supported | The same, with no extra key |
| | Microsoft Teams, Webex | Not yet | PM won't start if you name one |
| Meeting transcripts | [Wispr Flow](https://wisprflow.ai) † | Supported | See below |
| | A file you upload or paste (`.md`, `.txt`, `.docx`) | Supported | Turning any transcript into tickets |
| | Zoom or Google Meet's own transcripts, Granola | Not yet | |
| Chat | Google Chat, and PM's dashboard | Supported | Talking to PM, and his alerts |
| | Slack, Teams | Not yet | |
| Text messages | A signed web request from any phone automation | Supported | A text from an approved sender can become a ticket |
| AI-writing check | Pangram † | Supported, optional | A score on how machine-written a draft reads |
| Client data | BigQuery † | Supported | Asking Life questions about client numbers |
| Similar replies | Vertex AI embeddings † | Supported | Drafts that learn from replies you sent before |
| Writing voice | [Life’s professional guide](../agents/pm/README.md#how-pm-writes-like-you) | Supported | Client drafts in your style, informed by previous replies |
| Speech | Deepgram, ElevenLabs | Stub | PM’s own audio adapters |

**Wispr Flow** is an app that records and transcribes your meetings. After a calendar meeting with other people ends, PM looks for its recording. If there is one, PM drafts the notes to the attendees and tells you whether the call held work. You decide whether to turn the transcript into tickets. It works for any meeting on your calendar that Wispr recorded, whichever video service you used. Connect it on PM's dashboard under Configure, Meetings.

## Health and phone (Life)

| Slot | Provider | Status | What it gives you |
| --- | --- | --- | --- |
| Sleep and recovery | Ultrahuman ring † | Supported | Sleep and heart rate variability |
| Sleep from another device | Your phone: whatever Health Connect or Samsung Health holds | Supported for sleep. Nightly heart rate variability still needs the ring | Sleep from a watch or another ring. [Choose it on the Signals page](../agents/life/README.md#choose-what-starts-the-brief) |
| Steps, heart rate, scale | Health Connect on Android, through [the phone app](../phone/README.md) † | Supported | Daily activity, and knowing when you are up |
| Location | The phone app | Supported. Android only | Stops, trips and whether you are home |
| Place names | Google Places † | Supported | Names for your stops |
| Weight from another source | Any client that posts Withings, Garmin, Health Connect or manual readings | Partly. Nothing fetches from Withings or Garmin | Weight and body fat trends |
| Samsung Health | Health Connect, or directly with [Samsung's library](../phone/README.md#samsung-health) | Partly. Its data arrives if the phone copies it into Health Connect. Reading it directly needs a library you get from Samsung, and Samsung's approval | Sleep and resting heart rate. A reader for its export file exists too, but nothing runs it |
| Apple Health, iPhone | | Not yet | |
| Pushes | Firebase Cloud Messaging, to the phone app † | Supported | Alerts on the phone |
| Car | Android Auto, through the phone app † | Supported | Alerts and chat with Rupert by voice |
| Rupert's voice in the car | ElevenLabs † | Supported. Without it he is silent there | Alerts, messages and answers read aloud |

The phone app's own tests cover its settings, two of its calls to Life and finding the printer. Reading the phone, location and the car have none. Any other client can stand in for it by calling the same [endpoints](../agents/life/README.md#the-phone).

## Everything else (Life)

| Slot | Provider | Status | What it gives you |
| --- | --- | --- | --- |
| Personal calendar | Google Calendar † | Supported | Your day in the morning card and chat. It only reads |
| Writing voice | Sent work mail in Gmail † | Supported | [Life maintains personal and professional profiles](../agents/life/README.md#your-writing-voice) and can extract the professional guide from sent mail |
| Weather | OpenWeather, with alerts from weather.gov in the US. Elsewhere, the alerts OpenWeather passes on | Supported. [Adapter](#add-a-reading-to-life) | Weather where you are |
| Space weather | NOAA: Kp, X-ray, solar wind, Bz | Supported. Adapter. No key | Readings for research questions, such as whether storms move your sleep |
| Code activity | GitHub commits | Supported. Adapter | How much you shipped, beside how you slept |
| 3D printer | Prusa with PrusaLink, read by [the phone app](../phone/README.md) on your home Wi-Fi † | Supported | Print status and finished prints |
| AI plan usage | Posted to Life by a script of yours | Partly. No script is included | How much of your Claude plan is left |
| News | Hacker News | Supported. No key | Reading and searching it in chat |
| Long history | BigQuery † | Supported, optional | Questions that go back months |

## Household (Home)

| Slot | Provider | Status | What it gives you |
| --- | --- | --- | --- |
| Weather | OpenWeather † | Supported | Weather on the house tablets |
| Past orders | An Instacart export, or any CSV with a date and an item name | Supported | The weekly plan. You import the file yourself |
| Cart | Instacart, through a Claude task you set up | Partly. The task isn't included | Changes on a tablet reach the cart. It never orders |
| Store prices | None yet | You write the reader. [Add a store](../agents/home/README.md#add-a-store), and get its written consent first if its terms ask for it | Today's prices and sales |
| Purchase history | BigQuery † | Supported | [Weekly needs and historical replays](../agents/home/README.md#how-good-were-the-predictions) |
| Tablets | Any client of Home's [endpoint](../agents/home/README.md#the-house-endpoint) | Supported, with the [tablets, Raspberry Pi and Home Assistant setup](../surfaces/README.md) in this repository | The plan, list and weather on a screen |

## A child's kiosk (Otto)

| Slot | Provider | Status | What it gives you |
| --- | --- | --- | --- |
| Messages to and from the parents | Gmail, with an app password on a mailbox of Otto's own † | Supported | The child writes on the kiosk, the parents answer by email |
| Video calls | Google Meet | Partly. Otto emails the parent a link. The kiosk can't join a call | Asking a parent to call |
| Room lights | GE Cync † | Supported. Uses an unpublished GE protocol | A sunrise before the alarm, colours, and puzzles that light the room |
| | The house's own system, for the Room page | Supported for two GE Cync bulbs. [How to connect it](../agents/otto/pi/README.md#lights-through-the-house) | The room's own scenes, saved by holding one, and the same colours as the other rooms |
| The schedule | Life: chat, his Otto page, tagged Google Calendar events, school email | Supported | Changing the child's day without touching the kiosk |
| A second character for a theme | Google's Custom Search | Ends on January 1, 2027, and Google takes no new customers | A picture of another character from the same series, beside a theme made from a photo |
| The screen | A Raspberry Pi and a touchscreen, or any browser | Supported on a Pi 5 | [Setting up the Pi](../agents/otto/pi/README.md) |

## Add another service

For a new feed or video meeting provider, follow one of the examples below. If you want to keep your service in its own project, it can also [join the swarm](../agents/exchange/README.md#add-an-agent).

### Add a reading to Life

A feed that Life polls is one class in [`agents/life/src/environment/adapters`](../agents/life/src/environment/adapters). It implements [`DataAdapter`](../agents/life/src/environment/adapters/base.ts):

| Field | Purpose |
| --- | --- |
| `id`, `name` | How the feed is stored and shown |
| `signal` | The signal it feeds, from the [signal registry](../agents/life/src/signals/registry.ts) |
| `pollIntervalMinutes` | How often to fetch. You can change it on the dashboard |
| `fetch()` | Get the raw data |
| `normalize(raw)` | Turn it into readings, each with a time, value, unit and label |

1. Copy the closest adapter. [`noaa-kp.ts`](../agents/life/src/environment/adapters/noaa-kp.ts) is a simple one with no key.
2. Add it to the list in [`registry.ts`](../agents/life/src/environment/adapters/registry.ts).
3. If no existing signal fits, add one to the signal registry.
4. If it needs a key, bind the secret to `pollEnvironment` in [`index.ts`](../agents/life/src/index.ts) and add it to [Credentials](credentials.md).
5. Add a test with a saved, invented response.

Keep missing data missing. A failed fetch should raise an error, not return 0.

### Add a video meeting service to PM

1. Add its name to `MEETING_SERVICES` in [`profile/settings.ts`](../agents/pm/functions/src/profile/settings.ts).
2. Add one entry to `SERVICES` in [`conference/services.ts`](../agents/pm/functions/src/conference/services.ts): its label, the secrets it needs, a health check, and `createLink`.
3. In `createLink`, call `beforeCreate()` just before the request that creates the meeting. It stops a meeting from being created twice.
4. Set `meetings.provider` in the PM profile and deploy.

### Give Rupert a new tool in chat

To let Rupert look something up or act on something when you ask, you don't need a feed. Add a [chat tool](extending.md#add-a-chat-tool).
