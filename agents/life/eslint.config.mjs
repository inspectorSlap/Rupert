// The doors: Life's architecture as lint errors. This is not a style guide. A change that goes around the
// architecture fails `npm run lint`, whoever or whatever wrote it.
//
//   DOOR 1  Every model call goes through lensCall (platform/lens-call.ts). Two files call the provider themselves.
//   DOOR 2  Only brain/queue.ts writes the brain's queue (`tick_queue`).
//   DOOR 3  Whatever the operator is told goes through deliver() (comms/deliver.ts).
//   DOOR 4  a. A collection is named by a registry constant, never a literal, an alias or a path.
//           b. Raw archives and the signal layer's internals stay in the signal layer. Everyone else reads signals.
//   DOOR 5  ingest/ is the way in for data. Only what wires a feed imports it.
//   DOOR 6  Only ingest/ writes a raw archive.
//   DOOR 7  Sealed messages carry secrets only. Only the sealed channel's own code opens it.
//
// An exemption names one file and says why; test/lint-doors.test.ts fails on one that is no longer needed, and on a
// door that lets a planted violation through. Comments can't switch a door off. test/one-door.test.ts checks doors 4
// and 5 again without ESLint, so turning one off doesn't open the door.
import tseslint from 'typescript-eslint';

/** For each door, the files it lets through. */
export const EXEMPT = {
  // Calling a provider directly is supported: it is how an installation runs without a lens.
  1: {
    'platform/providers.ts': 'binds lensCall to the provider the installation chose, directly or through a lens',
    'platform/model-policy.ts': 'the direct request itself, and the check that the provider answers; the same file in every agent',
    'judges/worker.ts': 'a verdict is its own event on the lens, linked to the answer it judges, so it opens a client for it',
  },
  2: {
    'brain/queue.ts': 'the queue door: stamps the required fields and drops duplicates',
  },
  3: {
    'brain/brief-delivery.ts': 'the morning card is one push of a card already written, not a feed entry',
    'swarm/scheduling-client.ts': 'the booking question carries its own answer buttons, which deliver() has no form for; it is on the dashboard too',
  },
  '4b': {
    'ingest/agent-status.ts': 'keeps each agent\'s status reports, then derives the workload signal',
    'ingest/ai-usage.ts': 'keeps usage snapshots, then derives their signal',
    'ingest/backfill.ts': 'fills gaps in the raw days',
    'ingest/body.ts': 'keeps scale readings',
    'ingest/bridge.ts': 'keeps what the phone sends',
    'ingest/calendar.ts': 'keeps the calendar copy, then derives its signal',
    'ingest/environment-poll.ts': 'keeps each feed\'s poll record',
    'ingest/environment-store.ts': 'keeps feed readings, then derives their signals',
    'ingest/github-commits.ts': 'keeps commits',
    'ingest/health-store.ts': 'keeps health readings',
    'ingest/household.ts': 'keeps each read of the household day, then derives its signal',
    'ingest/life-events.ts': 'keeps the days the operator labels, then derives their signal',
    'ingest/location-repair.ts': 'repairs raw location days',
    'ingest/location.ts': 'keeps location fixes',
    'ingest/prusa-jobs.ts': 'keeps print jobs, then derives their signal',
    'ingest/refresh.ts': 'derives a day\'s signals again after its raw data changes',
    'ingest/samsung-export.ts': 'keeps the imported health export, then derives its signal',
    'ingest/school-mail.ts': 'keeps school messages, then derives their signal',
    'ingest/ultrahuman.ts': 'keeps the ring\'s days',
    'scripts/executor.ts': 'runs the signal scripts over raw readings',
    'scripts/hrv-analysis.ts': 'a signal script: shares the HRV derivation',
    'signals/daily.ts': 'derives the daily rollups',
    'signals/location-state.ts': 'the location engine\'s working state is a raw archive',
    'signals/processor.ts': 'runs the monitors and writes their signal',
    'signals/raw-read.ts': 'the raw reader',
    'signals/reader.ts': 'the reader everyone else uses; makes the signal values',
    'signals/registry.ts': 'says which raw archive each signal owns',
    'signals/wake.ts': 'reads raw steps and sleep to tell that the operator is up',
    'signals/wake-sources/sleep.ts': 'a wake source: reads the raw night and the phone\'s steps',
    'signals/wake-sources/no-sleep.ts': 'a wake source: reads the phone\'s steps',
    'ingest/sleep-source.ts': 'keeps the night from the one chosen sleep source',
  },
  5: {
    'index.ts': 'wires each feed\'s endpoint and schedule',
    'exchange/subscriber.ts': 'hands agents\' status and alerts in from the Exchange',
    'health/sync.ts': 'asks the feeds for fresh data',
    'chat/rupert.ts': 'chat\'s poll-now tool and life events; reads nothing from ingest/',
    'signals/household.ts': 'the household signal reads its day through its feed',
    'signals/raw-read.ts': 'a type only',
    'signals/wake.ts': 'refreshes the day once the operator is up',
  },
  6: {
    'ingest/agent-status.ts': 'agents\' status reports',
    'ingest/ai-usage.ts': 'usage snapshots',
    'ingest/backfill.ts': 'missing raw days',
    'ingest/body.ts': 'scale readings',
    'ingest/bridge.ts': 'the phone\'s location history',
    'ingest/calendar.ts': 'the calendar copy',
    'ingest/environment-poll.ts': 'poll records',
    'ingest/environment-store.ts': 'feed readings',
    'ingest/github-commits.ts': 'commits',
    'ingest/health-store.ts': 'health readings',
    'ingest/household.ts': 'reads of the household day',
    'ingest/location-repair.ts': 'repaired location days',
    'ingest/location.ts': 'location fixes',
    'ingest/prusa-jobs.ts': 'print jobs',
    'ingest/samsung-export.ts': 'the imported health export',
    'ingest/sleep-source.ts': 'the night, from the one chosen sleep source',
    'ingest/ultrahuman.ts': 'the ring\'s days',
    'signals/location-state.ts': 'the location engine\'s own working state, not a feed',
  },
  7: {
    'swarm/signal.ts': 'hands the sealed channel its "ready" notice, which holds no secret',
  },
};

