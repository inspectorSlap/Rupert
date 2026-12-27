import assert from 'node:assert/strict';
import test from 'node:test';
import { affected, agentsFor, ALL } from './affected.mjs';

test('a change runs the checks of the agents it reaches', () => {
  assert.deepEqual(affected(['agents/home/functions/src/index.ts']), ['home', 'shared']);
  assert.deepEqual(affected(['agents/pm/functions/src/index.ts']), ['pm', 'shared']);
  assert.deepEqual(affected(['docs/credentials.md']), ['exchange', 'shared']);
  assert.deepEqual(affected(['agents/otto/functions/src/index.ts']), ['otto', 'shared']);
  assert.deepEqual(affected(['agents/otto/schedule.d.ts']), ['life', 'otto', 'life-database']);
  assert.deepEqual(affected(['agents/model-policy.ts']), ['life', 'pm', 'home', 'otto', 'life-database']);
  assert.deepEqual(affected(['agents/home/README.md', 'agents/life/src/index.ts']), ['life', 'home', 'life-database']);
});

test('a page of Rupert\'s own notes runs the two tests that read it, not all of Life\'s', () => {
  assert.deepEqual(affected(['agents/life/src/self/features/pm.md']), ['shared']);
  assert.deepEqual(affected(['agents/pm/functions/src/index.ts', 'agents/life/src/self/features/pm.md']), ['pm', 'shared']);
  assert.deepEqual(affected(['agents/life/src/self/features/index.ts']), ['life', 'life-database']);
});

test('a change to the kiosk\'s page alone runs the page\'s checks', () => {
  assert.deepEqual(affected(['agents/otto/kiosk/src/App.tsx', 'agents/life/src/self/features/otto.md']), ['otto-kiosk', 'shared']);
  assert.deepEqual(affected(['agents/otto/kiosk/src/App.tsx', 'agents/otto/functions/src/index.ts']), ['otto', 'shared']);
  assert.deepEqual(affected(['agents/otto/kiosk/src/lib/scheduleV2/compile.ts']), ['otto', 'shared']); // his functions' tests read it
  assert.deepEqual(agentsFor(['otto-kiosk', 'shared']), ['life', 'otto-kiosk']);
});

test('a guide runs the test that Rupert\'s notes point at real files', () => {
  assert.deepEqual(affected(['docs/install.md']), ['shared']);
});

test('root pages and an installation\'s own half need none', () => {
  assert.deepEqual(affected(['README.md', 'private/settings/life.json', 'scripts/local/run.cjs', '.github/workflows/whole-swarm.yml']), []);
});

test('the house side has its own workflow', () => {
  assert.deepEqual(affected(['surfaces/gateway/server.py', '.github/workflows/surfaces.yml']), []);
  assert.deepEqual(affected(['surfaces/README.md', 'agents/home/README.md']), ['home', 'shared']);
});

test('the phone app is built for a change to it, and for nothing else', () => {
  assert.deepEqual(affected(['phone/app/build.gradle.kts']), ['phone']);
  assert.deepEqual(affected(['phone/README.md']), []);
  assert.deepEqual(affected(['phone/gradlew', 'agents/life/README.md', 'docs/install.md']), ['life', 'life-database', 'phone']);
  assert.deepEqual(affected(['docs/integrations.md', 'agents/home/README.md']), ['home', 'shared']);
  assert.deepEqual(agentsFor(['phone']), []);
});

test('anything else runs every agent\'s checks', () => {
  for (const paths of [['package.json'], ['agents/aperture/contract.template.json'], ['.github/workflows/verify.yml'],
    ['scripts/check-agent.sh'], ['README.md', 'new-folder/file.ts']]) assert.deepEqual(affected(paths), ALL, String(paths));
});

test('no answer from git runs everything', () => {
  for (const paths of [[], null]) assert.deepEqual(affected(paths), [...ALL, 'phone']);
});

test('each check gets the agents it runs', () => {
  assert.deepEqual(agentsFor(['home', 'shared']), ['life', 'home']);
  assert.deepEqual(agentsFor(['life-database']), ['life']);
  assert.deepEqual(agentsFor(['exchange']), ['exchange']);
  assert.deepEqual(agentsFor([]), []);
  assert.deepEqual(agentsFor(ALL), ['exchange', 'life', 'pm', 'home', 'otto']);
});
