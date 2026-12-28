# Install

Start with the local run. It shows you what Rupert does before you connect anything. Setting up your own comes after.

## Run it on your computer

You need:

- Node 22
- Java 21, for the Firestore emulator
- the [Firebase CLI](https://firebase.google.com/docs/cli)
- Docker, only for questions that use Python or client data

From a clone of this repository:

```sh
npm run demo
```

It checks those programs, installs the agents' packages and the database emulator if they aren't there, then builds the agents and starts them with invented data. It takes the same options as `npm run local`, which starts without checking. It prints four addresses: the control page, Rupert's app, the PM dashboard and Otto's kiosk. Open them as printed: `localhost` is refused. The sign-in buttons sign you in as an invented person.

Try these on the control page:

- **Wake up** writes the morning card and shows the push the phone would get.
- **Email: a bug report** goes through PM and becomes a ticket.
- **Get a setup code for the kiosk** signs in Otto's page, as a parent would. Make the window wide: it is drawn for a 1920×1080 touchscreen. A message written there shows up on the control page as an email. The lights stay offline, and no parent can reply.
- **Run this job now** runs any scheduled job. Two of them stop because the invented setup leaves out their settings: `purchasesExport` and `personalWarehouseExport`.

Calls to outside services are answered on your computer, or refused and listed on the control page. The web pages load Firebase's library and fonts from Google. Ctrl+C stops everything and deletes the data.

### Python and data questions

These need two Docker images. The run works without them: only the features that use them fail.

```sh
docker build -t rupert-life-compute:local agents/life/sandbox
docker pull ghcr.io/goccy/bigquery-emulator@sha256:f4e428d265a93dc5ce36c294e1c584c7c9b384117d47ab8ddbb63d8d50b7f393
```

Start it again, and the control page adds "What are total sales by client?" to the questions to ask.

### Real answers

By default no model is asked. The answers are scripted, with numbers worked out from the invented data, and Rupert can answer only the few questions on the control page. To ask anything, use your own Anthropic key. This costs money.

```sh
export ANTHROPIC_API_KEY=your-key
npm run local -- --model claude
```

Scheduled jobs don't run by themselves with a paid model unless you add `--clock on`. `--model lens` uses a [lens](models.md) on your computer.

### Only some agents

```sh
npm run local -- --only life
npm run local -- --only life,pm,exchange
```

Without `exchange` in the list, each agent works alone, as he would in [an installation without one](architecture.md#choose-your-agents). The control page shows only what those agents can do.

### Other ports

The run uses 24 ports in a row, starting at 4600. If one is taken, it says which and stops. Pick another start:

```sh
npm run local -- --port 5200
```

`npm run local -- --help` lists every option.

## Set up your own

Start with the connections you want to use first. [Choose your agents](architecture.md#choose-your-agents): one is enough, and you can add another later. Each has a project of his own. You can [register your own agents](../agents/exchange/README.md#add-an-agent) as you go. Allow a few sittings to connect the accounts and prepare the settings.

1. **Decide what to connect.** Read [Integrations](integrations.md). If you chose PM, he needs Gmail, Google Calendar and ClickUp. Everything else can wait.
2. **Decide how to reach a model.** Read [Models](models.md). Direct to Anthropic is the simplest.
3. **Create a Firebase project for each agent you chose**, and one for the Exchange if they should talk, with a separate service account for each to run as. [Google Cloud](google-cloud.md) lists the permissions and services each needs. Deploying functions needs the Blaze (paid) plan.
4. **Write the settings files.** Keep them in a private folder outside this repository. The [Life](../agents/life/README.md#settings), [PM](../agents/pm/README.md#settings) and [Otto](../agents/otto/README.md#settings) pages say what goes in each. [Home](../agents/home/README.md#settings) uses environment settings only.
5. **Store the keys** in each project's Secret Manager. [Credentials](credentials.md) lists them.
6. **Prepare, check and deploy** with [Deploy](deploy.md).
7. **Register the agents** with the [Exchange](../agents/exchange/README.md#add-an-agent) if you have one, then finish each agent's own first steps on its page.
8. **Put the app on your phone**, if you chose Life and have an Android phone. [The phone app](../phone/README.md) says how. It supplies location, receives pushes and counts the steps that can [start the morning brief](../agents/life/README.md#choose-what-starts-the-brief). Without it nothing buzzes: briefs, reminders and alerts wait in the web app's Feed.

The local run and the staging check are tested. Life has also been installed on a new Google Cloud project with steps 3 to 6, without his calendar, ring or phone. The rest is written from the code and hasn't been followed from start to finish. Expect to find gaps, and check each agent before you rely on it.
