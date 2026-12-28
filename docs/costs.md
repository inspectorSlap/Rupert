# What it costs

Rupert has no subscription and no licence fee. You pay your model provider and Google Cloud for what your own installation uses, so an idle one and a busy one cost very different amounts.

These figures come from the author's own installation: Life, PM, Home and Otto in daily use for one person. The model costs add up every call from November 28 to December 27, 2026, at each provider's list price. Google Cloud is separate, [below](#google-cloud).

| | Model calls | What it is |
| --- | --- | --- |
| **Idle** | About $0 | Deployed, with little connected. Most checks are plain code and call no model unless they find something. A morning card, if you have set one to start, still costs a few cents a day. This row is how the code works, not a measured month |
| **Typical** | $27 a month | The author's real workload. Half the days cost less than $0.76. The quietest cost $0.31 |
| **Intensive** | $63 a month | What a month would cost if every day matched the busiest one, $2.11, which was mostly long chats and client mail |

**$27 is one person's workload, not a minimum.** A single agent with little to do costs less. Research programs, meeting transcripts and long chats cost more.

## Where it goes

| Agent | In those 30 days | What drives it |
| --- | --- | --- |
| **Life** | $15 | The morning card and its investigations ($7), and how much you chat ($4) |
| **PM** | $11 | How much you work: mail, meetings, transcripts and drafts. It averaged 51 cents on a weekday and 8 cents on a weekend day |
| **Home** | $1 | The weekly shop |
| **Otto** | Under 1 cent | Checking riddle answers |

**PM is a work cost.** The author's work pays for his, so the personal part of the $27 is smaller. Each agent can have a model key of its own, so work can be billed to work: give PM a separate key, or [name a key for each feature](models.md#set-up-a-lens) on a lens. Those 30 days included Christmas. A full month of work would cost more.

Trying changes against real models cost another $5.50 that month. If you develop Rupert, expect some of that too.

## What one thing costs

Averages from the same 30 days:

| | Cost |
| --- | --- |
| A morning card, with its investigations | 24 cents (7 to 50) |
| Planning a weekly shop | 10 cents |
| Turning a meeting transcript into tasks | 7 cents |
| Deciding what a work email needs | 3.5 cents |
| One research update | 3 cents |
| One model call in Life's chat. An answer can take several | 3 cents |
| Drafting a reply | 2.7 cents |
| Checking an email for spam | 0.02 cents |

That month held 30 cards, about 800 spam checks, 94 sorted emails, 55 drafts and 7 transcripts. Models and prices are the ones in use then: mostly Claude Haiku 5.5, Sonnet 5, Sonnet 5.5 and Opus 5.5.

Not counted: Google's Vertex AI, which PM uses to find similar past replies, and Google's text recognition for school flyers.

[Scoring answers](models.md#what-works-without-a-lens) needs a lens. It was $1.53 of the $27.

## Google Cloud

Nothing Rupert deploys has to run all the time. His functions start when there is work and stop after it. Three things bill anyway, at Google's list prices in December 2026:

| | Price | For all five agents |
| --- | --- | --- |
| [Scheduled jobs](https://cloud.google.com/scheduler/pricing) | $0.10 a month each, after 3 free | About 45 jobs, so about $4 a month. Life alone has about 10 |
| [Stored keys](https://cloud.google.com/secret-manager/pricing) | $0.06 a month each, after 6 free | Depends on what you connect |
| Storage | [Deployed code](https://cloud.google.com/artifact-registry/pricing), about $0.10 a month for each GB after 0.5 GB, plus the database and its backups | Grows with each deploy and with your data |

Running the functions and reading the database have [monthly](https://cloud.google.com/run/pricing) and [daily](https://cloud.google.com/firestore/pricing) free amounts. The scheduled jobs use some of them even when nothing happens.

There is no measured total here. The author deploys his installation many times a week while building it, and that would make the figure misleading.

A lens you run yourself also needs somewhere to run. Holonograph has [its own price](https://holonograph.ai/pricing).

## Keep it down

- **Set a budget alert** on each project before you connect anything: in the Google Cloud console, **Billing** > **Budgets & alerts**. An alert tells you. It doesn't stop the spending.
- **Set a spending limit** with your model provider.
- **Set the morning investigators' budget.** In Life, under **Signals → Rupert → Morning brief research**. It starts at $1 a day and accepts $0 to $20. It covers the investigators only.
- **Start with one agent.** Each [works alone](architecture.md#choose-your-agents).
- **Turn on Home's [spending cap](../agents/home/README.md#spending-cap)** if you use Home. It cuts his project off from billing.
- **Try things in the [demo](install.md) first.** It calls no model and costs nothing.
