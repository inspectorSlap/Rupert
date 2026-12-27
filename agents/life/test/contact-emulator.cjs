const { test } = require('node:test');
const assert = require('node:assert/strict');

test('Life schedule overrides, goal thresholds, card replies and single-device notices', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  delete process.env.RUPERT_LIFE_PROFILE;
  delete process.env.RUPERT_LIFE_MODEL;
  process.env.GCLOUD_PROJECT = 'demo-rupert-local';
  process.env.PUSH_SINK = 'emulator';
  const { db, admin } = require('../lib/firestore/admin');
  t.after(() => admin.app().delete());
  const { PreferenceStore } = require('../lib/preferences/store');
  const {
    UserSchedulePreferencesSchema: schema,
    DEFAULT_SCHEDULE_PREFERENCES: defaults,
  } = require('../lib/preferences/schema');
  const read = () => PreferenceStore.get('schedule', schema, defaults);
  assert.deepEqual(await read(), defaults);
  await PreferenceStore.save('schedule', { ...defaults, absoluteCutoff: 18 });
  assert.equal((await read()).absoluteCutoff, 18);
  const { evaluateGoals } = require('../lib/goals/fitness');
  const context = { activeGoals: [{ title: 'Walk', constraints: { skipIfHRVBelow: 50 } }] };
  assert.equal((await evaluateGoals({ ...context, hrv: { morningBaseline: 50 } })).length, 0);
  assert.equal((await evaluateGoals({ ...context, hrv: { morningBaseline: 49 } })).length, 1);
  const { settings } = require('../lib/profile/settings');
  settings.operatorEmail = 'fixture@example.invalid';
  const { processCardReply } = require('../lib/index');
  const { bindLifeModel } = require('../lib/platform/lens-call');
  const auth = { token: { email: settings.operatorEmail, email_verified: true, firebase: { sign_in_provider: 'google.com' } } };
  const data = { message: 'Prioritize walking', reply: 'OK', cardContext: { title: 'Day' } };
  await assert.rejects(processCardReply.run({ data }), /Not authorized/);
  bindLifeModel(async (surface) => {
    assert.equal(surface, 'life.profile-update-v1');
    return {
      content: [
        {
          type: 'tool_use',
          name: 'propose_profile_changes',
          input: { changes: [{ op: 'add', path: 'priorities', value: 'Walk', reason: 'fixture' }] },
        },
      ],
    };
  });
  assert.equal((await processCardReply.run({ auth, data })).applied.length, 1);
  assert.ok((await db.doc('profile/operator').get()).get('priorities').includes('Walk'));
  const { postChatNotice, noticeId, NOTICE_MAX } = require('../lib/comms/chat-notice');
  assert.equal(await postChatNotice('one', 'x'.repeat(NOTICE_MAX + 1)), true);
  assert.equal(await postChatNotice('one', 'two'), false);
  const { COL } = require('../lib/firestore/collections');
  assert.equal(
    (await db.collection(COL.chatNotices).doc(noticeId('one')).get()).get('text').length,
    NOTICE_MAX,
  );
  const { sendSmsToNumber } = require('../lib/comms/sms');
  const sink = db.collection('_capturedPush');
  const before = (await sink.get()).size;
  await sendSmsToNumber('unused', 'missing device');
  assert.equal((await sink.get()).size, before);
  await db.doc('devices/primary').set({ fcmToken: 'fixture' });
  await sendSmsToNumber('unused', 'single device');
  const sent = await sink.get();
  assert.equal(sent.size, before + 1);
  assert.ok(sent.docs.some((doc) => doc.get('message.token') === 'fixture'));
});
