# Instructions for coding agents

Rupert is a framework for personal agent swarms. This repository ships Life, PM, Home, Otto and the Exchange. Installations can register additional agents. Read [Architecture](docs/architecture.md) before you change how they talk, and [Contributing](CONTRIBUTING.md) before you open a pull request.

## Layout

| Path | Holds |
| --- | --- |
| `agents/life` | Life, its web app in `hosting`, and the Python worker in `sandbox` |
| `agents/pm/functions` | PM. Its dashboard is in `agents/pm/hosting` |
| `agents/home/functions` | Home. Its Python job is in `agents/home/analysis` |
| `agents/otto/functions` | Otto, a child's kiosk. Its page is in `agents/otto/kiosk`, and its computer's setup in `agents/otto/pi` |
| `agents/otto/schedule.d.ts` | The shape of Otto's schedule. Life builds with it too |
| `agents/exchange` | The Exchange in `functions`, and its client in `sdk` |
| `agents/aperture` | The lens contract |
| `agents/model-policy.ts` | Model settings shared by Life, PM, Home and Otto |
| `agents/scheduled-jobs.ts` | How every agent's scheduled functions are watched |
| `agents/local-time.ts` | The one place a date is read, said or turned into a day |
| `agents/life/src/self/features` | What each feature does. Rupert reads these to users |
| `phone` | The Android app that serves Life |
| `surfaces` | The wall tablets, the Raspberry Pi's gateway, the Home Assistant setup and the TV helper. No agent runs here. It has [its own README](surfaces/README.md) and tests |
| `scripts/local` | The local run |
| `docs` | Guides |

## Commands

From the repository root:

```sh
for p in agents/life agents/pm/functions agents/home/functions agents/otto/functions agents/otto/kiosk agents/exchange; do npm --prefix "$PWD/$p" ci; done
npm run build
scripts/check-agent.sh life   # or pm, home, otto, exchange, life-database, phone
npm run demo                 # what npm run local needs, then the local run
surfaces/tools/test-all.sh   # the house side; needs Docker
```

## Rules

- Never deploy, publish, call a live service or run a paid model unless the person asks for it.
- Use invented data. Never write real personal data, project IDs or keys into the repository. Files ending in `.private.json` and `.local`, and `phone/local.properties`, are someone's real settings: don't read them into a reply or commit them.
- Keep authorization checks when you move or rewrite code, and test the refusal.
- Don't change prompts, limits, schedules, stored formats or who gets notified as a side effect of something else.
- Make a scheduled function with `scheduledJob`, never `onSchedule`, and call `jobFailed` where it catches an error of its own. A test checks the first.
- Never format a date, read the clock or work out a day by hand: the servers run in UTC and people don't. Use `agents/local-time.ts`, with `HERE` for the zone the operator is in. In Life and PM make a cloud function with `platform/functions.ts` or `platform/jobs.ts`, which look that up first. Each agent's `lensCall` puts everything a model reads on the local clock with it. A test fails on date code anywhere else.
- After editing `agents/model-policy.ts`, `agents/scheduled-jobs.ts` or `agents/local-time.ts`, run `node scripts/sync-model-policy.mjs`. The copies inside each agent are generated.
- `sdk/sse` and `functions/src/sealed` in the Exchange hold the same files. Change both.
- When a feature's behaviour changes, update its note in `agents/life/src/self/features`. Tests check that the files it names exist. A feature in someone's private add-on needs [a note of its own](docs/private-extensions.md#his-notes-on-himself) there.
- In `surfaces`, never run a tool against a real tablet, Pi or TV unless the person asks for it. Writing to a tablet can end it for good.
- Say what you ran, what you skipped and what you couldn't check.
