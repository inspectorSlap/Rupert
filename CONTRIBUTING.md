# Contributing

1. **Run it first.** [Install](docs/install.md) gets everything working on your computer with invented data.
2. **Make one change per pull request**, on a branch from an up-to-date `main`.
3. **Run the checks** for what you touched. [Testing](docs/testing.md) says which.
4. **Update the page that describes it.** If a feature now behaves differently, change its note in [`agents/life/src/self/features`](agents/life/src/self/features) too. Rupert reads those before saying what he can do.
5. **Open the pull request.** Say what changed, how you checked it, and what you couldn't check. Say if someone who updates has to change a setting, deploy again or spend more.

## Rules that protect people

- **Invented data only.** Never commit real names, addresses, mail, readings, project IDs or keys, in code, tests, comments or screenshots. Settings files belong outside the repository.
- **Nothing personal in the code.** What differs from one person to the next goes in the settings.
- **Keep the agents apart.** One agent reaches another only through the [Exchange](agents/exchange/README.md). Don't give one access to another's project to save a step.
- **Check who is asking.** Every endpoint checks its caller, and tests should cover the refusal as well as the success.
- **Missing isn't zero.** If a reading or an answer isn't there, say so.

## Changing prompts, limits or schedules

These decide what people are told and when, so a small edit can matter a lot. Put them in a pull request of their own, with an example of the difference.

## Licence

What you contribute comes in under the [Apache License 2.0](LICENSE), like the rest. You keep your copyright, and there is nothing to sign.

- Only send what you wrote or have the right to share. If your employer may own it, ask them first.
- If you bring in code, music, pictures or data from somewhere else, say so in the pull request and add it to [the list](THIRD_PARTY_NOTICES.md). Its licence has to allow this use. GPL and AGPL code can't come in, except in the parts of `surfaces` that change a GPL project, such as the tablet's kernel. [Its list](surfaces/THIRD_PARTY.md) names them.

## Adding things

[Extending](docs/extending.md) and [Integrations](docs/integrations.md#add-another-service) show where new tools and services go. If it is only useful to you, an add-on outside the repository is easier to keep. It brings [its own note](docs/private-extensions.md#his-notes-on-himself), so Rupert knows about it.

If you find a security problem, don't put it in a public issue. [Report it privately](SECURITY.md).

## Reporting a problem

Use [Issues](https://github.com/inspectorSlap/Rupert/issues/new/choose) for bugs and feature requests. See [Accessibility](ACCESSIBILITY.md) for reporting a barrier and the [code of conduct](CODE_OF_CONDUCT.md) for concerns about participation.
