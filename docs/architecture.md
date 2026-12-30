# Architecture

Rupert is a swarm of agents you run in your own accounts. Each agent owns a job and the data it needs to do it. The Exchange lets agents ask one another for help without sharing database credentials.

Each agent has his own Google Cloud project, database, service account and keys. The diagram shows them all together. Every one is optional: [choose your agents](#choose-your-agents), and [register your own](../agents/exchange/README.md#add-an-agent).

```mermaid
flowchart LR
  you(["You"])
  house(["The house: tablets, a Raspberry Pi, Home Assistant"])
  subgraph lifeP["Life project"]
    life["Life"]
    lifeD[("Firestore and BigQuery")]
    py["Python worker"]
  end
  subgraph exP["Exchange project"]
    ex["Exchange"]
  end
  subgraph pmP["PM project"]
    pm["PM"]
    pmD[("Firestore and BigQuery")]
  end
  subgraph homeP["Home project"]
    home["Home"]
    homeD[("Firestore and BigQuery")]
  end
  garden["Your agent (example)"] -.->|"alert"| ex
  child(["A child"])
  subgraph ottoP["Otto project"]
    otto["Otto"]
    ottoD[("Firestore")]
  end
  you <-->|"web app, phone"| life
  you <-->|"dashboard, Google Chat"| pm
  house <--> home
  life <--> ex
  pm <--> ex
  home <--> ex
  otto <--> ex
  child <-->|"touchscreen"| otto
  otto <-->|"email"| you
  otto --- ottoD
  life --- lifeD
  life --> py
  pm --- pmD
  home --- homeD
```

Follow a request through the diagram. When you ask Life for a client trend, PM runs the query under his own permissions. The Exchange returns the rows to Life for the conversation. Life can hand the numbers to his network-isolated Python worker and turn the result into a chart. [See what each agent can access](#who-can-see-what).

The dotted line shows where another agent could join. A registered agent can use an existing route such as `AGENT_ALERT`. To receive a new kind of request, define the message, its destination and who may send it. [The Exchange walkthrough](../agents/exchange/README.md#add-an-agent) covers both paths.

Life, PM, Home and Otto also call a model. [Models](models.md) covers how.

## Choose your agents

Name the agents you want in the [installation file](deploy.md#the-installation-file). One is enough. Two or more that should talk also need the Exchange.

"No Exchange" is an empty address, and each agent reads it in one place. He then sends no reports, has no Exchange key to keep or replace, and raises no alarm about an agent that isn't there.

| | Alone, he still | He misses |
| --- | --- | --- |
| **Life** | Reads your signals, writes the morning card, researches, chats and pushes. He watches his own parts and jobs | Work from PM, client data, and Otto's schedule. Chat doesn't offer them |
| **PM** | Turns mail into tickets, drafts replies, books meetings and answers in Google Chat. He sends his own alerts there, broken jobs included | Life's writing guide, unless you put one in his skills bucket. Requests from Life, Python in his chat, and a health page. If he stops altogether, nobody tells you |
| **Home** | Plans the shop, keeps prices and weather, and serves the tablets | Anyone to tell you that a job broke. Look in his logs |
| **Otto** | Runs the kiosk, the games, the lights and email with the parents | Life, who changes the schedule from chat and the calendar, and tells you when a job breaks. Until there is one, change the schedule through his [admin functions](../agents/otto/README.md#without-life) |

- **With an Exchange, Life is the one who reaches you.** Agents' alerts, and the Exchange's own, go to him. If you leave him out, nobody gets them. PM without Life is better off without an Exchange too: then he tells you himself.
- **An agent counts once he has reported in.** Until then, Life says on Swarm health that he isn't part of the swarm, and raises no alarm about him.
- **Add one later** by naming him in the same file, preparing the packages again, and deploying him and any agent whose settings changed.

## A swarm in production

[Explore the author’s installation](https://briankerrigan.us/rupert-swarm-architecture/) on a larger screen. Toggle the layers to see how agents, services and devices work together. The map includes private extensions. The diagram above shows the components you can start with here.

## Life

Life collects readings, turns them into signals, and decides what is worth telling you.

```mermaid
flowchart LR
  ring["Ultrahuman ring"] --> raw
  phone["Phone app: steps, heart rate, location, scale, printer"] --> raw
  sky["Space weather and weather"] --> raw
  git["GitHub commits"] --> raw
  usage["Claude plan usage"] --> raw
  cal["Google Calendar"] --> raw
  raw[("Raw readings")] --> sig[("Signals")]
  sig --> mon["Monitors, every 2 minutes"]
  mon --> queue["Queue"]
  queue --> model["Model"]
  model --> feed["Feed cards and pushes"]
  sig -->|"nightly"| bq[("Personal warehouse, BigQuery")]
  sig --> chat["Chat"]
  bq --> chat
  chat --> work["Python worker, no network"]
  sig --> miner["Insight miner"]
  trigger["What says you are up: sleep, steps, a set time or your own"] --> miner
  miner -->|"investigate selected leads"| work
  miner --> writer["Brief writer"] --> feed
  sig --> research["Research programs"]
  research -->|"findings that meet alert criteria"| queue
```

- Everything reads the signal, never the raw reading, so the morning card, chat and dashboard quote the same number.
- Monitors apply your thresholds in code. When a change reaches the brain queue, the model can recommend a push, a brief item or a log entry. Life applies his delivery rules before he interrupts you. [Follow the decision in the dispatcher](../agents/life/src/brain/dispatcher.ts).
- A card can appear in the Feed without a push to the phone.
- The [morning brief](../agents/life/README.md#inside-a-morning-brief) looks for changes against your own history. Code ranks the leads before the model spends tokens investigating them. [Research programs](../agents/life/README.md#follow-a-question-over-time) revisit a standing hypothesis as new readings arrive.
- The warehouse is optional. It holds each day's signals and your location stops, for questions that go back months.
- The [Python worker](../agents/life/sandbox) runs calculations for chat, the morning card and reviewed analyses. It holds no keys and can't reach the network. Life fetches the data and passes it in.

## PM

PM follows requests from the inbox to ClickUp and back to the client. The included setup connects one mailbox and one ClickUp account.

```mermaid
flowchart LR
  life["Life"] -->|publishes| skills[("Professional writing guide")]
  skills -->|read| pm
  life -->|VOICE_UPDATED| exchange["Exchange"] --> pm
  gmail["Gmail"] --> pm
  sms["Forwarded texts"] --> pm
  wispr["Wispr Flow recordings"] --> pm
  upload["Uploaded transcripts"] --> pm
  pm["PM"] <--> click["ClickUp"]
  pm <--> gcal["Google Calendar"]
  pm -->|"drafts"| gmail
  pm -->|"meeting links"| meet["Zoom or Google Meet"]
  pm <--> gchat["Google Chat"]
  pm --- fs[("Firestore")]
  pm -->|"your edits to drafts"| train[("BigQuery: training pairs")]
  pm -->|"read-only account"| client[("BigQuery: client data")]
  client -->|"rows, for one answer"| pm
  pm --> exchange --> life
```

- Life publishes the [professional voice guide](../agents/pm/README.md#how-pm-writes-like-you) and tells PM to reload it through the Exchange. PM combines that guide with relevant examples from the brand’s sent replies.
- Replies stay as Gmail drafts unless you turn on automatic sending.
- Client data is read with a separate read-only account, within a policy you write. PM doesn't use it himself: Life asks, and PM returns the rows.

## Home

```mermaid
flowchart LR
  orders["Imported grocery orders"] --> home
  store["One store's public prices"] --> home
  weather["OpenWeather"] --> home
  cart["Cart task you supply"] <--> home
  home["Home"] -->|"every morning"| bq[("BigQuery: purchases")]
  bq --> needs["Weekly needs, Python"]
  needs --> plan["Model reviews the plan"]
  plan --> home
  pi["Raspberry Pi in the house"] -->|"asks, and sends taps"| home
  pi <--> tablets["Tablets"]
  pi <--> ha["Home Assistant: lights, TVs, doorbell"]
```

- **The house side is in [`surfaces`](../surfaces/README.md).** Home has no screen of his own, and works without this side.
  - **Tablets** show the plan, the list, the weather and the room's controls. A tablet talks only to the Pi.
  - **The Raspberry Pi** runs one small gateway for each room. It fetches Home's data, passes on what people tap, and decides what each tablet may do.
  - **Home Assistant** runs on the Pi and is the only part that talks to devices. Home never controls a device, and Home Assistant never sees the shopping.
- The Pi initiates requests to Home. The [recipe service](../surfaces/recipes/README.md) keeps the household’s own cookbook on the Pi. Home can [replay the shopping plan](../agents/home/README.md#how-good-were-the-predictions) against past orders in BigQuery.
- Home estimates quantities from purchase history and stock. The model can suggest additions while the original quantities and prices stay intact. [Home checks cart updates](../agents/home/README.md#the-house-endpoint) and leaves checkout to you.

## Otto

Otto is for a child. The screen is a web page on a small computer in their room.

```mermaid
flowchart LR
  page["The kiosk's page"] -->|"taps"| fns["Otto's functions"]
  db[("Firestore")] -->|"what to show"| page
  fns --> db
  life["Life, through the Exchange"] -->|"schedule changes"| fns
  fns <-->|"email"| parents["The parents"]
  fns --> lights["Room lights, GE Cync"]
  fns -->|"a riddle guess, a picture for a theme"| model["Model"]
```

- The page only reads the database. Every change goes through a function, which checks that the caller is the one kiosk signed in with a parent's setup code.
- The page and the server work out the day with the same code, so a tap rearranges it at once.
- Parents change the schedule through Life. Life is the only agent Otto takes orders from.
- The alarm still rings if the network drops: the page keeps its plan and its music.
- [Otto’s games](../agents/otto/README.md#three-ways-to-play) use different parts of the system. Riddles can use a model verdict with fixed feedback, Two Truths and a Lie uses a hand-written collection, and Circuit Lab drives the room lights.

## The Exchange

The Exchange holds one table of message types. Each type has a fixed destination, and most have one allowed sender.

```mermaid
sequenceDiagram
  participant S as Sending agent
  participant E as Exchange
  participant R as Receiving agent
  S->>E: message, signed in with its own key
  E->>E: check the key, the type and the sender
  E->>R: deliver, with the receiver's webhook secret
  R-->>E: answer
  E-->>S: answer, in the same call
```

Most messages are kept for a week so that a repeat isn't delivered twice. Client data questions and Python requests are not kept: only a receipt that one happened. The [Exchange page](../agents/exchange/README.md) has the details.

## Who can see what

| | Personal and health data | Work mail, tickets, client data | Household data | The child's day |
| --- | --- | --- | --- | --- |
| Life | Owns it | Asks PM. Gets PM's status every 15 minutes | Gets Home's status. Asks Home about the groceries and recipes, and can't change them | Reads and changes the schedule. Never sees messages, notes or guesses |
| PM | No access | Owns it | No access | No access |
| Home | No access | No access | Owns it | No access |
| Otto | No access | No access | No access | Owns it |
| Exchange | Keeps messages about a week | Keeps messages about a week, but never client rows | Keeps messages about a week, grocery answers included | Keeps messages about a week, schedules included |

- **Life asking about client data.** The rows come back for that conversation only. Life doesn't save the question or the answer in chat history. A report you ask for from it is kept in a separate bucket and expires after seven days.
- **PM asking for Python.** Life runs only scripts you have approved for PM, and returns only the fields you allowed. None is approved as shipped.
- **PM's status message** can hold ticket summaries with links. If the attention scan is on, it also holds subjects, sender addresses and quoted lines from work mail.
- **Sign-in.** Life's app opens for one Google account. PM's dashboard opens for the accounts in his settings. Otto's opens for one kiosk. The Exchange's and Home's databases refuse every browser.

These rules depend on your Google Cloud permissions being as narrow as the code expects. [Deploy](deploy.md) lists what to check.

## What runs on which device

| Device | What runs on it | In this repository |
| --- | --- | --- |
| **Your phone** (Android) | [The phone app](../phone/README.md). It sends steps, heart rate, weight, location and the 3D printer's status to Life, shows pushes, and lets you talk to Rupert, in the car too | Yes. You build it with your own settings |
| **Wall tablets** (old Samsung tablets) | Linux in place of Android, and one program that draws the room's screen. No Android app | Yes. [The guide](../surfaces/docs/build/README.md) builds one, and says what has been tested |
| **Raspberry Pi** | The gateway for each room, and Home Assistant | Yes. [Part 4 of the guide](../surfaces/docs/build/4-pi.md). Nobody has followed it on a new Pi yet |
| **Samsung TVs** | A small helper app for Tizen, Samsung's own TV system, not Android. It opens a film or show at its title. The remote works without it | Yes. [The helper](../surfaces/tv/helper/README.md) |
| **The child's kiosk** (a Raspberry Pi and a touchscreen) | A browser that shows only Otto's page. It holds no key, only its own sign-in | Yes. [One script](../agents/otto/pi/README.md) sets it up |
| **Any browser** | Life's web app and PM's dashboard | Yes |

## What you need

| | Parts |
| --- | --- |
| **Required** | At least one agent, a Google Cloud project with Firebase for each one you choose, and a way to [reach a model](models.md) |
| **Required for agents to talk** | [The Exchange](../agents/exchange/README.md), in a project of its own |
| **Required for PM** | Gmail, Google Calendar and ClickUp |
| **Required for Home's plan** | BigQuery, and an import of past grocery orders |
| **Optional** | Every [other integration](integrations.md), the [house side](../surfaces/README.md), Life's warehouse, the Python worker, client data questions, a [lens](models.md), sealed messages, private [add-ons](extending.md) |
| **The morning brief** | Something that says you are up: a sleep tracker, your phone's steps, a set time or [a source of your own](../agents/life/README.md#choose-what-starts-the-brief). No device is required |
| **Cart automation** | Home provides the [cart endpoint](../agents/home/README.md#the-house-endpoint). Supply the task that interacts with Instacart |

The [staging script](deploy.md) packages the agents you name. Tests package and load each agent alone, Life with PM and the Exchange, and all of them. Deploy a custom agent separately and register it with the Exchange. If an agent is offline, the others continue their own work while requests to it go unanswered.

Some routes are ready for agents you can supply yourself. A route needs a registered receiver before it can deliver a message. See [how to connect one](../agents/exchange/README.md#add-an-agent).
