# Rupert.

Rupert is an open-source framework for building your own swarm of personal AI agents. He works even when you're not talking to him, monitoring what you connect, identifying meaningful changes, and reaching out when something needs your attention. You run him in your own accounts and decide each agent's scope, tools, and access.

I built Rupert to help keep up with client requests and ticket triage. I kept going because I enjoy pushing the limits of his capabilities. My [engineering log](https://briankerrigan.us/building-rupert/?utm_source=github.com&utm_medium=referral&utm_campaign=rupert-readme) chronicles that expansion and the unexpected research into agent observability that began just 33 minutes after the first commit.

[Try it](#try-it) · [What he has done](#what-mine-has-done) · [How it fits together](docs/architecture.md) · [Common questions](#common-questions) · [Build an agent](agents/exchange/README.md#add-an-agent)

## Try it

Run the whole swarm on your computer, with invented data. It's free, and needs no account and no key.

```sh
git clone https://github.com/inspectorSlap/Rupert.git
cd Rupert
npm run demo
```

You need Node 22, Java 21 and the [Firebase CLI](https://firebase.google.com/docs/cli). The demo tells you if one is missing, installs the rest and prints the address of a control page. Press **Wake up** there and Rupert sends the morning card. Send in a client's email, and watch it become a ticket and then a drafted reply. Ctrl+C stops it and deletes the data.

The agents, their database and the messages between them are real. The answers are scripted, because no model is connected. To hear from a real one, [use your own key](docs/install.md#real-answers).

## What mine has done

These aren't hypothetical. My own Rupert did each of these without being asked:

- **He connects the dots.** My weight and resting heart rate were up, my HRV was down and I kept waking at night. He saw that I'd eaten out three times that week, which I rarely do. My [morning brief](agents/life/README.md#inside-a-morning-brief) gave the likely reason along with the numbers. His briefs also say how sure he is and what would change his mind.
- **He thinks ahead.** In June I was at Legoland. Rupert saw a flood alert between me and home, knew the park closed soon, and worked out that I'd be driving into it. So he sent a push. I had given him the weather and my location. Putting them together with closing time was his own idea.
- **He sounds like me.** Life learned how I write from the work mail I've sent. When a client asks for something, PM starts from that voice, adjusts it for this client and this situation, and leaves the reply as a draft for me to send.

![Life's web app. The morning brief names four readings that moved together, rules out work, points to three late dinners, and says how sure he is and what would confirm it. Beside it, a question in chat and the answer.](docs/pictures/morning-brief.webp)

*Life, with an invented person, invented numbers and a card written for this picture in the style of the real ones.*

You can ask him things, too: “Chart my sleep against my late nights at work,” or “How did that client’s numbers change last month?” Life can use Python to do the math. Work accounts stay with PM, and each agent keeps its own data.

## Meet the swarm that comes with Rupert

These agents give you a working starting point. Every one is optional. Run one alone or several together, extend them, or [connect an agent of your own](agents/exchange/README.md#add-an-agent). [What each does without the others](docs/architecture.md#choose-your-agents)

| Agent | What it does for you |
| --- | --- |
| **Life** | Watches signals, investigates anomalies, runs research programs and turns findings into alerts, briefs and reports |
| **PM** | Turns mail and transcripts into tickets, spots missed commitments, books meetings and [drafts in your voice](agents/pm/README.md#how-pm-writes-like-you) |
| **Home** | Plans the weekly shop, [tests its predictions against past purchases](agents/home/README.md#how-good-were-the-predictions) and brings prices and weather to the kitchen |
| **Otto** | Adapts a child’s day as plans change. [Play a riddle, spot the lie or wire a circuit](agents/otto/README.md#three-ways-to-play) that lights the room |
| **Exchange** | Connects the swarm, once you have agents that should talk. It checks the sender and routes each message to the agent responsible for answering it |

<a href="https://briankerrigan.us/rupert-swarm-architecture/?utm_source=github.com&amp;utm_medium=referral&amp;utm_campaign=rupert-readme"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/pictures/swarm-dark.svg"><img src="docs/pictures/swarm-light.svg" alt="You reach each agent where it is: Life on your phone, in the car and on the web, PM in Gmail and Google Chat, Home on the house tablets, Otto on a kiosk. Each agent has their own data, and keys that can rotate themselves. They talk through the Exchange, which checks who is asking. An agent of your own joins the same way."></picture></a>

[Rupert Surfaces](surfaces/README.md) gives the swarm a place in your house. Send a recipe from your phone to a kitchen tablet, save a lighting scene from the wall or see who rang the doorbell. [Try a room on your computer](surfaces/docs/build/2-try-it.md).

Curious how far a swarm can grow? [Explore the interactive map of the author’s own Rupert](https://briankerrigan.us/rupert-swarm-architecture/?utm_source=github.com&utm_medium=referral&utm_campaign=rupert-readme) on a larger screen. It goes beyond what ships here, with [private extensions](docs/private-extensions.md). You can build your own. [Building Rupert](https://briankerrigan.us/building-rupert/?utm_source=github.com&utm_medium=referral&utm_campaign=rupert-readme) is the engineering log.

## What would you add?

Suppose you grow vegetables. A garden agent could watch the irrigation pump and tell Life when it stops. The [Exchange guide](agents/exchange/README.md#add-an-agent) shows how to send that first alert. Your garden agent keeps the sensor history. Life gets the alert and can reach you on your phone.

If you just want to ask “When did I last water the tomatoes?”, a [chat tool](docs/extending.md#add-a-chat-tool) can look it up on demand. For a reading Rupert should track over time, [add a signal source](docs/integrations.md#add-a-reading-to-life).

![Four screens: Life's Data page with health, weather, places and work, PM's pipeline of client requests, Otto's circuit puzzle with one ceiling light red and the other purple, and a photo of a tablet with light controls in a printed stand.](docs/pictures/around-the-house.webp)

*Life's Data page, PM's pipeline, a circuit that runs the ceiling lights, and a real tablet in its printed stand. The other three show invented data.*

## Documentation

| I want to | Read |
| --- | --- |
| See how the parts fit together | [Architecture](docs/architecture.md) |
| See what it connects to | [Integrations](docs/integrations.md) |
| Set up my own | [Install](docs/install.md), then [Deploy](docs/deploy.md) |
| Put it on my phone and in my car | [The phone app](phone/README.md) |
| Put a panel on the wall that controls a room | [Surfaces](surfaces/README.md), starting with its [guide](surfaces/docs/build/README.md) |
| Build Otto's wall kiosk: a touchscreen, a Raspberry Pi and a printed case | [Otto's build kit](agents/otto/build-kit/README.md) |
| Print a stand for the tablet, or a case for a presence sensor | [Stands](surfaces/hardware/stands/README.md), [sensor case](surfaces/hardware/presence-sensor/README.md) |
| Set up a child's kiosk | [Otto](agents/otto/README.md) and [its computer](agents/otto/pi/README.md) |
| Choose how it reaches a model | [Models](docs/models.md) |
| Know which keys it needs | [Credentials](docs/credentials.md) |
| Know what it costs | [Costs](docs/costs.md) |
| Make it yours, and keep it private | [Private extensions](docs/private-extensions.md) |
| Build an agent or extend one | [Add an agent](agents/exchange/README.md#add-an-agent) or [choose an extension](docs/extending.md) |
| Change the code | [Contributing](CONTRIBUTING.md) and [Testing](docs/testing.md) |

Explore the included components in detail — [Life](agents/life/README.md), [PM](agents/pm/README.md), [Home](agents/home/README.md), [Otto](agents/otto/README.md) and [Exchange](agents/exchange/README.md).

## Common questions

- **Which models can he use?** With your own Anthropic key, Claude. Through a [lens](docs/models.md), a gateway that carries his calls, each feature can use a model from Anthropic, OpenAI, Google or xAI. In mine, Claude does most of the work and Grok scores how PM sorts mail.
- **What does he cost?** There's no subscription. You pay for what your own installation uses. Mine used $27 in model calls in 30 days, with five agents running. About $11 of that was PM, which depends on how much you work, and my work pays for it. That's one workload, not a minimum: idle, he calls almost no model, and long chats, research and transcripts cost more. Google Cloud is billed separately. [What idle, typical and intensive use cost](docs/costs.md)
- **Where does my data go?** Each agent keeps its own data, in your own Google Cloud project. What a feature needs for an answer, such as an email or last night's sleep, goes to the model provider you chose. PM also sends mail text to Google's Vertex AI, to find past replies like the one he's drafting. [Who can see what](docs/architecture.md#who-can-see-what)
- **Does he run locally?** The demo does. Your own swarm runs on Firebase and Google Cloud, and the [house](surfaces/README.md) part runs on a Raspberry Pi at home.
- **Am I locked in to Google Cloud?** The agents that ship here are built on it, and moving one means rewriting its storage, schedules and sign-in. I chose it on purpose: every agent gets a project of its own, with its own data, keys and permissions, and nothing has to run while there's no work. Talking to each other doesn't depend on it. The Exchange takes a web request and a key, so [an agent of yours](agents/exchange/README.md#add-an-agent) can run anywhere. [What is tied to Google](docs/google-cloud.md#what-is-tied-to-google)
- **Do I need to be an engineer?** To run your own, yes, or be happy to learn. You'll use a terminal, Google Cloud, API keys and permissions, and you'll look after it. Rupert is a framework to build on, not an app you install. The [demo](#try-it) takes one command.
- **What if you stop working on it?** One person maintains Rupert, in spare time, so that's a fair worry. Yours runs in your accounts and never calls back to me, so it would keep running. The [licence](LICENSE) lets you change it and carry on without me. The [setup](docs/deploy.md), the [tests](docs/testing.md) and [how it fits together](docs/architecture.md) are written down so that someone else can.
- **Can I use Ollama?** Not without some code. Life takes [a model caller of your own](docs/extending.md). In PM, Home and Otto you would change the caller.
- **Will he send email by himself?** Not unless you turn it on. PM writes drafts, and you send them.
- **Do I need every agent?** No. Any one of them [works alone](docs/architecture.md#choose-your-agents).
- **Do I need Holonograph?** No. I make it: it's my company's paid lens, and Holonoport is the free one. Rupert works without either.
- **How long has this been in use?** I've used mine since before July 2026, when I published [timestamped records](https://github.com/inspectorSlap/attestations) of an email he got wrong and how the fix was measured. This repository is new, so its history is short.

## Running your own swarm

The included setup is designed around one person. Life serves one operator, PM works from one mailbox and Otto's kiosk serves one child. The [deployment guide](docs/deploy.md) uses Firebase and Google Cloud, with a separate project and service account for each agent you choose. Another host would mean [porting them](docs/google-cloud.md#what-is-tied-to-google).

## Before connecting real accounts and devices
- Test sign-in, permissions and delivery with your own accounts before relying on the swarm. The local run uses stand-ins for outside services by default.
- Build the [Android app](phone/README.md) for phone and car access. It is in daily use on one Samsung phone. On another phone, check that readings and pushes arrive.
- The software for the house (wall tablets, a Raspberry Pi, Home Assistant and Samsung TVs) is in [`surfaces`](surfaces/README.md). It replaces Android on an old Samsung tablet, which can leave you with a dead tablet. [What has been tested, and what hasn't](surfaces/docs/build/README.md)

## Licence

Copyright 2026 Brian Kerrigan. Rupert is under the [Apache License 2.0](LICENSE): you can use it, change it and share it, at home or at work, if you keep the notices.

- A few parts were written by others and keep their own licences: [parts written by others](THIRD_PARTY_NOTICES.md).
- The name and logo aren't part of the licence. Built something on Rupert? There is a "powered by Rupert." badge for it: [the Rupert name and logo](TRADEMARKS.md).
