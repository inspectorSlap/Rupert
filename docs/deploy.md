# Deploy

One script builds a ready-to-deploy package for each agent from your settings, and a second checks them. Neither touches the cloud. Then you deploy each package with the Firebase CLI.

## Practise first

The repository has an example with invented projects and no keys. Run this from the repository root, after installing packages as in [Install](install.md):

```sh
npm run build
export RUPERT_REVIEW="$(mktemp -d /tmp/rupert-review.XXXXXXXX)"
cp docs/installation.example.json "$RUPERT_REVIEW/installation.json"
cp agents/life/web.example.json "$RUPERT_REVIEW/web.private.json"
node <<'NODE'
const fs = require('node:fs');
const dir = process.env.RUPERT_REVIEW;
const cfg = require(dir + '/installation.json');
const life = require('./agents/life/src/profile/defaults.json');
const pm = require('./agents/pm/functions/pm-profile.example.json');
const otto = require('./agents/otto/functions/src/profile/example.json');
life.operatorEmail = 'operator@example.org';
life.exchangeUrl = pm.deployment.exchangeUrl = otto.exchangeUrl = cfg.exchangeUrl;
for (const [name, data] of [['life', life], ['pm', pm], ['otto', otto]]) {
  fs.writeFileSync(dir + '/' + name + '.private.json', JSON.stringify(data, null, 2), {mode: 0o600});
}
NODE
node scripts/stage-iam.cjs "$RUPERT_REVIEW/installation.json" "$RUPERT_REVIEW/candidate"
node scripts/check-iam.cjs "$RUPERT_REVIEW/candidate"
cat "$RUPERT_REVIEW/candidate/review.json"
```

With the example installation, expect five packages and seven pending items. Four agents need registration, PM has no approved scripts, and the example leaves out the credential list and sealed-message keys. None of them stops Life, PM, Home or Otto from starting.

To practise with fewer agents, delete the others from `agents` in the copied file. Without `exchange`, also delete `exchangeUrl`.

## The installation file

Your own installation is one private JSON file plus the files it names. Start from [installation.example.json](installation.example.json). Keep it outside this repository, and never put a key's value in it. File paths are relative to it.