const DOOR1 =
  'DOOR 1: a model call outside lensCall. Every call goes through platform/lens-call.ts, which uses the provider the ' +
  'installation chose. A type-only import of the SDK is allowed.';
const PROVIDER_ADDRESS = '/api\\.anthropic\\.com/';
const PROVIDER_SYNTAX = [
  { selector: `Literal[value=${PROVIDER_ADDRESS}]`, message: DOOR1 },
  { selector: `TemplateElement[value.raw=${PROVIDER_ADDRESS}]`, message: DOOR1 },
];
const SDK = { name: '@anthropic-ai/sdk', message: DOOR1, allowTypeImports: true };
const PROVIDER_IMPORTS = [
  { group: ['**/model-policy'], importNames: ['directMessages', 'directProducer'], message: DOOR1 },
  { group: ['**/platform/providers', './providers'], importNames: ['lifeProvider', 'openJudgeClient'], message: DOOR1 },
];

const DOOR2 = 'DOOR 2: a raw tick_queue write. Queue an item with writeQueueItem() in brain/queue.ts: it stamps the required fields and drops duplicates.';
const QUEUE_SYNTAX = [
  // db.collection(COL.tick_queue).add(...)  /  .set(...)
  "CallExpression[callee.property.name=/^(add|set)$/][callee.object.callee.property.name='collection'][callee.object.arguments.0.property.name='tick_queue']",
  // db.collection(COL.tick_queue).doc(x).set(...)  /  .update(...)
  "CallExpression[callee.property.name=/^(set|update)$/][callee.object.callee.property.name='doc'][callee.object.callee.object.callee.property.name='collection'][callee.object.callee.object.arguments.0.property.name='tick_queue']",
].map((selector) => ({ selector, message: DOOR2 }));

const DOOR3 =
  'DOOR 3: a raw send. Tell the operator something through deliver() in comms/deliver.ts: it keeps the feed entry and ' +
  'decides the push by severity, so nothing is sent without a trace and no warning is buried.';
