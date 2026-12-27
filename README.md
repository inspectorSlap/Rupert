# Rupert.

Rupert is an open-source framework for building your own swarm of personal AI agents. You decide what each agent looks after, which accounts it can use, and what it can share with the others.

Here is what Rupert does with an ordinary week:

- **He connects the dots.** Your weight and resting heart rate are up, and your HRV is down. He also sees that you ate out three times this week, which you rarely do. Your [morning brief](agents/life/README.md#inside-a-morning-brief) gives you the likely reason along with the numbers.
- **He thinks ahead.** You're still at Legoland. Rupert sees a flood alert between you and home, knows the park closes soon, and works out that you'll be driving into it. So he sends a push. Nobody told him to watch for floods, or for closing time.
- **He sounds like you.** Life learns how you write from the work mail you've sent. When a client asks for something, PM starts from that voice, adjusts it for this client and this situation, and leaves the reply as a draft for you to send.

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

[Rupert Surfaces](surfaces/README.md) gives the swarm a place in your house. Send a recipe from your phone to a kitchen tablet, save a lighting scene from the wall or see who rang the doorbell. [Try a room on your computer](surfaces/docs/build/2-try-it.md).

Curious how far a swarm can grow? [Explore the interactive map of the author’s own Rupert](https://briankerrigan.us/rupert-swarm-architecture/) on a larger screen. It goes beyond what ships here, with [private extensions](docs/private-extensions.md). You can build your own. [Building Rupert. An Engineering Log.](https://briankerrigan.us/building-rupert/) tells how it was built.

## What would you add?

Suppose you grow vegetables. A garden agent could watch the irrigation pump and tell Life when it stops. The [Exchange guide](agents/exchange/README.md#add-an-agent) shows how to send that first alert. Your garden agent keeps the sensor history. Life gets the alert and can reach you on your phone.

If you just want to ask “When did I last water the tomatoes?”, a [chat tool](docs/extending.md#add-a-chat-tool) can look it up on demand. For a reading Rupert should track over time, [add a signal source](docs/integrations.md#add-a-reading-to-life).

## Try it on your computer

Try the included swarm on your computer with invented data. The local run serves a control page, two web apps and a child’s kiosk. It captures email, tickets and pushes so you can follow the work from one agent to the next. The default run is free and needs no accounts.

You need Node 22, Java 21 and the [Firebase CLI](https://firebase.google.com/docs/cli). From a clone of this repository:

```sh
for p in agents/life agents/pm/functions agents/home/functions agents/otto/functions agents/otto/kiosk agents/exchange; do npm --prefix "$PWD/$p" ci; done
firebase setup:emulators:firestore
npm run local
```

Open the control page at <http://127.0.0.1:4600>. Press **Wake up** to get a morning card, or send in one of the emails and watch it become a ticket. The page links to Rupert's app, the PM dashboard and Otto's kiosk. Press Ctrl+C to stop and delete the data.

The default run uses scripted answers. [Install](docs/install.md) shows how to try a real model, enable Python and client data questions with Docker, or change the ports.

## Documentation

| I want to | Read |
| --- | --- |
| See how the parts fit together | [Architecture](docs/architecture.md) |
| See what it connects to | [Integrations](docs/integrations.md) |
| Set up my own | [Install](docs/install.md), then [Deploy](docs/deploy.md) |
| Put it on my phone and in my car | [The phone app](phone/README.md) |
| Put a panel on the wall that controls a room | [Surfaces](surfaces/README.md), starting with its [guide](surfaces/docs/build/README.md) |
| Print a stand for the tablet, or a case for a presence sensor | [Stands](surfaces/hardware/stands/README.md), [sensor case](surfaces/hardware/presence-sensor/README.md) |
| Set up a child's kiosk | [Otto](agents/otto/README.md) and [its computer](agents/otto/pi/README.md) |
| Choose how it reaches a model | [Models](docs/models.md) |
| Know which keys it needs | [Credentials](docs/credentials.md) |
| Make it yours, and keep it private | [Private extensions](docs/private-extensions.md) |
| Build an agent or extend one | [Add an agent](agents/exchange/README.md#add-an-agent) or [choose an extension](docs/extending.md) |
| Change the code | [Contributing](CONTRIBUTING.md) and [Testing](docs/testing.md) |

Explore the included components in detail — [Life](agents/life/README.md), [PM](agents/pm/README.md), [Home](agents/home/README.md), [Otto](agents/otto/README.md) and [Exchange](agents/exchange/README.md).

## Running your own swarm

The included setup is designed around one person. Life serves one operator, PM works from one mailbox and Otto's kiosk serves one child. The [deployment guide](docs/deploy.md) uses Firebase and Google Cloud, with a separate project and service account for each agent you choose. A different hosting environment would require porting those integrations.

## Before connecting real accounts and devices
- Test sign-in, permissions and delivery with your own accounts before relying on the swarm. The local run uses stand-ins for outside services by default.
- Build the [Android app](phone/README.md) for phone and car access. It is in daily use on one Samsung phone. On another phone, check that readings and pushes arrive.
- The software for the house (wall tablets, a Raspberry Pi, Home Assistant and Samsung TVs) is in [`surfaces`](surfaces/README.md). It replaces Android on an old Samsung tablet, which can leave you with a dead tablet. [What has been tested, and what hasn't](surfaces/docs/build/README.md)

## Licence

Copyright 2026 Brian Kerrigan. Rupert is under the [Apache License 2.0](LICENSE): you can use it, change it and share it, at home or at work, if you keep the notices.

- A few parts were written by others and keep their own licences: [parts written by others](THIRD_PARTY_NOTICES.md).
- The name and logo aren't part of the licence. Built something on Rupert? There is a "powered by Rupert." badge for it: [the Rupert name and logo](TRADEMARKS.md).
