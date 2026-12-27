const test = require('node:test');
const assert = require('node:assert/strict');
const { NAMES } = require('./installation.cjs');
const { report } = require('./report.cjs');

const functions = [{ name: 'tidy', kind: 'schedule' }, { name: 'prices', kind: 'schedule' }, { name: 'ask', kind: 'web' }, { name: 'worker', kind: 'document' }];
const swarm = (change = {}, records = []) => ({
  agents: Object.fromEntries(NAMES.map((n) => [n, { functions: n === 'home' ? functions : [] }])),
  calls: [], records,
  jobs: new Map(functions.filter((f) => f.kind !== 'web').map((f) => [`home/${f.name}`, { agent: 'home', ...f, runs: 1, ...(f.name === 'prices' ? { error: 'Error: EXAMPLE_SETTING is not set' } : {}), ...change[f.name] }])),
});
const unconfigured = { prices: /EXAMPLE_SETTING/ }, flows = [{ name: 'it works', passed: true }];
const about = (more) => report({ flows, unconfigured, seconds: 40, ...more });

test('a run that passes says so, and says what it never used', () => {
  const text = about({ local: swarm() });
  assert.match(text, /^# Whole swarm: passed/);
  assert.match(text, /\| Home \| 2 \| tidy, prices \(stopped, as expected: its setting is left out\) \|/);
  assert.match(text, /\| Home \| 3 of 4 \| called over the web: ask \|/);
  assert.doesNotMatch(text, /FAILED|went wrong/);
});

test('a flow that fails is named first, with its reason', () => {
  const text = about({ flows: [...flows, { name: 'the card', passed: false, error: 'The push did not happen' }], local: swarm() });
  assert.match(text, /^# Whole swarm: FAILED[\s\S]*## What failed[\s\S]*\*\*the card\*\*[\s\S]*The push did not happen[\s\S]*## Flows/);
});

test('a job that failed, or that never ran, is marked', () => {
  const text = about({ local: swarm({ tidy: { error: 'Error: no index' }, prices: { runs: 0, error: undefined } }) });
  assert.match(text, /tidy \(FAILED\), prices \(NOT RUN\)/);
});

test('a job that stops for any other reason than its missing setting has failed', () => {
  assert.match(about({ local: swarm({ prices: { error: 'Error: no index' } }) }), /prices \(FAILED\)/);
});

test('what no flow looks for is still reported', () => {
  const text = about({ local: swarm({}, [{ agent: 'home', kind: 'problem', title: 'worker failed', detail: 'Error: a | b\nat x' }, { agent: 'home', kind: 'problem', title: 'prices failed', detail: 'EXAMPLE_SETTING is not set' }]) });
  assert.match(text, /## Also went wrong[\s\S]*\| Home \| worker failed \| Error: a \\\| b \|/);
  assert.doesNotMatch(text, /prices failed/);
});

test('a run that never started has failed', () => {
  assert.match(report({ flows: [], unconfigured, seconds: 2, error: 'life did not start' }), /FAILED[\s\S]*life did not start/);
  assert.match(report({ flows: [], unconfigured, seconds: 2 }), /FAILED/);
});
