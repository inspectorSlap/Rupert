# Extending

Start with who should own the work. A tool gives an existing agent a new action. An adapter brings in a reading. A separate agent can keep its own accounts, store its own history and decide when to contact the swarm.

Imagine adding a greenhouse. A chat tool could read the current temperature. A Life adapter could collect readings for a monthly trend. A greenhouse agent could manage its own sensors and send Life an alert when the heater fails. Choose the smallest change that gives you the independence you need.

| I want to | Use |
| --- | --- |
| Let Rupert look something up or act when I ask | [A chat tool](#add-a-chat-tool) |
| Add my own server code to Life | [A server add-on](#add-server-code-to-life) |
| Add a page or button to Life's web app | [A dashboard add-on](#add-to-lifes-web-app) |
| Add a reading, or a video meeting service | [An adapter](integrations.md#add-another-service) |
| Add another agent | [The Exchange](../agents/exchange/README.md#add-an-agent) |
| Add a Python analysis | [The Python worker](../agents/life/README.md#python) |

New to this? [Private extensions](private-extensions.md) walks you through your first one.

Life loads private server and dashboard add-ons from outside the repository. For PM, Home and Otto, change the relevant package to add internal behavior. If the capability can run independently, [connect it through the Exchange](../agents/exchange/README.md#add-an-agent) and keep its implementation in its own project.

## Add a chat tool

A tool runs when the model decides to call it during a conversation. It creates no signal, schedule or card. Register it in a server add-on:

```js
exports.install = ({ load }) => {
  const { includeEndpoint } = load('chat/includes');

  includeEndpoint({
    name: 'lookup_inventory',
    description: 'Read the available count for an item.',
    input_schema: {
      type: 'object',
      properties: { sku: { type: 'string' } },
      required: ['sku'],
      additionalProperties: false,
    },
  }, async ({ sku }) => {
    if (typeof sku !== 'string' || !/^[A-Z0-9-]{1,32}$/.test(sku)) throw Error('Invalid SKU');
    const response = await fetch('https://inventory.example.invalid/items/' + sku);
    if (!response.ok) throw Error('Inventory unavailable');
    return response.json();
  });
};
```

- The model supplies the arguments, so check them before you use them. Keep addresses and keys in your code, not in the arguments.
- What the tool returns goes to the model, and may be kept in chat history or on your lens.
- Tools work in the web app by default. To offer one on the phone or in the car, pass a third argument such as `['dashboard', 'bridge-app', 'android-auto']`.
- For a tool on an MCP server, connect the client yourself and use `includeMcpTool(definition, client, 'remote_tool_name')`.
- Give the tool [a note](private-extensions.md#his-notes-on-himself). Without one Rupert can call it, but asked what he can do, he doesn't know about it.
- For several tools, or instructions that go with them, use [`includeChatExtension`](../agents/life/src/chat/extensions.ts).

## Add server code to Life

Put the code in a folder of its own. Its `index.js` exports `install(host)`. Life calls it once at startup. `host.load('chat/extensions')` returns that Life module, already built. The add-on may return its own cloud functions, which are deployed with Life's.

```js
exports.install = ({ load }) => {
  load('swarm/signal').bindPrivateSubscriber(handleMessage);
  load('brain/tick-steps').includeTickStep('retry queue', retryQueue);
  const { scheduledJob } = load('platform/jobs');
  return { functions: { nightlyReport: scheduledJob('nightlyReport', { schedule: 'every day 03:00' }, report) } };
};
```

| To add or change | Use |
| --- | --- |
| Chat tools, instructions, or the wording of a built-in tool | `includeChatExtension` in `chat/extensions` |
| Exchange messages Life doesn't know | `bindPrivateSubscriber` in `swarm/signal` |
| A function that runs on a schedule, watched like Life's own | `scheduledJob` in `platform/jobs` |
| Work every two minutes | `includeTickStep` in `brain/tick-steps` |
| A source of feed cards and pushes | `includeDeliverySource` in `comms/deliver` |
| Rows on the health page | `bindPrivateHealth` in `swarm/health-components` |
| What happens to a proposed analysis | `bindProposalWording` in `analysis/wording` |
| What tells Rupert you are up, which starts the morning brief | `bindWakeSource` in `signals/wake-sources`. [Example](../agents/life/README.md#add-your-own) |
| Your own scoring rules, for any kind of Life call | `bindJudges` in `judges/registry` |
| How Life calls a model | `bindLifeModel` in `platform/lens-call` |
| Scoring, when your own model calls queue their own jobs | `bindJudgeWorker` in `judges/trigger` |
| The daily quality refresh | `bindQualityRefresh` in `brain/long-lane` |
| What Rupert knows he can do. **Every feature you add needs a note** | A `notes.md` beside your `index.js`. [How](private-extensions.md#his-notes-on-himself) |
| Where he looks that up, if you keep notes of your own elsewhere | `bindSelfLookup` in `self/lookup`, with `reviseTool` to reword `self_spec` |

Name the folder as `agents.life.addon` in the [installation file](deploy.md#the-installation-file). It is copied into the package. It can use the packages Life installs. Bundle any others. Secrets it needs go in `secretNames` in Life's settings. An add-on that fails to load, or that reuses the name of one of Life's functions, stops the deployment.

To try one locally: `npm run local -- --addon /private/installation.json`.

## Add to Life's web app

Set `agents.life.dashboardAddon` to a folder with three things:

- `dashboard.patch`, a Git patch against `agents/life/hosting`
- `modules/`, your own browser code
- `rules.inc`, the database rules your pages need

It needs `agents.life.web` too. The staging script applies the patch to a copy, so this repository doesn't change. After updating Rupert, prepare the packages again and check that the patch still applies.

Anyone who can open the site can read its code, before signing in. Keep keys and private logic on the server. A page here doesn't install the server code behind it: that goes in the server add-on.