const DELIVERY_IMPORTS = [
  { group: ['**/comms/push'], importNames: ['sendOperatorPush', 'sendPushNotification', 'sendPushToToken', 'sendBookingConfirmPush', 'sendCarBookingConfirmPush'], message: DOOR3 },
  { group: ['**/comms/sms'], importNames: ['sendSms', 'sendSmsToNumber'], message: DOOR3 },
  { group: ['**/comms/router'], importNames: ['routeAll', 'routeMessage'], message: DOOR3 },
];

const DOOR4A =
  'DOOR 4: name a collection through its registry: COL.x or SUB.x (firestore/collections.ts), or RAW.x or RAW_SUB.x ' +
  '(signals/raw-collections.ts, signal layer only). Declare a new one there. No literals, aliases, variables or db.doc(\'a/b\') paths.';
const COLLECTION_SYNTAX = [
  "CallExpression[callee.property.name='collection']:not([arguments.0.type='MemberExpression'][arguments.0.computed=false][arguments.0.object.name=/^(COL|SUB|RAW|RAW_SUB)$/])",
  "CallExpression[callee.property.name=/^(doc|collectionGroup)$/][callee.object.name='db']",
  "CallExpression[callee.property.name=/^(doc|collectionGroup)$/][callee.object.callee.property.name='firestore']",
].map((selector) => ({ selector, message: DOOR4A }));

const DOOR4B =
  'DOOR 4: raw archives, their readers, the derivations, the output writer and the signal value constructor belong to the ' +
  'signal layer. Read the signal through signals/reader.ts.';
const SIGNAL_IMPORTS = [{
  group: [
    '**/signals/raw-collections', '**/signals/raw-read', '**/signals/outputs', '**/signals/internal/**', '**/signals/derive/**',
    './raw-collections', './raw-read', './outputs', '../raw-collections', '../raw-read', '../outputs',
  ],
  message: DOOR4B,
}];

const DOOR5 = 'DOOR 5: ingest/ is the way in for data. Wire a feed from index.ts or the Exchange subscriber; read data through signals/reader.ts.';
const INGEST_IMPORTS = [{ group: ['**/ingest/**'], message: DOOR5 }];

const DOOR6 = 'DOOR 6: only ingest/ writes a raw archive. To change raw data, add an ingest/ function that writes it and derives the signal again.';
const RAW_WRITE_SYNTAX = [{
  selector: "CallExpression[callee.property.name=/^(set|add|update|delete|create)$/]:has(CallExpression[callee.property.name='collection'][arguments.0.object.name=/^RAW(_SUB)?$/])",
  message: DOOR6,
}];

const DOOR7 = 'DOOR 7: sealed messages are for secrets only. Everything else goes over the plain Exchange, where the operator can read it.';
const SEALED_IMPORTS = [{ group: ['**/sealed/sse', '**/sealed/peers', '**/sealed/client'], message: DOOR7 }];

/** A file's rules: every door but the ones named. ESLint replaces a rule whole, so each file gets its complete set. */
const rules = (open = []) => {
  const shut = (door, list) => (open.includes(door) ? [] : list);
  return {
    '@typescript-eslint/no-restricted-imports': ['error', {
      paths: [SDK], // nobody imports the SDK's code: the direct call is a plain request
      patterns: [
        ...shut('1', PROVIDER_IMPORTS), ...shut('3', DELIVERY_IMPORTS), ...shut('4b', SIGNAL_IMPORTS),
        ...shut('5', INGEST_IMPORTS), ...shut('7', SEALED_IMPORTS),
      ],
    }],
    'no-restricted-syntax': ['error',
      ...shut('1', PROVIDER_SYNTAX), ...shut('2', QUEUE_SYNTAX), ...COLLECTION_SYNTAX, ...shut('6', RAW_WRITE_SYNTAX)],
  };
};

const doorsOpenTo = {};
for (const [door, files] of Object.entries(EXEMPT)) for (const file of Object.keys(files)) (doorsOpenTo[file] ??= []).push(door);

export default tseslint.config(
  { ignores: ['lib/**', 'node_modules/**'] },
  { linterOptions: { noInlineConfig: true } },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { sourceType: 'module' } },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: rules(),
  },
  ...Object.entries(doorsOpenTo).map(([file, open]) => ({ files: [`src/${file}`], rules: rules(open) })),
);