| Setting | Holds |
| --- | --- |
| `agents.<name>` for each agent you want, of `life`, `pm`, `home`, `otto` and `exchange` | `project`, `account` (the service account it runs as, different for each) and `env` (settings that aren't secret). One agent is enough. [What each does alone](architecture.md#choose-your-agents) |
| `agents.life.profile`, `agents.pm.profile`, `agents.otto.profile` | Their settings files |
| `agents.life.web` | Life's web settings. Leave it out to deploy Life without its web app |
| `agents.otto.kioskFiles` | A folder of your own pictures to serve beside the kiosk's page, for [your own themes](../agents/otto/README.md#your-own-themes) |
| `agents.life.addon`, `agents.life.dashboardAddon` | Your own [add-ons](extending.md) |
| `agents.home.store` | Your own [store reader](../agents/home/README.md#add-a-store) |
| `exchangeUrl` | The Exchange's base address, without `/postCommand`. Leave it out if you have no Exchange |
| `exchangeAccount` | Only for an Exchange that isn't in this file: the service account it runs as. [When it is needed](#an-exchange-that-runs-elsewhere) |
| `computeUrl`, `analyticsUrl` | The addresses of Life's `lifePmCompute` and PM's `pmAnalytics` functions. Only with Life, PM and the Exchange |
| `workerUrl` | The [Python worker's](../agents/life/sandbox/deployment/README.md) address. Only with Life |
| `reportBucket` | The bucket for reports that expire. See [Life](../agents/life/README.md#reports-that-use-client-data) |
| `policy` | What client data PM may read. See [PM](../agents/pm/README.md#client-data-questions) |
| `registrations` | For each agent ID: `name`, `trustLevel`, `accessScopes`, `webhookUrl`. See [the Exchange](../agents/exchange/README.md#add-an-agent) |
| `contract` | Your own lens contract, if you changed it |
| `approvals` | Life's Python scripts that [PM may run](../agents/life/README.md#let-pm-run-a-script). None is approved until you add one |
| `credentials` | Your credential list, for the [weekly check](credentials.md#weekly-check-and-automatic-rotation) |
| `credentialSteps` | Your own page of steps for replacing them, if you keep one. The weekly alert names it instead of `docs/credentials.md` |
| `peers` | Public keys for [sealed messages](../agents/exchange/README.md#sealed-messages) |
| `keys` | Settings for [key rotation](credentials.md#weekly-check-and-automatic-rotation) |

The script asks only for what your agents need. Settings for an agent you don't have can stay in the file.

### An Exchange that runs elsewhere

Your agents can use an Exchange that you deployed from another file. Set `exchangeUrl` and leave out `agents.exchange`.

That is enough for reports, alerts, scheduling, tickets and Otto's schedule. Client data questions and Python for PM also need `exchangeAccount`, because only that account may call the two functions behind them. They need the address of whichever of the two agents is in the other file as well: `computeUrl` for Life, `analyticsUrl` for PM. Without `exchangeAccount` both are off, and `review.json` says so.

## Prepare and check

```sh
npm run build
node scripts/stage-iam.cjs /private/installation.json /private/new-candidate
node scripts/check-iam.cjs /private/new-candidate
```

Use a new output folder each time. In it:

| File | Shows |
| --- | --- |
| `review.json` | What is still missing |
| `bindings.json` | How many functions each agent has, and every secret it needs |
| `registrations.json` | What to register with the Exchange |
| `<agent>/target.json` | The project and account it is meant for |
| `life/hosting.local`, `pm/hosting.local`, `otto/kiosk/dist` | The web apps as they will be served |

The check loads each package with the network turned off, the way the Firebase CLI reads it and the way it then runs, and confirms that every function runs as the account you named. It doesn't look at your cloud permissions.

Deploy the staged package, not `agents/<name>`. The CLI doesn't give the code its settings while it reads which functions there are. The staged package's `start.js` does.

**Read `review.json` before you deploy.** Both scripts finish normally even when something is pending. Each item names the agents it `blocks`: don't deploy those until it is settled. An item that blocks none, such as a missing Python worker, turns off one feature.

With Life, PM and the Exchange, the script turns on client data questions. Set the policy with that in mind.

## Deploy

This order lets each agent find what it needs. Life alone has been installed this way on a new project. The other agents haven't.

1. Create the [secrets](credentials.md) that `bindings.json` lists.
2. Deploy the [Python worker](../agents/life/sandbox/deployment/README.md), if you want calculations.
3. Deploy the Exchange, if you have one, then [register](../agents/exchange/README.md#add-an-agent) your agents.
4. Deploy your agents.
5. Do each agent's first steps on its own page.

For each agent, from its folder in the prepared output:

```sh
cd /private/new-candidate/life
npm --prefix "$PWD/functions" install
firebase deploy --project your-life-project
```

- **On a new project, the first deploy usually fails for a few functions.** Google is still setting up the permissions for the ones that react to the database. Wait five minutes and run `firebase deploy` again. An agent isn't deployed until the last lines say `Deploy complete!`. A line saying that the functions deployed isn't enough.
- **Firebase asks how long to keep old build files.** One day is fine. In a script it can't ask, and stops before it publishes the web app. Run this once first, after the functions are there: `firebase functions:artifacts:setpolicy --project your-life-project --location us-central1 --days 1 --force`.

The packages name no default project, so the command fails if you leave `--project` out. For PM, deploy `--only firestore:indexes` first, then run `node scripts/wait-pm-indexes.cjs` from the prepared `pm` folder. It waits until the index PM needs is built, and needs the `gcloud` command signed in to that project.

After changing any setting, prepare the packages again and deploy that agent.

## Check your permissions

The code relies on these. Test the refusals as well as the successes.

- [ ] Each agent runs as its own account, which has no access to another agent's project.
- [ ] Only the Exchange's account may call `lifePmCompute` and `pmAnalytics`.
- [ ] The account that reads client data is separate and read-only, and holds nothing but client data.
- [ ] Only Life may call the Python worker, and the worker can't reach the network or any Google service.
- [ ] Signing in to either web app with another Google account shows nothing.
- [ ] In Firebase Authentication, only Google sign-in is on for Life and PM.
- [ ] The bucket for expiring reports is private, isn't backed up, and really deletes files.
- [ ] Home's `costCap` runs as its own `cost-cap@` account, the only one that can unlink billing. See [Home](../agents/home/README.md#spending-cap).

## When something is wrong

| Symptom | Look at |
| --- | --- |
| `firebase deploy` can't find a module | Packages aren't installed in the prepared folder: `npm --prefix "$PWD/functions" install` |
| Firebase says `Permission denied while using the Eventarc Service Agent` | A new project. Wait five minutes and deploy again |
| An agent won't start | Its log names the setting that is missing or wrong |
| Life has no web app | `agents.life.web` in the installation file |
| Life starts but shows nothing | `operatorEmail`, the time zone and the project in Life's settings |
| PM ignores new mail | `setupWatch` hasn't been called. See [PM](../agents/pm/README.md#first-steps-after-deploying) |
| PM refuses every ClickUp event | `CLICKUP_WEBHOOK_SECRET` isn't saved yet |
| Client data questions fail | Life's `LIFE_PM_ANALYTICS`, the registration, `PM_EXCHANGE_INVOKER`, then the read policy, in that order |
| A Python request from PM is refused | The script's hash, its approval, and the names of its inputs and results |
| The Exchange answers 200 but nothing arrived | The `status` in the answer. `dead` means it couldn't deliver |
