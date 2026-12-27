const test = require('node:test');
const assert = require('node:assert/strict');

const reply = (surfaceId, correlationId, text) => {
  const light = { tokens: { input: 1, output: 1 }, rawResponse: text, toolCalls: [] };
  return Response.json({
    record: {
      callId: '7b0b2f0e-4b57-4bb4-9a53-0b1d6a1f0c11', correlationId, surfaceId, occurredAt: new Date().toISOString(), lightSourceId: 'anthropic/claude-sonnet/5-5',
      runMode: 'production', light, effectiveInjectionRequest: {}, ok: true, injection: { skillsApplied: [], lessonsApplied: [], composedTextLength: 0, cacheHintApplied: false },
    },
    result: { ok: true, stopReason: 'end_turn', servedModel: 'claude-sonnet-5-5', content: [{ kind: 'text', text }], latencyMs: 1, ...light },
  });
};

test('a chat answer is queued for its judge, and a settled job keeps no copy of it', async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
  const { lifeProvider } = require('../lib/platform/providers');
  const queue = require('../lib/judges/queue');
  const { db, admin } = require('../lib/firestore/admin');
  t.after(() => db.terminate());
  const events = [];
  const ask = (transient) => lifeProvider({ kind: 'lens', endpoint: 'https://lens.example.invalid', token: 'fixture', version: 'v1' }, async (url, init) => {
    const body = JSON.parse(init.body);
    if (!String(url).endsWith('/lens/events')) return reply(body.surfaceId, body.correlationId, 'ANSWER-MARKER');
    events.push(body);
    return Response.json({ eventId: body.eventId }, { status: 201 });
  })('life.chat-response-v1', { intent: 'life-chat', model: 'claude-sonnet-5-5', system: 'SYSTEM', user: 'QUESTION-MARKER', correlationId: 'c1', transient, substrate: { 'grounding.source': 'ring' } });
  const jobs = async () => (await db.collection('judge_jobs').get()).docs;

  await ask(true);
  assert.equal((await jobs()).length, 0, 'an answer from client data is never copied into a job');
  assert.ok(!JSON.stringify(events[0]).includes('judge.pending'));

  const { eventId } = await ask(false);
  assert.ok(JSON.stringify(events[1]).includes('judge.pending=chat_quality_judged'));
  const [job] = await jobs();
  assert.equal(job.id, `${eventId}__life.chat-response.quality-v1`);
  assert.equal(job.get('status'), 'queued');
  assert.equal(job.get('surfaceInput'), 'QUESTION-MARKER');
  assert.match(job.get('groundingFacts'), /source: ring/);

  // A failed attempt goes back in the queue. Two workers can't hold the same one.
  const first = await queue.claimJudgeJob(job.id);
  assert.equal(await queue.claimJudgeJob(job.id), null);
  await queue.settleJudgeJob(job.id, first.attemptId, { ok: false, error: 'lens down' });
  assert.deepEqual(await queue.sweepJudgeJobs(), { requeued: 1, gaveUp: 0 });
  const second = await queue.claimJudgeJob(job.id);
  assert.equal(second.attempts, 2);
  assert.equal(second.verdictEventId, first.verdictEventId);
  assert.equal(await queue.settleJudgeJob(job.id, first.attemptId, { ok: true, score: 1 }), false, 'a late attempt changes nothing');
  await queue.settleJudgeJob(job.id, second.attemptId, { ok: true, score: 8 });
  const done = (await job.ref.get()).data();
  assert.equal(done.status, 'done');
  assert.equal(done.score, 8);
  assert.doesNotMatch(JSON.stringify(done), /MARKER|SYSTEM/);
  assert.ok(done.expireAt.toMillis() > Date.now());

  // Jobs out of attempts, enough to fill the sweep's first page and more, don't hide the one behind them.
  const batch = db.batch();
  for (let i = 0; i < 150; i++) batch.set(db.collection('judge_jobs').doc(`a-${String(i).padStart(3, '0')}`), { status: 'failed', attempts: queue.JUDGE_MAX_ATTEMPTS, error: 'lens down' });
  batch.set(db.collection('judge_jobs').doc('z-waiting'), { status: 'failed', attempts: 1, error: 'lens down', failedAt: admin.firestore.Timestamp.now() });
  await batch.commit();
  assert.deepEqual(await queue.sweepJudgeJobs(), { requeued: 1, gaveUp: 150 });
  assert.equal((await db.doc('judge_jobs/z-waiting').get()).get('status'), 'queued');
  const spent = (await db.doc('judge_jobs/a-000').get()).data();
  assert.deepEqual(spent, { status: 'gave-up', attempts: queue.JUDGE_MAX_ATTEMPTS, error: 'lens down' }, 'the reason stays');
  assert.deepEqual(await queue.sweepJudgeJobs(), { requeued: 0, gaveUp: 0 }, 'five attempts is the end, and no later sweep reads them');
});
