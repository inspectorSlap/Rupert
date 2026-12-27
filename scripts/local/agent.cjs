// One agent in its own process: its packaged build, every function it deploys, and nothing replaced inside it.
// Firebase would call a function over HTTP, on a clock, or when a document changes. Here run.cjs makes those calls.
const { createRequire } = require('node:module');
const { join } = require('node:path');

const from = createRequire(join(process.cwd(), 'package.json'));
const api = from('./lib/index.js');
const express = from('express');
const project = process.env.GCLOUD_PROJECT;

const functions = Object.entries(api).filter(([, f]) => f?.__endpoint).map(([name, run]) => {
  const e = run.__endpoint;
  const event = e.eventTrigger;
  const topic = event?.eventFilters?.topic;
  return {
    name, run, topic,
    kind: e.scheduleTrigger ? 'schedule' : topic ? 'topic' : event ? 'document' : e.taskQueueTrigger ? 'task' : 'web',
    schedule: e.scheduleTrigger?.schedule, zone: e.scheduleTrigger?.timeZone,
    event: event && {
      type: event.eventType, database: event.eventFilters?.database ?? '(default)', namespace: event.eventFilters?.namespace ?? '(default)',
      document: event.eventFilterPathPatterns?.document ?? event.eventFilters?.document,
    },
  };
});
const byName = new Map(functions.map((f) => [f.name, f]));

const app = express();
app.disable('x-powered-by');

// A document changed. The database sends a CloudEvent whose protobuf body is base64.
app.post('/_event/:name', express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
  const event = { datacontenttype: req.headers['content-type'], data: Buffer.from(req.body.toString('latin1'), 'base64') };
  for (const [key, value] of Object.entries(req.headers)) if (key.startsWith('ce-')) event[key.slice(3)] = value;
  res.sendStatus(204);
  await settle(req.params.name, () => byName.get(req.params.name).run(event));
});

app.use(express.json({ limit: '20mb', verify: (req, _res, raw) => { req.rawBody = raw; } }));
app.use(express.urlencoded({ extended: true, verify: (req, _res, raw) => { req.rawBody = raw; } }));

// The clock, a Pub/Sub message or a queued task.
app.post('/_run/:name', async (req, res) => {
  const f = byName.get(req.params.name);
  if (!f || f.kind === 'web') return res.status(404).json({ error: 'No such job' });
  const ok = await settle(f.name, () => {
    if (f.kind === 'schedule') return f.run.run({ scheduleTime: new Date().toISOString(), jobName: f.name });
    if (f.kind === 'task') return f.run.run({ data: req.body ?? {} });
    const data = Buffer.from(JSON.stringify(req.body?.data ?? {})).toString('base64');
    return f.run({
      specversion: '1.0', id: `local-${Date.now()}`, type: f.event.type, source: `//pubsub.googleapis.com/projects/${project}/topics/${f.topic}`, time: new Date().toISOString(),
      data: { message: { data, attributes: req.body?.attributes ?? {}, messageId: String(Date.now()), publishTime: new Date().toISOString() }, subscription: 'local' },
    });
  });
  return res.status(ok.error ? 500 : 200).json(ok);
});

// /<name> for the agents, /<project>/<region>/<name> for the web app's Firebase SDK.
for (const f of functions.filter((x) => x.kind === 'web')) {
  for (const base of [`/${f.name}`, `/${project}/us-central1/${f.name}`]) app.use(base, (req, res) => { process.send?.({ called: f.name }); return f.run(req, res); });
}

async function settle(name, work) {
  const started = Date.now();
  let error;
  try { await work(); } catch (err) { error = String(err?.stack ?? err).slice(0, 2000); console.error(`${name} failed: ${error}`); }
  process.send?.({ ran: name, ms: Date.now() - started, error });
  return { name, error };
}

process.on('unhandledRejection', (err) => console.error('unhandled rejection:', err?.stack ?? err));
app.listen(Number(process.env.RUPERT_LOCAL_PORT), '127.0.0.1', () => process.send?.({ ready: functions.map(({ run, ...f }) => f) }));
