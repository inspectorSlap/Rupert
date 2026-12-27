# Private extensions

You can make Rupert yours without publishing any of it. Your code, settings and agents stay in a private place, this repository stays as it is, and you can still take its updates. The author's own Rupert is built this way: the [map](https://briankerrigan.us/rupert-swarm-architecture/) shows this repository plus a private half.

## Choose the right kind

| I want to | Make | Where it goes |
| --- | --- | --- |
| Teach Life something new in chat, or give him a job of his own | [A server add-on](#your-first-add-on) | A private folder, copied in when you deploy |
| Add a page or a button to Life's web app | [A dashboard add-on](extending.md#add-to-lifes-web-app) | A private folder with a patch |
| Look after something with its own accounts and history | [An agent of your own](#an-agent-of-your-own) | Its own project, joined through the Exchange |
| Let Home read your grocery store's prices | [A store reader](../agents/home/README.md#add-a-store) | A private folder, copied in when you deploy |
| Give a room its own screen | [A layout](../surfaces/docs/layouts/README.md) | Your copy of `surfaces` |
| Change how PM, Home or Otto works inside | A change to his code | [Your private copy](#a-private-copy-of-the-whole-repository) |

Start with an add-on. It never touches a shared file, so an update can't collide with it.

## Your first add-on

This one lets you ask Rupert when a plant was last watered.

1. **Make a folder** outside this repository, such as `~/my-rupert/addon`, with one file, `index.js`:

   ```js
   exports.install = ({ load }) => {
     const { includeEndpoint } = load('chat/includes');

     includeEndpoint({
       name: 'plant_water',
       description: 'When a plant was last watered.',
       input_schema: {
         type: 'object',
         properties: { plant: { type: 'string', description: 'The plant, such as "tomatoes"' } },
         required: ['plant'],
         additionalProperties: false,
       },
     }, async ({ plant }) => {
       const watered = { tomatoes: '2026-06-01T07:30:00Z', basil: '2026-06-02T08:00:00Z' };
       return { plant, lastWatered: watered[plant] ?? null };
     });
   };
   ```

   `load` gives you any built module of Life's. The dates are here only to keep the example short: yours would come from a sensor or a database.

2. **Tell Rupert he can do it.** Before he says what he can or can't do, he reads his [feature notes](#his-notes-on-himself), and those only cover what ships here. Put a note in `notes.md` beside `index.js`:

   ```md
   <!-- spec id=plants aliases="plant water|watering|garden" -->
   ### Watering the plants
   - **Does:** Says when a plant was last watered.
   - **Code:** `addon/index.js`
   - **Chat tools:** plant_water
   - **Does not:** water anything, or remind you to.
   <!-- /spec -->
   ```

   He reads it by himself. A mistake in it stops Life from starting, and the message names the line.

3. **Name the folder** in an installation file beside it, `~/my-rupert/installation.json`:

   ```json
   { "agents": { "life": { "addon": "addon" } } }
   ```

4. **Try it on your computer** with a real model, since the pretend one doesn't know your tool. This costs money:

   ```sh
   export ANTHROPIC_API_KEY=your-key
   npm run local -- --model claude --addon ~/my-rupert/installation.json
   ```

   Ask Rupert "When did I last water the tomatoes?", then "What can you do with my plants?"

5. **Deploy it** by adding the same `agents.life.addon` line to your real [installation file](deploy.md#the-installation-file) and [deploying Life](deploy.md).

An add-on can do much more than answer questions: jobs on a schedule, Feed cards and pushes, rows on the health page. [Extending](extending.md#add-server-code-to-life) lists every place it can plug in.

**If it breaks,** Life refuses to start, so a deployment stops before it replaces the version you have running. An add-on can't replace one of Life's own functions by accident: the same name is refused.

### His notes on himself

A tool's description tells the model when to call it. A note tells Rupert what the feature is, what it depends on and what it doesn't do, and he is told to answer from the notes rather than from memory. A feature without one works when it is called, but asked about it, he may say he can't.

- **One topic for each feature.** Every one needs `Does`, `Code` and `Does not`. [The format](../agents/life/src/self/spec.ts) lists the other fields and their order.
- **Aliases are the words you would use.** He finds a topic by its exact name or an alias, and otherwise picks from the list.
- **One name, one topic.** A name a shipped topic already has is refused, so pick another.
- **Change the note when you change the feature.** Life checks that he can read your notes, not that they are still true.
- **An agent of your own** needs a topic here too, so that Rupert knows what he does.

## An agent of your own

Give a job its own agent when it needs its own accounts, keeps its own history or should decide by itself when to speak up. He can be written in any language and run anywhere: all he needs is a key for the Exchange.

1. Keep his code in his own private repository.
2. [Register him and send Life a first alert](../agents/exchange/README.md#add-an-agent). That needs no change here. Give him [a note](#his-notes-on-himself), so that Rupert knows what he does.
3. To let him receive messages, or to use a message type of your own, the Exchange's list of routes changes. That is a change to a shared file, so make it in [your private copy](#a-private-copy-of-the-whole-repository).

## A private copy of the whole repository

You need this only when you change shared files, or want everything in one place. Make an empty private repository, then:

```sh
git clone https://github.com/inspectorSlap/Rupert.git my-rupert && cd my-rupert
git remote rename origin public
git remote set-url --push public no-pushing-here
git remote add origin git@github.com:you/my-rupert.git
git push -u origin main
```

The first address is this repository's. The third line makes it impossible to push your private work to it by mistake. Use a new private repository, not a fork: a fork of a public repository is public too.

**Keep your half in one folder**, such as `private/`. This repository will never use that name:

```
private/
  installation.json      which projects, accounts and settings files
  settings/              Life's, PM's and Otto's settings
  addon/                 your server add-on
  dashboard/             your dashboard add-on
  agents/                agents of your own
```

Keys don't go here either. They live in [Secret Manager](credentials.md), and in files Git ignores.

**Take updates** whenever you like:

```sh
git fetch public
git switch -c take-updates
git merge public/main
```

Run [the checks](testing.md), then merge the branch. A file in `private/` never conflicts. A shared file you changed might, so keep those changes few and small, and write down why you made each one.

**Offer something back** by making the change on a branch that starts from `public/main`, in a separate clone. Then nothing private can come along. [Contributing](../CONTRIBUTING.md) says what a change needs.

## Keep it private

- **An add-on's server code stays on the server.** A dashboard add-on doesn't: anyone who can open your web app's address can read its code before signing in.
- **What a chat tool returns goes to the model**, and may stay in chat history or on your lens.
- **Before you share a branch**, read the whole difference: `git diff public/main`. Look for names, addresses, project IDs and places.
