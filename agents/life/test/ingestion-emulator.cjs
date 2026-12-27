const test = require('node:test');
const assert = require('node:assert/strict');

test('scheduled environment poll, usage, printer and operator events publish through Life storage', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  delete process.env.RUPERT_LIFE_MODEL;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.PUSH_SINK = 'emulator';
  const { db, admin } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { RAW } = require('../lib/signals/raw-collections');
  const { SignalReader } = require('../lib/signals/reader');
  const { ADAPTERS } = require('../lib/environment/adapters/registry');
  const original = ADAPTERS.slice();
  ADAPTERS.splice(
    0,
    ADAPTERS.length,
    original.find((a) => a.id === 'noaa-kp'),
  );
  t.after(() => ADAPTERS.splice(0, ADAPTERS.length, ...original));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(new URL(url).hostname, 'services.swpc.noaa.gov');
    calls++;
    return Response.json([
      {
        time_tag: new Date(Date.now() + (url.includes('forecast') ? 60000 : -60000)).toISOString(),
        Kp: '6',
      },
    ]);
  });
  const { pollEnvironment } = require('../lib/index');
  await pollEnvironment.run({});
  await pollEnvironment.run({});
  assert.equal(calls, 2);
  const state = await db.collection(RAW.adapterState).doc('noaa-kp').get();
  assert.equal(state.get('lastReading.value'), 6);
  assert.ok(state.get('priorityTriggeredAt'));
  const { ingestAiUsage } = require('../lib/ingest/ai-usage');
  await ingestAiUsage({ windows: [{ label: 'test', percentUsed: 40 }] });
  assert.equal((await SignalReader.current('ai-usage')).value.windows[0].percentUsed, 40);
  const { ingestPrusaSnapshot } = require('../lib/ingest/prusa-jobs');
  const snapshot = {
    printerState: 'IDLE',
    recentJobs: [
      {
        fileName: 'sample.gcode',
        state: 'FINISHED',
        finishedAt: new Date(Date.now() - 60000).toISOString(),
      },
    ],
  };
  await ingestPrusaSnapshot(snapshot);
  await ingestPrusaSnapshot(snapshot);
  assert.equal((await SignalReader.current('printer')).value.monthCount, 1);
  const { logLifeEvent, retractLifeEvent } = require('../lib/ingest/life-events');
  const event = await logLifeEvent({
    kind: 'milestone',
    start: '2024-01-01',
    end: '2024-01-01',
    label: 'Synthetic milestone',
  });
  assert.equal((await SignalReader.current('life-events')).value.events[0].id, event.id);
  await retractLifeEvent(event.id);
  assert.equal((await SignalReader.current('life-events')).value.events.length, 0);
});
