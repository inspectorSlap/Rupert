# Testing

Install packages and build first, as in [Install](install.md). Everything here uses invented data and stand-ins for outside services, and none of it needs an account or costs money.

## Which checks to run

| You changed | Run |
| --- | --- |
| Life | `scripts/check-agent.sh life`. If it touches the database, also `scripts/check-agent.sh life-database` |
| PM | `scripts/check-agent.sh pm` |
| Home | `scripts/check-agent.sh home` |
| Otto or the kiosk's computer | `scripts/check-agent.sh otto` |
| The kiosk's page alone | `scripts/check-agent.sh otto-kiosk` |
| The Exchange | `scripts/check-agent.sh exchange` |
| The phone app | `scripts/check-agent.sh phone`. It needs Java 17 or later and the Android SDK, and nothing from the install step |
| The house side | `surfaces/tools/test-all.sh`. It needs Docker, and nothing from the install step. [Its README](../surfaces/README.md#tests) lists the parts |
| How agents talk to each other | The [checks across agents](#checks-across-agents) |
| Anything you can see | [Run it](install.md#run-it-on-your-computer) and look |

`npm test` runs every agent's unit tests. A pull request runs the `check-agent.sh` checks of the agents it reaches, and no other agent's. `scripts/affected.mjs` decides which. A change in `surfaces` runs that folder's own workflow instead. What the agents do together is checked by [the whole swarm](#the-whole-swarm-every-week).

`pm`, `home`, `otto` and `life-database` need Java 21 and the Firebase CLI, and `life-database` also needs Docker. Life's tests need a Git checkout, not a downloaded archive.

## More for one agent

Run the ones that touch what you changed. The pull request checks run PM's database rules, bookings and queues, and all of Home's and Otto's. They don't run the others.

| | Command | Needs |
| --- | --- | --- |
| PM starts with no settings | `npm --prefix "$PWD/agents/pm/functions" run test:start` | |
| PM's database rules | `npm --prefix "$PWD/agents/pm/functions" run test:rules` | Java, Firebase CLI |
| PM's bookings and queues | `npm --prefix "$PWD/agents/pm/functions" run test:operations` | Java, Firebase CLI |
| Home's types and lint | `npm --prefix "$PWD/agents/home/functions" run verify` | |
| Home's database | `npm --prefix "$PWD/agents/home/functions" run test:emulator` | Java, Firebase CLI |
| Home's weekly needs | `(cd agents/home/analysis && python3 -B -m unittest)` | Python 3 |
| Otto's types, lint and unit tests | `npm --prefix "$PWD/agents/otto/functions" run verify` | |
| Otto's database rules | `npm --prefix "$PWD/agents/otto/functions" run test:rules` | Java, Firebase CLI |
| Otto's database | `npm --prefix "$PWD/agents/otto/functions" run test:integration` | Java, Firebase CLI |
| The kiosk's page | `npm --prefix "$PWD/agents/otto/kiosk" run verify` | |
| Charts and the worker's isolation | `node --test agents/life/test/charts.cjs agents/life/test/compute-isolation.cjs` | Docker, with the worker image built |

## Checks across agents

Run these one at a time. They share ports.

| | Command | Needs |
| --- | --- | --- |
| Home's status reaches Life | `firebase emulators:exec --only firestore --project demo-rupert-local 'node --test scripts/check-ported-heartbeat.cjs'` | Java, Firebase CLI |
| Client data and Python between Life and PM | `sh agents/pm/scripts/check-with-life.sh` | Also Docker, with the worker image built |
| PM's data reader, and what reaches a lens | `sh scripts/check-pm.sh` | Also Docker |
| Which agents an installation has | `node --test scripts/stage-iam.test.mjs` | Every agent built. It skips what isn't |
| The whole local run, then each agent alone | `npm run test:local` | The same as the [local run](install.md#run-it-on-your-computer), with both Docker images |

The last one also takes PM through a client's whole request: email, offered time, meeting, "in progress" and "complete".

The second one plants a marker in the client data and looks for it in every store, log and model request, to show that client rows aren't kept.

`npm run test:local` uses port 4600 and the 23 after it. Set `RUPERT_LOCAL_PORT` to start elsewhere. Set `RUPERT_LOCAL_REPORT` to a file, and it adds a [report](#the-whole-swarm-every-week) there. Run it after 7:00 in New York: before that the invented household is still asleep, and there is no waking up to check.

Read the skipped count as well as the result. A skipped test checked nothing.

## The whole swarm, every week

A pull request checks the agents it reaches, one at a time. The `whole swarm` workflow on GitHub runs them together, with `npm run test:local` on a clean machine. It needs no keys and asks no model.

- **By hand,** before a big change goes live: `gh workflow run whole-swarm.yml --ref <branch>`, or "Run workflow" on the Actions page.
- **Every Monday,** in a repository whose Actions variable `WHOLE_SWARM_WEEKLY` is `on`: `gh variable set WHOLE_SWARM_WEEKLY --body on`. It is off until you set it. If you keep a base and your own copy, set it in the copy you deploy, so only one of them pays.

GitHub stops a run after 20 minutes, and bills a private repository for the minutes it uses.

Each run ends with a report on its own page: what passed, every agent's scheduled jobs, and what the run never used. Nobody is told about a run that passes. When a weekly run fails, GitHub emails the person who last changed its schedule, if their [notification settings](https://github.com/settings/notifications) allow it.

## What passing doesn't show

- that your cloud permissions are right
- that a real provider accepts the calls
- that a real model gives good answers
- that a real phone or tablet works

[Deploy](deploy.md#check-your-permissions) lists what to check on your own projects.
