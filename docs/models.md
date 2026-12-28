# Models

Choose how each agent reaches its model. You can start with a direct Anthropic key and later route selected agents through a lens you run, which can also send a feature to a model from OpenAI, Google or xAI. A lens lets you see what Rupert asked, how the model answered and how the answer scored where judging is enabled. Prompt visibility depends on your capture settings.

| | Direct | Holonoport | Holonograph |
| --- | --- | --- | --- |
| **What it is** | Your own Anthropic key, called straight from the agent | A lens you run yourself | A lens with a paid yearly licence |
| **Cost beyond model use** | None | Free to run | [Paid](https://holonograph.ai/pricing) |
| **Agent tasks** | Chat, writing, classification, [investigating anomalies](../agents/life/README.md#inside-a-morning-brief) and research | Same tasks | Same tasks |
| **Records each call** | No | Yes | Yes |
| **Scores answers** | No | Yes | Yes |
| **Compares calls and raises alerts** | No | Yes | Yes |
| **Explains why results changed** | No | No | Yes |
| **Shows messages between agents** | No | No | Yes |

Start with direct. You can move an agent to a lens later by changing its settings and deploying it again.

## What a lens is

A lens sits between an agent and the model provider. The agent sends its call to the lens, the lens passes it on with its own provider key, and keeps a record: the model, tokens, cost, time and labels saying which feature asked. Both lenses speak the same protocol, so the agents' settings are the same for either.

- **Holonoport** is free to run, including for business. It isn't open source: its licence doesn't allow changing it or passing it on. This repository doesn't include it. [Download it](https://releases.holonograph.ai/).
- **Holonograph** is the full product. Rupert's author makes both.

**Aperture** is Holonograph's older name. The settings and code still use it, so `APERTURE_ENDPOINT` means the address of your lens, and `APERTURE_TOKEN` means its operator token.

## What works without a lens

Everything you see as a user. Direct calls wait as long as lens calls and send the same settings. What you lose:

- **Records.** You can't look back at a call's cost, time or model outside Anthropic's own console. Life and PM still keep their own chat history and logs in their databases.
- **Scores.** With a lens, a second model scores some answers from 0 to 10 after they go out: Life's chat answers and morning card; PM's email decisions, drafts, chat, scheduling and a sample of its spam decisions; Home's grocery plan; Otto's themes. Each score is one more paid call. Answers that used client data are never scored.

An agent never switches between the two by itself. If its lens is down, its model calls fail.

## Settings

| Agent | Direct | Lens |
| --- | --- | --- |
| Life | `RUPERT_LIFE_MODEL=direct` | `RUPERT_LIFE_MODEL=lens` and `APERTURE_ENDPOINT` |
| PM | `RUPERT_PM_MODEL=direct` | The default. The address is `deployment.lensUrl` in the profile, or `APERTURE_ENDPOINT` |
| Home | `RUPERT_HOME_MODEL=direct` | The default. `APERTURE_ENDPOINT` |
| Otto | `RUPERT_OTTO_MODEL=direct` | The default. `APERTURE_ENDPOINT` |
| Secret for each agent | `ANTHROPIC_API_KEY` | `HOLONOGRAPH_AGENT_TOKEN`, that agent's own token |

With neither setting, Life has no model, and an [add-on](extending.md) has to supply one. A lens address must be HTTPS, or on the same computer.

**The Exchange calls no model**, so it needs no key and no lens. If you have Holonograph and want to see messages between agents on it, set `APERTURE_ENDPOINT` on the Exchange and give it a `HOLONOGRAPH_AGENT_TOKEN`. It then records who sent each message, who received it and its type, never what it says. Holonoport accepts these records but has no page that shows them, so there is no reason to set this up with Holonoport.

## Set up a lens

The lens needs a contract: the list of features that call a model, and which model each uses. [`agents/aperture/contract.template.json`](../agents/aperture/contract.template.json) covers Life, PM, Home and Otto. Register it once, with `LENS` set to the address and `APERTURE_TOKEN` to the operator token:

```sh
curl -sS "$LENS/holonograph/contract" -H "authorization: Bearer $APERTURE_TOKEN" -H 'x-holonograph-run-mode: production' -H 'content-type: application/json' -d @agents/aperture/contract.template.json
```

- **One Anthropic key on the lens.** The contract names no key, so the lens uses the one it has. Set `RUPERT_LIFE_LENS_SINGLE_KEY=true` for Life and `deployment.lensKeyName` to an empty string in the PM profile.
- **Several named keys.** Add the name to each route in the contract, as in `anthropic/claude-sonnet/5-5/work`.
- **Keeping the contract up to date.** With `RUPERT_PUBLISH_CONTRACT=true` and the `APERTURE_TOKEN` secret, Life publishes the contract every hour. If you changed the contract, name your copy in the [installation file](deploy.md#the-installation-file), or the standard one replaces it.
- **Prompts.** Life doesn't send prompt text for recording unless you set `RUPERT_LIFE_CAPTURE_PROMPTS=true`. The labels it always sends can still reveal a topic.

On a lens, PM, Home and Otto also send a copy of each trace to Google Cloud Trace in their own project.

## Try a lens on your computer

The [local run](install.md) can use a lens on the same computer, with invented data and real, paid model calls:

1. Install [Holonoport](https://releases.holonograph.ai/), put your Anthropic key in its settings file and start it.
2. Register the contract, as above, with `LENS` set to `http://localhost:8787`.
3. Start Rupert with the lens's agent token, `APERTURE_AGENT_TOKEN` in the same settings file:

```sh
RUPERT_LOCAL_LENS=http://127.0.0.1:8787 RUPERT_LOCAL_LENS_TOKEN=THE-AGENT-TOKEN npm run local -- --model lens
```

Press **Wake up** or ask something in chat, then look at <http://localhost:8787/dashboard>.

## What has been checked

- With Holonoport 0.1.0 installed from its download page, the contract registers with the command above. Life and PM then ran on this computer through it: a morning card, a chat answer, two emails and a scheduling request, with the scores that go with them. It recorded each call.
- The local run's checks also pass with every model call going through Holonoport 0.1.0 to a stand-in for the provider. So do Home's shopping plan and Otto's check of a riddle answer.
- Direct and lens calls are covered by automated tests with a stand-in for the provider.
- No answer from a real model has been compared across the three as part of these tests.

## Other providers

**Through a lens**, the contract names the model for each feature, and the agent doesn't know or care whose it is. Give the lens that provider's key, change `lightSourceId` on the feature's route, and register the contract again. Holonoport takes keys for Anthropic, OpenAI, Google and xAI. The contract here names only Claude models. In the author's own installation, on Holonograph, xAI's Grok scores how PM sorts mail. Nobody has compared the features on other models, so try one before you rely on it.

**Without a lens**, the included direct caller uses Anthropic’s Claude. PM also uses Google’s Vertex AI in every mode to find past replies similar to the one he is drafting.

Life lets you [bind a model caller](extending.md) through `bindLifeModel`. To change the provider in PM, Home or Otto, update the caller in that agent’s package.
